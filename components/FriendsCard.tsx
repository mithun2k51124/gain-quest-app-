// components/FriendsCard.tsx — in Settings, under the account once a username is picked:
// search people by username and add them, accept / decline requests, see and remove friends.
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { View, Text, StyleSheet, TouchableOpacity, TextInput, ActivityIndicator } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useFocusEffect } from 'expo-router';
import { Card } from './ui';
import { useTheme } from '../contexts/ThemeContext';
import { useCustomAlert } from '../contexts/AlertContext';
import {
  FriendsData, Person, Relation, loadFriends, relationOf, searchUsers,
  sendFriendRequest, acceptFriendRequest, removeFriendship,
} from '../utils/friends';

export function FriendsCard({ onChanged }: { onChanged?: () => void } = {}) {
  const { C } = useTheme();
  const styles = makeStyles(C);
  const { showAlert } = useCustomAlert();
  const [data, setData] = useState<FriendsData | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<Person[] | null>(null); // null = not searched / offline
  const [searching, setSearching] = useState(false);
  const [searchOffline, setSearchOffline] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const searchSeq = useRef(0);

  const refresh = useCallback(async () => {
    const d = await loadFriends();
    if (d) { setData(d); setLoadFailed(false); } else setLoadFailed(true);
  }, []);

  // Reload whenever Settings is opened, so new requests show up
  useFocusEffect(useCallback(() => { refresh(); }, [refresh]));

  // Search a moment after typing stops
  useEffect(() => {
    const q = query.trim();
    if (q.length < 2) { setResults(null); setSearching(false); setSearchOffline(false); return; }
    setSearching(true);
    const seq = ++searchSeq.current;
    const t = setTimeout(async () => {
      const r = await searchUsers(q);
      if (seq !== searchSeq.current) return; // a newer search is running
      setSearching(false);
      setSearchOffline(r === null);
      setResults(r);
    }, 400);
    return () => clearTimeout(t);
  }, [query]);

  const run = async (id: string, fn: () => Promise<void>) => {
    setBusyId(id);
    try { await fn(); await refresh(); onChanged?.(); } finally { setBusyId(null); }
  };

  const handleAdd = (p: Person) => run(p.id, async () => {
    const r = await sendFriendRequest(p.username);
    if (r === 'accepted') showAlert('You\'re now friends', `@${p.username} had already sent you a request, so you're friends now.`);
    else if (r === 'not_found') showAlert('Not found', `@${p.username} doesn't exist any more.`);
    else if (r === 'failed') showAlert('Could not send', 'Check your internet and try again.');
  });

  const handleAccept = (p: Person) => run(p.id, async () => {
    if (!(await acceptFriendRequest(p.id))) showAlert('Could not accept', 'Check your internet and try again.');
  });

  const handleRemove = (p: Person, kind: 'decline' | 'cancel' | 'unfriend') => {
    const doIt = () => run(p.id, async () => {
      if (!(await removeFriendship(p.id))) showAlert('Something went wrong', 'Check your internet and try again.');
    });
    if (kind === 'unfriend') {
      showAlert('Remove friend?', `Remove @${p.username} from your friends? You can add each other again later.`, [
        { text: 'Cancel', style: 'cancel' },
        { text: 'Remove', style: 'destructive', onPress: doIt },
      ]);
    } else doIt();
  };

  const Avatar = ({ p }: { p: Person }) => (
    <View style={[styles.avatar, { backgroundColor: p.avatar_color }]}>
      <Text style={styles.avatarTxt}>{p.username.charAt(0).toUpperCase()}</Text>
    </View>
  );

  const SmallBtn = ({ label, icon, color, filled, onPress, disabled }: {
    label: string; icon: string; color: string; filled?: boolean; onPress?: () => void; disabled?: boolean;
  }) => (
    <TouchableOpacity onPress={onPress} disabled={disabled || !onPress} activeOpacity={0.8}
      style={[styles.smallBtn, { borderColor: color, backgroundColor: filled ? color : 'transparent' }, disabled && { opacity: 0.5 }]}>
      <Ionicons name={icon as any} size={14} color={filled ? '#fff' : color} />
      <Text style={[styles.smallBtnTxt, { color: filled ? '#fff' : color }]}>{label}</Text>
    </TouchableOpacity>
  );

  const actionFor = (p: Person, rel: Relation) => {
    if (busyId === p.id) return <ActivityIndicator size="small" color={C.accent} />;
    switch (rel) {
      case 'friend':   return <SmallBtn label="Friends" icon="checkmark" color={C.green} />;
      case 'outgoing': return <SmallBtn label="Requested" icon="time-outline" color={C.muted} />;
      case 'incoming': return <SmallBtn label="Accept" icon="checkmark" color={C.green} filled onPress={() => handleAccept(p)} />;
      default:         return <SmallBtn label="Add" icon="person-add" color={C.accent} filled onPress={() => handleAdd(p)} />;
    }
  };

  const Row = ({ p, right }: { p: Person; right: React.ReactNode }) => (
    <View style={styles.personRow}>
      <Avatar p={p} />
      <Text style={styles.personName} numberOfLines={1}>@{p.username}</Text>
      <View style={styles.rowRight}>{right}</View>
    </View>
  );

  const searchActive = query.trim().length >= 2;

  return (
    <Card accent={C.accent}>
      <View style={styles.pad}>
        {/* ── Find people ── */}
        <Text style={styles.title}>Find friends</Text>
        <View style={[styles.inputRow, { borderColor: C.border }]}>
          <Ionicons name="search" size={16} color={C.muted} style={{ marginRight: 6 }} />
          <Text style={[styles.at, { color: C.muted }]}>@</Text>
          <TextInput
            style={[styles.input, { color: C.text }]}
            value={query}
            onChangeText={t => setQuery(t.replace(/\s/g, '').replace(/^@/, '').toLowerCase())}
            placeholder="search username"
            placeholderTextColor={C.muted}
            autoCapitalize="none"
            autoCorrect={false}
            maxLength={20}
            returnKeyType="search"
          />
          {searching ? <ActivityIndicator size="small" color={C.muted} /> : query.length > 0 && (
            <TouchableOpacity onPress={() => setQuery('')} hitSlop={10} accessibilityLabel="Clear search">
              <Ionicons name="close-circle" size={18} color={C.muted} />
            </TouchableOpacity>
          )}
        </View>

        {searchActive && !searching && (
          searchOffline ? <Text style={[styles.note, { color: C.orange }]}>Can't search right now. Are you online?</Text>
          : results && results.length === 0 ? <Text style={styles.note}>No one with a username starting with "{query.trim()}".</Text>
          : results?.map(p => <Row key={p.id} p={p} right={actionFor(p, relationOf(p.id, data))} />)
        )}
        {!searchActive && query.length === 1 && <Text style={styles.note}>Type at least 2 letters.</Text>}

        {/* ── Requests to me ── */}
        {!!data?.incoming.length && (
          <>
            <Text style={styles.section}>Friend requests ({data.incoming.length})</Text>
            {data.incoming.map(p => (
              <Row key={p.id} p={p} right={busyId === p.id ? <ActivityIndicator size="small" color={C.accent} /> : (
                <>
                  <SmallBtn label="Accept" icon="checkmark" color={C.green} filled onPress={() => handleAccept(p)} />
                  <TouchableOpacity onPress={() => handleRemove(p, 'decline')} hitSlop={8} style={styles.iconBtn} accessibilityLabel={`Decline @${p.username}`}>
                    <Ionicons name="close" size={20} color={C.muted} />
                  </TouchableOpacity>
                </>
              )} />
            ))}
          </>
        )}

        {/* ── Requests I sent ── */}
        {!!data?.outgoing.length && (
          <>
            <Text style={styles.section}>Sent requests</Text>
            {data.outgoing.map(p => (
              <Row key={p.id} p={p} right={busyId === p.id ? <ActivityIndicator size="small" color={C.accent} /> : (
                <SmallBtn label="Cancel" icon="close" color={C.muted} onPress={() => handleRemove(p, 'cancel')} />
              )} />
            ))}
          </>
        )}

        {/* ── Friends ── */}
        <Text style={styles.section}>My friends{data ? ` (${data.friends.length})` : ''}</Text>
        {!data ? (
          loadFailed
            ? <TouchableOpacity onPress={refresh}><Text style={[styles.note, { color: C.orange }]}>Can't load friends. Tap to try again.</Text></TouchableOpacity>
            : <ActivityIndicator color={C.accent} style={{ marginTop: 8 }} />
        ) : data.friends.length === 0 ? (
          <Text style={styles.note}>No friends yet. Search a username above to add someone.</Text>
        ) : data.friends.map(p => (
          <Row key={p.id} p={p} right={busyId === p.id ? <ActivityIndicator size="small" color={C.accent} /> : (
            <TouchableOpacity onPress={() => handleRemove(p, 'unfriend')} hitSlop={8} style={styles.iconBtn} accessibilityLabel={`Remove @${p.username}`}>
              <Ionicons name="person-remove-outline" size={18} color={C.muted} />
            </TouchableOpacity>
          )} />
        ))}
      </View>
    </Card>
  );
}

function makeStyles(C: any) {
  return StyleSheet.create({
    pad:         { padding: 16 },
    title:       { fontSize: 16, fontWeight: '800', color: C.text },
    section:     { fontSize: 13, fontWeight: '800', color: C.muted, marginTop: 18, marginBottom: 2, textTransform: 'uppercase', letterSpacing: 0.5 },
    note:        { fontSize: 13, color: C.muted, marginTop: 8, lineHeight: 19 },
    inputRow:    { flexDirection: 'row', alignItems: 'center', borderWidth: 1.5, borderRadius: 14, paddingHorizontal: 12, marginTop: 12, backgroundColor: C.bg },
    at:          { fontSize: 16, fontWeight: '800', marginRight: 2 },
    input:       { flex: 1, fontSize: 16, fontWeight: '700', paddingVertical: 11 },
    personRow:   { flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 8, minHeight: 52 },
    personName:  { flex: 1, fontSize: 15, fontWeight: '700', color: C.text },
    rowRight:    { flexDirection: 'row', alignItems: 'center', gap: 6 },
    avatar:      { width: 36, height: 36, borderRadius: 18, alignItems: 'center', justifyContent: 'center' },
    avatarTxt:   { color: '#fff', fontSize: 15, fontWeight: '800' },
    smallBtn:    { flexDirection: 'row', alignItems: 'center', gap: 4, borderWidth: 1.5, borderRadius: 10, paddingHorizontal: 10, paddingVertical: 6, minHeight: 34 },
    smallBtnTxt: { fontSize: 12, fontWeight: '800' },
    iconBtn:     { padding: 6 },
  });
}
