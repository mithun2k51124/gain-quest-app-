// components/StepsWidget.tsx — today's steps on the home board: an animated walking icon and a
// ring that fills towards the steps goal. Until steps are turned on it shows a "Turn on" card.
// There's no default goal: after turning steps on, the goal pop-up asks for one (in K steps).
import React, { useCallback, useEffect, useState } from 'react';
import {
  View, Text, StyleSheet, TouchableOpacity, ActivityIndicator, Modal,
} from 'react-native';
import { WheelPicker } from './WheelPicker';
import Animated, {
  Easing, cancelAnimation, useAnimatedProps, useAnimatedStyle, useSharedValue,
  withRepeat, withTiming,
} from 'react-native-reanimated';
import Svg, { Circle, Ellipse } from 'react-native-svg';
import { Ionicons } from '@expo/vector-icons';
import { Card } from './ui';
import { useTheme } from '../contexts/ThemeContext';
import { useCustomAlert } from '../contexts/AlertContext';
import { getSetting, setSetting, updateGoals, STEP_LAST_READ_AT_KEY } from '../db/database';
import {
  enableSteps, getStepStatus, StepStatus,
  shouldAskBattery, markBatteryAsked, needsAutostartTip,
} from '../utils/stepPermission';
import { syncSteps } from '../utils/steps';
import {
  openBatterySettings, openAutostartSettings, openAppSettings, getStepMode,
} from '../modules/step-counter';

const AnimatedCircle = Animated.createAnimatedComponent(Circle);
const SIZE = 64;
const R = 27;
const CIRC = 2 * Math.PI * R;
const STRIDE_M = 0.762; // average step length, for the rough distance

/** 8000 → "8K", 7500 → "7.5K" */
export const formatK = (n: number) => `${Number((n / 1000).toFixed(1))}K`;

/**
 * Turning steps on, with the follow-up pop-ups. Shared by the widget and Settings.
 * Returns true if steps are on afterwards.
 *
 * Phones with a step chip: just the permission (the chip counts on its own).
 * Phones without one: first a pop-up explaining the motion-sensor counting, then the
 * permission, then the battery / Autostart tips, since there the app itself has to keep running.
 */
export function useTurnOnSteps() {
  const { showAlert } = useCustomAlert();

  const autostartTip = useCallback(() => {
    setSetting('steps_autostart_tip', 'shown');
    showAlert(
      'One more thing',
      'Your phone stops apps in the background unless they\'re allowed to "Autostart". Turn it on for GainQuest so your steps keep counting.',
      [
        { text: 'Later', style: 'cancel' },
        { text: 'Open settings', onPress: () => { if (!openAutostartSettings()) openAppSettings(); } },
      ]
    );
  }, [showAlert]);

  const batteryTip = useCallback(() => {
    markBatteryAsked();
    showAlert(
      'Keep steps accurate?',
      'Set GainQuest to "Unrestricted" (or "Don\'t optimise") battery use so Android doesn\'t stop step counting.',
      [
        { text: 'Later', style: 'cancel', onPress: () => { if (needsAutostartTip()) setTimeout(autostartTip, 350); } },
        {
          text: 'Open settings',
          onPress: () => {
            openBatterySettings();
            if (needsAutostartTip()) setTimeout(autostartTip, 600); // shown when they come back
          },
        },
      ]
    );
  }, [showAlert, autostartTip]);

  const turnOn = useCallback(async (): Promise<boolean> => {
    const r = await enableSteps();
    if (r === 'on') {
      // Only the motion-sensor counting needs the app to keep running
      if (getStepMode() === 'accel') {
        if (shouldAskBattery()) setTimeout(batteryTip, 300);
        else if (needsAutostartTip() && getSetting('steps_autostart_tip', '') !== 'shown') {
          setTimeout(autostartTip, 300);
        }
      }
      return true;
    }
    if (r === 'unsupported') {
      showAlert('Not available', "This phone can't count steps.");
    } else if (r === 'blocked') {
      showAlert(
        'Permission needed',
        'Allow "Physical activity" for GainQuest in your phone settings to count steps.',
        [
          { text: 'Cancel', style: 'cancel' },
          { text: 'Open settings', onPress: () => { openAppSettings(); } },
        ]
      );
    }
    // 'denied': the user just said no — the card keeps showing "Tap to enable"
    return false;
  }, [showAlert, batteryTip, autostartTip]);

  return useCallback((): Promise<boolean> => {
    if (getStepMode() !== 'accel') return turnOn();
    // No step chip: explain the motion-sensor counting before asking anything
    return new Promise<boolean>(resolve => {
      showAlert(
        'Track steps with motion sensor?',
        "Your phone doesn't have a step sensor, so GainQuest can count steps with its motion sensor instead. " +
        'To keep counting with the app closed it runs in the background and shows a small "Counting your steps" notification.',
        [
          { text: 'Not now', style: 'cancel', onPress: () => resolve(false) },
          { text: 'Turn on', onPress: () => { turnOn().then(resolve); } },
        ]
      );
    });
  }, [showAlert, turnOn]);
}

// ── Goal pop-up ───────────────────────────────────────────────────────────────

// The wheel: 1K, 2K ... 30K
const GOAL_MIN_K = 1;
const GOAL_MAX_K = 30;
const GOAL_ITEMS = Array.from({ length: GOAL_MAX_K - GOAL_MIN_K + 1 }, (_, i) => `${GOAL_MIN_K + i}K`);
const WHEEL_START_K = 5; // where the wheel starts when no goal is set yet (nothing is saved until Save)

/** Pick a daily steps goal on a scroll wheel, in whole K steps. */
export function StepsGoalModal({ visible, current, onClose, onSaved }: {
  visible: boolean;
  current: number;          // 0 = no goal yet
  onClose: () => void;
  onSaved: (goal: number) => void;
}) {
  const { C } = useTheme();
  const styles = makeStyles(C);
  const startK = current > 0
    ? Math.min(GOAL_MAX_K, Math.max(GOAL_MIN_K, Math.round(current / 1000)))
    : WHEEL_START_K;
  const [k, setK] = useState(startK);

  useEffect(() => {
    if (visible) setK(startK);
  }, [visible, startK]);

  const goal = k * 1000;

  const save = () => {
    updateGoals({ steps_goal: goal });
    onSaved(goal);
    onClose();
  };

  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose}>
      <TouchableOpacity style={styles.overlay} activeOpacity={1} onPress={onClose}>
        <TouchableOpacity activeOpacity={1} style={styles.sheet} onPress={e => e.stopPropagation()}>
          <View style={[styles.goalIcon, { backgroundColor: C.teal + '22' }]}>
            <Ionicons name="footsteps" size={28} color={C.teal} />
          </View>
          <Text style={styles.sheetTitle}>Daily steps goal</Text>
          <Text style={styles.sheetSub}>How many steps do you want to walk each day?</Text>

          <View style={styles.wheelRow}>
            <WheelPicker key={`g${visible}`} items={GOAL_ITEMS} width={110} itemHeight={44} visible={3} fontSize={30}
              index={k - GOAL_MIN_K} onChange={i => setK(GOAL_MIN_K + i)} />
            <Text style={[styles.wheelUnit, { color: C.muted }]}>steps</Text>
          </View>
          <Text style={[styles.wheelHint, { color: C.muted }]}>{goal.toLocaleString()} steps a day · scroll to change</Text>

          <TouchableOpacity activeOpacity={0.85} onPress={save}
            style={[styles.saveBtn, { backgroundColor: C.teal }]}>
            <Ionicons name="checkmark-circle" size={18} color="#fff" />
            <Text style={styles.saveTxt}>Save</Text>
          </TouchableOpacity>
          <TouchableOpacity onPress={onClose} style={styles.cancel}>
            <Text style={[styles.cancelTxt, { color: C.muted }]}>Cancel</Text>
          </TouchableOpacity>
        </TouchableOpacity>
      </TouchableOpacity>
    </Modal>
  );
}

// ── Widget ────────────────────────────────────────────────────────────────────

function ago(ms: number): string {
  const min = Math.round((Date.now() - ms) / 60000);
  if (min < 1) return 'just now';
  if (min < 60) return `${min} min ago`;
  const h = Math.round(min / 60);
  return h < 24 ? `${h} h ago` : 'over a day ago';
}

/** One footprint: sole + heel. */
function Foot({ color, w, h, mirror }: { color: string; w: number; h: number; mirror?: boolean }) {
  return (
    <Svg width={w} height={h} viewBox="0 0 10 17" style={mirror ? { transform: [{ scaleX: -1 }] } : undefined}>
      <Ellipse cx={5.4} cy={5.6} rx={4} ry={5.4} fill={color} />
      <Ellipse cx={4.6} cy={14} rx={2.9} ry={2.6} fill={color} />
    </Svg>
  );
}

/**
 * Two footprints taking turns, like walking: one foot lifts forward (and fades a little)
 * while the other stays planted, then they swap. Fixed size, so nothing around it moves.
 */
function WalkingIcon({ color, size, done }: { color: string; size: number; done?: boolean }) {
  const phase = useSharedValue(0);
  useEffect(() => {
    if (done) {
      cancelAnimation(phase);
      return;
    }
    phase.value = 0;
    phase.value = withRepeat(withTiming(1, { duration: 1100, easing: Easing.linear }), -1, false);
    return () => cancelAnimation(phase);
  }, [done, phase]);

  const footW = size * 0.38;
  const footH = size * 0.62;
  const lift = size * 0.16;
  // Left foot is up during the first half of each cycle, right foot during the second
  const left = useAnimatedStyle(() => {
    const up = Math.max(0, Math.sin(phase.value * 2 * Math.PI));
    return { opacity: 1 - up * 0.45, transform: [{ translateY: -up * lift }] };
  });
  const right = useAnimatedStyle(() => {
    const up = Math.max(0, -Math.sin(phase.value * 2 * Math.PI));
    return { opacity: 1 - up * 0.45, transform: [{ translateY: -up * lift }] };
  });

  if (done) return <Ionicons name="checkmark" size={size} color={color} />;
  return (
    <View style={{ width: size, height: size }}>
      <Animated.View style={[{ position: 'absolute', left: size * 0.06, top: size * 0.3 }, left]}>
        <Foot color={color} w={footW} h={footH} mirror />
      </Animated.View>
      <Animated.View style={[{ position: 'absolute', right: size * 0.06, top: size * 0.06 }, right]}>
        <Foot color={color} w={footW} h={footH} />
      </Animated.View>
    </View>
  );
}

export function StepsWidget({
  steps, goal, refreshKey, onChanged, highlight,
}: {
  steps: number;
  goal: number;            // 0 = no goal yet
  refreshKey?: number;     // bump to re-check the status (e.g. after Settings changed it)
  onChanged: () => void;   // reload the dashboard after new steps / turning on / a new goal
  highlight?: object;      // glow while being dragged
}) {
  const { C } = useTheme();
  const styles = makeStyles(C);
  const turnOn = useTurnOnSteps();
  const [status, setStatus] = useState<StepStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [goalOpen, setGoalOpen] = useState(false);

  const color = C.teal;
  const pct = goal > 0 ? Math.min(steps / goal, 1) : 0;
  const done = goal > 0 && steps >= goal;

  // Ring fills smoothly to the new value
  const ring = useSharedValue(0);
  useEffect(() => {
    ring.value = withTiming(pct, { duration: 800, easing: Easing.out(Easing.cubic) });
  }, [pct, ring]);
  const ringProps = useAnimatedProps(() => ({ strokeDashoffset: CIRC * (1 - ring.value) }));

  useEffect(() => {
    getStepStatus().then(setStatus);
  }, [refreshKey, steps]);

  if (status === null) return null;

  const goalModal = (
    <StepsGoalModal visible={goalOpen} current={goal}
      onClose={() => setGoalOpen(false)} onSaved={() => onChanged()} />
  );

  if (status !== 'on') {
    const removed = status === 'no_permission';
    return (
      <>
        <TouchableOpacity activeOpacity={0.85} disabled={busy}
          onPress={async () => {
            setBusy(true);
            try {
              const on = await turnOn();
              if (on) {
                onChanged();
                if (goal <= 0) setTimeout(() => setGoalOpen(true), 400); // no default goal: ask for one
              }
              setStatus(await getStepStatus());
            } finally { setBusy(false); }
          }}>
          <Card accent={color} style={highlight}>
            <View style={styles.row}>
              <View style={[styles.offIcon, { backgroundColor: color + '1F' }]}>
                <WalkingIcon color={color} size={24} />
              </View>
              <View style={{ flex: 1 }}>
                <Text style={styles.title} numberOfLines={1}>{removed ? 'Step counting paused' : 'Count your steps'}</Text>
                <Text style={styles.sub} numberOfLines={2}>
                  {removed ? 'The activity permission was turned off. Tap to enable.' : 'Tap to enable step tracking.'}
                </Text>
              </View>
              {/* Same size busy or not, so the text never re-wraps */}
              <View style={styles.badgeSlot}>
                {busy ? <ActivityIndicator color={color} /> : (
                  <View style={[styles.badge, { backgroundColor: color }]}>
                    <Text style={styles.badgeTxt}>Turn on</Text>
                  </View>
                )}
              </View>
            </View>
          </Card>
        </TouchableOpacity>
        {goalModal}
      </>
    );
  }

  const km = (steps * STRIDE_M) / 1000;
  const lastAt = Number(getSetting(STEP_LAST_READ_AT_KEY, '')) || 0;

  return (
    <>
      <TouchableOpacity activeOpacity={0.85} disabled={busy}
        onPress={async () => {
          setBusy(true);
          try {
            const r = await syncSteps();
            if (r.addedToday > 0) onChanged();
          } finally { setBusy(false); }
        }}
        accessibilityLabel={goal > 0 ? `Steps today: ${steps} of ${goal}` : `Steps today: ${steps}`}>
        <Card accent={color} style={highlight}>
          <View style={styles.row}>
            <View style={styles.ringWrap}>
              <Svg width={SIZE} height={SIZE} style={StyleSheet.absoluteFill}>
                <Circle cx={SIZE / 2} cy={SIZE / 2} r={R} stroke={color + '26'} strokeWidth={5} fill="none" />
                <AnimatedCircle cx={SIZE / 2} cy={SIZE / 2} r={R} stroke={color} strokeWidth={5} fill="none"
                  strokeDasharray={`${CIRC}`} animatedProps={ringProps} strokeLinecap="round"
                  transform={`rotate(-90 ${SIZE / 2} ${SIZE / 2})`} />
              </Svg>
              <WalkingIcon color={color} size={22} done={done} />
            </View>
            <View style={{ flex: 1 }}>
              <Text style={styles.big} numberOfLines={1}>{steps.toLocaleString()}</Text>
              <Text style={styles.sub} numberOfLines={1}>
                {goal > 0 ? `of ${goal.toLocaleString()} steps` : 'steps today'} · {km.toFixed(km < 10 ? 1 : 0)} km
              </Text>
              <Text style={[styles.tiny, { color: C.muted }]} numberOfLines={1}>
                {busy ? 'Updating…' : lastAt ? `Updated ${ago(lastAt)}` : 'Tap to refresh'}
              </Text>
            </View>
            <TouchableOpacity onPress={() => setGoalOpen(true)} activeOpacity={0.8}
              hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
              style={[styles.goalPill, { borderColor: color + '55', backgroundColor: color + (goal > 0 ? '14' : '') }, goal <= 0 && { backgroundColor: color }]}
              accessibilityLabel={goal > 0 ? 'Change steps goal' : 'Set steps goal'}>
              {goal > 0 ? (
                <>
                  <Text style={[styles.pct, { color: done ? color : C.textSub }]}>{Math.round(pct * 100)}%</Text>
                  <Text style={[styles.goalPillTxt, { color }]}>{formatK(goal)} ✎</Text>
                </>
              ) : (
                <Text style={[styles.goalPillTxt, { color: '#fff' }]}>Set goal</Text>
              )}
            </TouchableOpacity>
          </View>
        </Card>
      </TouchableOpacity>
      {goalModal}
    </>
  );
}

function makeStyles(C: any) {
  return StyleSheet.create({
    row:      { flexDirection: 'row', alignItems: 'center', gap: 14, padding: 14 },
    ringWrap: { width: SIZE, height: SIZE, alignItems: 'center', justifyContent: 'center' },
    offIcon:  { width: 48, height: 48, borderRadius: 24, alignItems: 'center', justifyContent: 'center' },
    title:    { fontSize: 15, fontWeight: '800', color: C.text },
    big:      { fontSize: 24, fontWeight: '800', color: C.text },
    sub:      { fontSize: 12, fontWeight: '600', color: C.muted, marginTop: 2 },
    tiny:     { fontSize: 11, fontWeight: '600', marginTop: 3 },
    pct:      { fontSize: 15, fontWeight: '800' },
    badge:    { paddingHorizontal: 12, paddingVertical: 7, borderRadius: 12 },
    badgeSlot: { width: 76, height: 32, alignItems: 'center', justifyContent: 'center' },
    badgeTxt: { color: '#fff', fontWeight: '800', fontSize: 12 },
    goalPill: { alignItems: 'center', justifyContent: 'center', borderWidth: 1, borderRadius: 12, width: 64, height: 44 },
    goalPillTxt: { fontSize: 11, fontWeight: '800', marginTop: 1 },

    overlay:    { flex: 1, backgroundColor: 'rgba(0,0,0,0.45)', justifyContent: 'center', padding: 20 },
    sheet:      { backgroundColor: C.card, borderRadius: 24, padding: 20, alignItems: 'center' },
    goalIcon:   { width: 56, height: 56, borderRadius: 28, alignItems: 'center', justifyContent: 'center', marginBottom: 10 },
    sheetTitle: { fontSize: 18, fontWeight: '800', color: C.text },
    sheetSub:   { fontSize: 13, fontWeight: '600', color: C.muted, marginTop: 4, textAlign: 'center' },
    wheelRow:   { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, marginTop: 14 },
    wheelUnit:  { fontSize: 16, fontWeight: '800' },
    wheelHint:  { fontSize: 12, fontWeight: '600', marginTop: 8 },
    saveBtn:    { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, alignSelf: 'stretch', paddingVertical: 13, borderRadius: 14, marginTop: 16 },
    saveTxt:    { color: '#fff', fontWeight: '800', fontSize: 15 },
    cancel:     { paddingVertical: 10, marginTop: 4 },
    cancelTxt:  { fontSize: 14, fontWeight: '700' },
  });
}
