// components/CreateChallengeSheet.tsx — pop-up to start a step challenge with friends:
// "Most steps" over a few days, or "First to" a step target; pick start day and friends.
import React, { useEffect, useState } from 'react';
import { View, Text, StyleSheet, TouchableOpacity, Modal, ScrollView, ActivityIndicator, useWindowDimensions } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useTheme } from '../contexts/ThemeContext';
import { useCustomAlert } from '../contexts/AlertContext';
import { Person } from '../utils/friends';
import { ChallengeKind, createChallenge } from '../utils/challenges';
import { toDateStr } from '../db/database';

const TARGETS = [10000, 25000, 50000, 75000, 100000];
const LENGTHS = [1, 3, 7, 14, 30];
const MAX_FRIENDS = 15;

const k = (n: number) => `${n / 1000}K`;

export function CreateChallengeSheet({ visible, friends, onClose, onCreated }: {
  visible: boolean;
  friends: Person[];
  onClose: () => void;
  onCreated: () => void;
}) {
  const { C } = useTheme();
  const styles = makeStyles(C);
  const { showAlert } = useCustomAlert();
  const insets = useSafeAreaInsets();
  const { height } = useWindowDimensions();

  const [kind, setKind] = useState<ChallengeKind>('most');
  const [target, setTarget] = useState(50000);
  const [days, setDays] = useState(7);
  const [startTomorrow, setStartTomorrow] = useState(true);
  const [picked, setPicked] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);

  // Fresh form each time it opens
  useEffect(() => {
    if (visible) { setKind('most'); setTarget(50000); setDays(7); setStartTomorrow(true); setPicked([]); setBusy(false); }
  }, [visible]);

  const toggle = (id: string) => setPicked(p =>
    p.includes(id) ? p.filter(x => x !== id) : p.length >= MAX_FRIENDS ? p : [...p, id]);

  const handleCreate = async () => {
    if (!picked.length || busy) return;
    setBusy(true);
    const d = new Date();
    if (startTomorrow) d.setDate(d.getDate() + 1);
    const ok = await createChallenge({ kind, target: kind === 'target' ? target : null, start: toDateStr(d), days, friendIds: picked });
    setBusy(false);
    if (!ok) { showAlert('Could not create', 'Check your internet and try again.'); return; }
    onCreated();
  };

  const Chip = ({ label, on, onPress }: { label: string; on: boolean; onPress: () => void }) => (
    <TouchableOpacity onPress={onPress} activeOpacity={0.8}
      style={[styles.chip, { borderColor: on ? C.teal : C.border, backgroundColor: on ? C.teal : C.bg }]}>
      <Text style={[styles.chipTxt, { color: on ? '#fff' : C.text }]}>{label}</Text>
    </TouchableOpacity>
  );

  const KindBtn = ({ value, icon, title, sub }: { value: ChallengeKind; icon: string; title: string; sub: string }) => {
    const on = kind === value;
    return (
      <TouchableOpacity onPress={() => setKind(value)} activeOpacity={0.85}
        style={[styles.kindBtn, { borderColor: on ? C.teal : C.border, backgroundColor: on ? C.teal + '18' : C.bg }]}>
        <Ionicons name={icon as any} size={22} color={on ? C.teal : C.muted} />
        <Text style={[styles.kindTitle, { color: on ? C.teal : C.text }]}>{title}</Text>
        <Text style={styles.kindSub}>{sub}</Text>
      </TouchableOpacity>
    );
  };

  const summary = kind === 'most'
    ? `Most steps in ${days} day${days > 1 ? 's' : ''} wins.`
    : `First to ${target.toLocaleString()} steps wins (within ${days} day${days > 1 ? 's' : ''}).`;

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      <TouchableOpacity style={styles.overlay} activeOpacity={1} onPress={onClose}>
        <TouchableOpacity activeOpacity={1} onPress={e => e.stopPropagation()}
          style={[styles.sheet, { backgroundColor: C.card, paddingBottom: 16 + insets.bottom, maxHeight: height * 0.9 }]}>
          <View style={styles.handle} />
          <View style={styles.headRow}>
            <Text style={styles.title}>New step challenge</Text>
            <TouchableOpacity onPress={onClose} hitSlop={10} accessibilityLabel="Close">
              <Ionicons name="close" size={24} color={C.muted} />
            </TouchableOpacity>
          </View>

          <ScrollView showsVerticalScrollIndicator={false} keyboardShouldPersistTaps="handled">
            <Text style={styles.label}>Type</Text>
            <View style={{ flexDirection: 'row', gap: 10 }}>
              <KindBtn value="most" icon="podium-outline" title="Most steps" sub="Most steps by the end wins" />
              <KindBtn value="target" icon="flag-outline" title="First to target" sub="First to reach it wins" />
            </View>

            {kind === 'target' && (
              <>
                <Text style={styles.label}>Target</Text>
                <View style={styles.chips}>
                  {TARGETS.map(t => <Chip key={t} label={k(t)} on={target === t} onPress={() => setTarget(t)} />)}
                </View>
              </>
            )}

            <Text style={styles.label}>{kind === 'most' ? 'Length' : 'Time limit'}</Text>
            <View style={styles.chips}>
              {LENGTHS.map(d => <Chip key={d} label={`${d} day${d > 1 ? 's' : ''}`} on={days === d} onPress={() => setDays(d)} />)}
            </View>

            <Text style={styles.label}>Starts</Text>
            <View style={styles.chips}>
              <Chip label="Tomorrow" on={startTomorrow} onPress={() => setStartTomorrow(true)} />
              <Chip label="Today" on={!startTomorrow} onPress={() => setStartTomorrow(false)} />
            </View>
            {!startTomorrow && <Text style={styles.note}>Steps already walked today count too.</Text>}

            <Text style={styles.label}>Friends ({picked.length} picked)</Text>
            {friends.length === 0 ? (
              <Text style={styles.note}>Add friends first, then you can challenge them.</Text>
            ) : friends.map(p => {
              const on = picked.includes(p.id);
              return (
                <TouchableOpacity key={p.id} onPress={() => toggle(p.id)} activeOpacity={0.8} style={styles.friendRow}>
                  <View style={[styles.avatar, { backgroundColor: p.avatar_color }]}>
                    <Text style={styles.avatarTxt}>{p.username.charAt(0).toUpperCase()}</Text>
                  </View>
                  <Text style={styles.friendName} numberOfLines={1}>@{p.username}</Text>
                  <Ionicons name={on ? 'checkbox' : 'square-outline'} size={24} color={on ? C.teal : C.muted} />
                </TouchableOpacity>
              );
            })}

            <Text style={[styles.note, { marginTop: 14 }]}>{summary}</Text>
            <TouchableOpacity onPress={handleCreate} disabled={!picked.length || busy} activeOpacity={0.85}
              style={[styles.createBtn, { backgroundColor: C.teal }, (!picked.length || busy) && { opacity: 0.5 }]}>
              {busy ? <ActivityIndicator color="#fff" /> : (
                <>
                  <Ionicons name="paper-plane" size={17} color="#fff" />
                  <Text style={styles.createTxt}>Send challenge</Text>
                </>
              )}
            </TouchableOpacity>
          </ScrollView>
        </TouchableOpacity>
      </TouchableOpacity>
    </Modal>
  );
}

function makeStyles(C: any) {
  return StyleSheet.create({
    overlay:    { flex: 1, backgroundColor: 'rgba(0,0,0,0.55)', justifyContent: 'flex-end' },
    sheet:      { borderTopLeftRadius: 24, borderTopRightRadius: 24, paddingHorizontal: 20, paddingTop: 12 },
    handle:     { alignSelf: 'center', width: 40, height: 4, borderRadius: 2, backgroundColor: 'rgba(150,150,150,0.3)', marginBottom: 12 },
    headRow:    { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 4 },
    title:      { fontSize: 20, fontWeight: '800', color: C.text },
    label:      { fontSize: 13, fontWeight: '800', color: C.muted, marginTop: 18, marginBottom: 8, textTransform: 'uppercase', letterSpacing: 0.5 },
    note:       { fontSize: 13, color: C.muted, marginTop: 6, lineHeight: 19 },
    chips:      { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
    chip:       { borderWidth: 1.5, borderRadius: 12, paddingHorizontal: 14, paddingVertical: 9, minHeight: 40, justifyContent: 'center' },
    chipTxt:    { fontSize: 14, fontWeight: '800' },
    kindBtn:    { flex: 1, borderWidth: 1.5, borderRadius: 16, padding: 12, gap: 4 },
    kindTitle:  { fontSize: 15, fontWeight: '800' },
    kindSub:    { fontSize: 12, color: C.muted, lineHeight: 16 },
    friendRow:  { flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 8, minHeight: 52 },
    friendName: { flex: 1, fontSize: 15, fontWeight: '700', color: C.text },
    avatar:     { width: 36, height: 36, borderRadius: 18, alignItems: 'center', justifyContent: 'center' },
    avatarTxt:  { color: '#fff', fontSize: 15, fontWeight: '800' },
    createBtn:  { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, borderRadius: 14, paddingVertical: 14, marginTop: 12, minHeight: 50 },
    createTxt:  { color: '#fff', fontSize: 16, fontWeight: '800' },
  });
}
