// app/friends.tsx — Friends screen (opens from the Friends card on Home):
// step challenges with friends at the top, then the friends list / search / requests.
import React, { useCallback, useState } from 'react';
import { View, Text, StyleSheet, TouchableOpacity, ActivityIndicator } from 'react-native';
import { useFocusEffect, useRouter } from 'expo-router';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import { Card, SectionHeader, ProgressBar } from '../components/ui';
import { RefreshScrollView } from '../components/PullToRefresh';
import { HeaderBack } from '../components/HeaderBack';
import { SettingsButton } from '../components/SettingsButton';
import { FriendsCard } from '../components/FriendsCard';
import { CreateChallengeSheet } from '../components/CreateChallengeSheet';
import { TITLE_STYLE } from '../constants/fonts';
import { useTheme } from '../contexts/ThemeContext';
import { useCustomAlert } from '../contexts/AlertContext';
import { AccountState, loadAccount } from '../utils/account';
import { Person, loadFriends } from '../utils/friends';
import {
  Challenge, loadChallenges, leaveChallenge, phaseOf, respondChallenge, uploadMySteps, winnerOf,
} from '../utils/challenges';
import { syncSteps } from '../utils/steps';
import { getSetting, todayStr } from '../db/database';

const parseDay = (s: string) => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); };
const fmtDay = (s: string) => parseDay(s).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
const daysBetween = (a: string, b: string) => Math.round((parseDay(b).getTime() - parseDay(a).getTime()) / 86400000);
const fmtSteps = (n: number) => n.toLocaleString();

export default function FriendsScreen() {
  const { C } = useTheme();
  const styles = makeStyles(C);
  const router = useRouter();
  const { showAlert } = useCustomAlert();

  const [account, setAccount] = useState<AccountState | null>(null);
  const [challenges, setChallenges] = useState<Challenge[] | null>(null);
  const [challengesFailed, setChallengesFailed] = useState(false);
  const [friends, setFriends] = useState<Person[]>([]);
  const [sheetOpen, setSheetOpen] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [friendsKey, setFriendsKey] = useState(0);
  const stepsOn = getSetting('steps_enabled', 'false') === 'true';

  const loadAll = useCallback(async (forceUpload = false) => {
    const a = await loadAccount();
    setAccount(a);
    if (a.status !== 'ready') return;
    await syncSteps();
    await uploadMySteps(forceUpload);
    const [c, f] = await Promise.all([loadChallenges(), loadFriends()]);
    if (c) { setChallenges(c); setChallengesFailed(false); } else setChallengesFailed(true);
    if (f) setFriends(f.friends);
  }, []);

  useFocusEffect(useCallback(() => { loadAll(); }, [loadAll]));

  const onRefresh = async () => { setFriendsKey(k => k + 1); await loadAll(true); };

  const run = async (id: string, fn: () => Promise<boolean>, failMsg: string) => {
    setBusyId(id);
    const ok = await fn();
    if (!ok) showAlert('Something went wrong', failMsg);
    const c = await loadChallenges();
    if (c) setChallenges(c);
    setBusyId(null);
  };

  const handleLeave = (c: Challenge) => {
    const cancel = c.is_creator;
    showAlert(cancel ? 'Cancel challenge?' : 'Leave challenge?',
      cancel ? 'This ends the challenge for everyone in it.' : 'You will be removed from this challenge.', [
        { text: 'Keep', style: 'cancel' },
        { text: cancel ? 'Cancel it' : 'Leave', style: 'destructive',
          onPress: () => run(c.id, () => leaveChallenge(c.id), 'Check your internet and try again.') },
      ]);
  };

  const openSheet = () => {
    if (!friends.length) { showAlert('No friends yet', 'Add a friend below first, then you can challenge them.'); return; }
    setSheetOpen(true);
  };

  // ── One challenge ──────────────────────────────────────────────────────────
  const renderChallenge = (c: Challenge) => {
    const phase = phaseOf(c);
    const today = todayStr();
    const winner = phase === 'finished' ? winnerOf(c) : null;
    const title = c.kind === 'most' ? `Most steps · ${daysBetween(c.start_day, c.end_day) + 1} day${c.start_day === c.end_day ? '' : 's'}`
      : `First to ${fmtSteps(c.target ?? 0)} steps`;
    const dates = c.start_day === c.end_day ? fmtDay(c.start_day) : `${fmtDay(c.start_day)} – ${fmtDay(c.end_day)}`;

    let pill = '', pillColor = C.teal;
    if (phase === 'invite') { pill = 'Invite'; pillColor = C.orange; }
    else if (phase === 'upcoming') { const d = daysBetween(today, c.start_day); pill = d === 1 ? 'Starts tomorrow' : `Starts in ${d} days`; pillColor = C.accent; }
    else if (phase === 'running') { const d = daysBetween(today, c.end_day); pill = d === 0 ? 'Last day' : `${d + 1} days left`; }
    else { pill = 'Ended'; pillColor = C.muted; }

    const joined = c.members.filter(m => m.status === 'joined');
    const invited = c.members.filter(m => m.status === 'invited');
    const busy = busyId === c.id;

    return (
      <Card key={c.id} accent={C.teal} style={{ marginBottom: 12 }}>
        <View style={styles.pad}>
          <View style={styles.chHead}>
            <View style={[styles.chIcon, { backgroundColor: C.teal + '1F' }]}>
              <Ionicons name={c.kind === 'most' ? 'podium-outline' : 'flag-outline'} size={20} color={C.teal} />
            </View>
            <View style={{ flex: 1 }}>
              <Text style={styles.chTitle} numberOfLines={1}>{title}</Text>
              <Text style={styles.chSub} numberOfLines={1}>{dates} · by {c.is_creator ? 'you' : `@${c.creator}`}</Text>
            </View>
            <View style={[styles.pill, { backgroundColor: pillColor + '22' }]}>
              <Text style={[styles.pillTxt, { color: pillColor }]}>{pill}</Text>
            </View>
          </View>

          {phase === 'invite' ? (
            <>
              <Text style={styles.note}>
                @{c.creator} challenged you{c.members.length > 2 ? ` and ${c.members.length - 2} other${c.members.length > 3 ? 's' : ''}` : ''}.
                {c.kind === 'most' ? ' Most steps wins.' : ' First to reach the target wins.'}
              </Text>
              {busy ? <ActivityIndicator color={C.teal} style={{ marginTop: 12 }} /> : (
                <View style={{ flexDirection: 'row', gap: 10, marginTop: 12 }}>
                  <TouchableOpacity style={[styles.btn, { backgroundColor: C.teal, flex: 1 }]} activeOpacity={0.85}
                    onPress={() => run(c.id, () => respondChallenge(c.id, true), 'Could not join. Check your internet and try again.')}>
                    <Ionicons name="checkmark" size={17} color="#fff" />
                    <Text style={styles.btnTxt}>Accept</Text>
                  </TouchableOpacity>
                  <TouchableOpacity style={[styles.btn, { borderWidth: 1.5, borderColor: C.border, flex: 1 }]} activeOpacity={0.85}
                    onPress={() => run(c.id, () => respondChallenge(c.id, false), 'Check your internet and try again.')}>
                    <Text style={[styles.btnTxt, { color: C.muted }]}>Decline</Text>
                  </TouchableOpacity>
                </View>
              )}
            </>
          ) : (
            <>
              {phase === 'finished' && (
                <Text style={[styles.result, { color: winner ? C.orange : C.muted }]}>
                  {winner ? `🏆 ${winner.is_me ? 'You won!' : `@${winner.username} won`}`
                    : c.kind === 'target' ? 'No one reached the target.' : 'No steps were counted.'}
                </Text>
              )}
              {joined.map((m, i) => (
                <View key={m.user_id} style={styles.memberRow}>
                  <Text style={[styles.rank, { color: i === 0 && phase !== 'upcoming' ? C.orange : C.muted }]}>{i + 1}</Text>
                  <View style={[styles.avatar, { backgroundColor: m.avatar_color }]}>
                    <Text style={styles.avatarTxt}>{m.username.charAt(0).toUpperCase()}</Text>
                  </View>
                  <View style={{ flex: 1 }}>
                    <View style={{ flexDirection: 'row', alignItems: 'center' }}>
                      <Text style={[styles.memberName, m.is_me && { color: C.teal }]} numberOfLines={1}>
                        {m.is_me ? 'You' : `@${m.username}`}
                      </Text>
                      {c.kind === 'target' && m.reached_at && <Ionicons name="flag" size={14} color={C.orange} style={{ marginLeft: 6 }} />}
                    </View>
                    {c.kind === 'target' && (
                      <View style={{ marginTop: 5 }}>
                        <ProgressBar value={m.total / (c.target || 1)} color={C.teal} height={6} />
                      </View>
                    )}
                  </View>
                  <Text style={styles.memberSteps}>{fmtSteps(m.total)}</Text>
                </View>
              ))}
              {invited.length > 0 && (
                <Text style={styles.note}>
                  Waiting for {invited.map(m => `@${m.username}`).join(', ')} to accept.
                </Text>
              )}
              {busy ? <ActivityIndicator color={C.teal} style={{ marginTop: 10 }} /> : phase !== 'finished' && (
                <TouchableOpacity onPress={() => handleLeave(c)} style={styles.link} hitSlop={8}>
                  <Text style={[styles.linkTxt, { color: C.red }]}>{c.is_creator ? 'Cancel challenge' : 'Leave challenge'}</Text>
                </TouchableOpacity>
              )}
            </>
          )}
        </View>
      </Card>
    );
  };

  // ── Screen ─────────────────────────────────────────────────────────────────
  const ready = account?.status === 'ready';
  const order: Record<string, number> = { invite: 0, running: 1, upcoming: 2, finished: 3 };
  const sorted = (challenges ?? []).slice().sort((a, b) => order[phaseOf(a)] - order[phaseOf(b)]);

  return (
    <SafeAreaView style={styles.safe}>
      <View style={styles.header}>
        <HeaderBack self="/friends" />
        <Text style={[styles.headerTitle, { flex: 1 }]}>Friends</Text>
        <SettingsButton />
      </View>

      <RefreshScrollView onRefresh={onRefresh} contentContainerStyle={styles.scroll}>
        {!account ? (
          <ActivityIndicator color={C.accent} style={{ marginTop: 40 }} />
        ) : !ready ? (
          <Card accent={C.accent}>
            <View style={[styles.pad, { alignItems: 'center' }]}>
              <Ionicons name={account.status === 'offline' ? 'cloud-offline-outline' : 'people-outline'} size={40} color={C.accent} />
              <Text style={[styles.chTitle, { marginTop: 10, textAlign: 'center' }]}>
                {account.status === 'offline' ? "Can't connect right now" : 'Sign in to add friends'}
              </Text>
              <Text style={[styles.note, { textAlign: 'center' }]}>
                {account.status === 'offline' ? 'Check your internet, then pull down to try again.'
                  : account.status === 'needs_username' ? 'Pick a username in Settings to add friends and start step challenges.'
                  : 'Sign in with Google in Settings to add friends and start step challenges.'}
              </Text>
              {account.status !== 'offline' && (
                <TouchableOpacity style={[styles.btn, { backgroundColor: C.accent, marginTop: 14, paddingHorizontal: 20 }]} activeOpacity={0.85}
                  onPress={() => router.navigate({ pathname: '/settings', params: { from: '/friends' } } as any)}>
                  <Ionicons name="settings-outline" size={17} color="#fff" />
                  <Text style={styles.btnTxt}>Open Settings</Text>
                </TouchableOpacity>
              )}
            </View>
          </Card>
        ) : (
          <>
            <View style={styles.sectionRow}>
              <SectionHeader title="Step challenges" icon="footsteps-outline" />
              <TouchableOpacity onPress={openSheet} activeOpacity={0.85} style={[styles.newBtn, { backgroundColor: C.teal }]}>
                <Ionicons name="add" size={16} color="#fff" />
                <Text style={styles.newTxt}>New</Text>
              </TouchableOpacity>
            </View>

            {!stepsOn && (
              <Text style={[styles.note, { color: C.orange, marginBottom: 10 }]}>
                Steps are off on this phone, so your steps won't count. Turn them on in Settings.
              </Text>
            )}

            {challenges === null ? (
              challengesFailed
                ? <TouchableOpacity onPress={() => loadAll(true)}><Text style={[styles.note, { color: C.orange }]}>Can't load challenges. Tap to try again.</Text></TouchableOpacity>
                : <ActivityIndicator color={C.teal} style={{ marginVertical: 16 }} />
            ) : sorted.length === 0 ? (
              <Card accent={C.teal}>
                <TouchableOpacity style={styles.pad} onPress={openSheet} activeOpacity={0.85}>
                  <Text style={styles.chTitle}>No challenges yet</Text>
                  <Text style={styles.note}>Challenge friends to walk the most steps, or race to a step target.</Text>
                </TouchableOpacity>
              </Card>
            ) : sorted.map(renderChallenge)}

            <View style={{ marginTop: 10 }}>
              <SectionHeader title="My friends" icon="people-outline" />
            </View>
            <FriendsCard key={friendsKey} onChanged={() => loadFriends().then(f => f && setFriends(f.friends))} />
          </>
        )}
      </RefreshScrollView>

      <CreateChallengeSheet visible={sheetOpen} friends={friends}
        onClose={() => setSheetOpen(false)}
        onCreated={async () => { setSheetOpen(false); const c = await loadChallenges(); if (c) setChallenges(c); }} />
    </SafeAreaView>
  );
}

function makeStyles(C: any) {
  return StyleSheet.create({
    safe:        { flex: 1, backgroundColor: C.bg },
    header:      { flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 16, paddingVertical: 14, backgroundColor: C.bg, borderBottomWidth: 1, borderBottomColor: C.border },
    headerTitle: { ...TITLE_STYLE, color: C.text },
    scroll:      { padding: 16, paddingBottom: 120 },
    pad:         { padding: 16 },
    sectionRow:  { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
    newBtn:      { flexDirection: 'row', alignItems: 'center', gap: 4, borderRadius: 10, paddingHorizontal: 12, paddingVertical: 7, minHeight: 34 },
    newTxt:      { color: '#fff', fontSize: 13, fontWeight: '800' },
    chHead:      { flexDirection: 'row', alignItems: 'center', gap: 10 },
    chIcon:      { width: 38, height: 38, borderRadius: 12, alignItems: 'center', justifyContent: 'center' },
    chTitle:     { fontSize: 16, fontWeight: '800', color: C.text },
    chSub:       { fontSize: 12, color: C.muted, marginTop: 2 },
    pill:        { borderRadius: 10, paddingHorizontal: 8, paddingVertical: 4 },
    pillTxt:     { fontSize: 11, fontWeight: '800' },
    note:        { fontSize: 13, color: C.muted, marginTop: 8, lineHeight: 19 },
    result:      { fontSize: 15, fontWeight: '800', marginTop: 12 },
    memberRow:   { flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 7, marginTop: 4 },
    rank:        { width: 18, fontSize: 15, fontWeight: '800', textAlign: 'center' },
    avatar:      { width: 32, height: 32, borderRadius: 16, alignItems: 'center', justifyContent: 'center' },
    avatarTxt:   { color: '#fff', fontSize: 14, fontWeight: '800' },
    memberName:  { fontSize: 15, fontWeight: '700', color: C.text, flexShrink: 1 },
    memberSteps: { fontSize: 15, fontWeight: '800', color: C.text, minWidth: 64, textAlign: 'right' },
    btn:         { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6, borderRadius: 12, paddingVertical: 11, minHeight: 44 },
    btnTxt:      { color: '#fff', fontSize: 15, fontWeight: '800' },
    link:        { alignSelf: 'center', marginTop: 12, padding: 4 },
    linkTxt:     { fontSize: 13, fontWeight: '700' },
  });
}
