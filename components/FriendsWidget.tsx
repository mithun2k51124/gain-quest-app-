// components/FriendsWidget.tsx — the Friends card on Home. Tapping it opens the Friends screen
// (friends list + step challenges). Shows invites / running challenges at a glance.
import React, { useCallback, useState } from 'react';
import { View, Text, StyleSheet, TouchableOpacity } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useFocusEffect, useRouter } from 'expo-router';
import { Card } from './ui';
import { useTheme } from '../contexts/ThemeContext';
import { Challenge, loadChallenges, phaseOf, uploadMySteps } from '../utils/challenges';

export function FriendsWidget({ highlight }: { highlight?: object }) {
  const { C } = useTheme();
  const styles = makeStyles(C);
  const router = useRouter();
  const [list, setList] = useState<Challenge[] | null>(null);

  useFocusEffect(useCallback(() => {
    let alive = true;
    uploadMySteps().then(loadChallenges).then(c => { if (alive) setList(c); });
    return () => { alive = false; };
  }, []));

  const invites = list?.filter(c => phaseOf(c) === 'invite').length ?? 0;
  const running = list?.filter(c => phaseOf(c) === 'running').length ?? 0;
  const sub = invites > 0 ? `${invites} challenge invite${invites > 1 ? 's' : ''} waiting`
    : running > 0 ? `${running} challenge${running > 1 ? 's' : ''} running`
    : 'See your friends and challenge them to a step battle.';

  return (
    <TouchableOpacity activeOpacity={0.85} onPress={() => router.push({ pathname: '/friends', params: { from: '/' } } as any)}>
      <Card accent={C.teal} style={highlight}>
        <View style={styles.row}>
          <View style={[styles.icon, { backgroundColor: C.teal + '1F' }]}>
            <Ionicons name="people" size={22} color={C.teal} />
          </View>
          <View style={{ flex: 1 }}>
            <Text style={styles.title}>Friends & challenges</Text>
            <Text style={[styles.sub, invites > 0 && { color: C.orange, fontWeight: '700' }]} numberOfLines={2}>{sub}</Text>
          </View>
          {invites > 0 && (
            <View style={[styles.badge, { backgroundColor: C.orange }]}>
              <Text style={styles.badgeTxt}>{invites}</Text>
            </View>
          )}
          <Ionicons name="chevron-forward" size={20} color={C.muted} />
        </View>
      </Card>
    </TouchableOpacity>
  );
}

function makeStyles(C: any) {
  return StyleSheet.create({
    row:      { flexDirection: 'row', alignItems: 'center', gap: 12, padding: 14 },
    icon:     { width: 40, height: 40, borderRadius: 14, alignItems: 'center', justifyContent: 'center' },
    title:    { fontSize: 15, fontWeight: '800', color: C.text },
    sub:      { fontSize: 12, color: C.muted, marginTop: 2, lineHeight: 16 },
    badge:    { minWidth: 22, height: 22, borderRadius: 11, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 6 },
    badgeTxt: { color: '#fff', fontSize: 12, fontWeight: '800' },
  });
}
