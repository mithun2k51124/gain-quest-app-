// components/AccountCard.tsx — the optional account in Settings: "Continue with Google", then pick a
// unique username (checked live), then it shows @username with Sign out / Delete account.
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { View, Text, StyleSheet, TouchableOpacity, TextInput, ActivityIndicator } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { Card, Btn, SectionHeader } from './ui';
import { FriendsCard } from './FriendsCard';
import { useTheme } from '../contexts/ThemeContext';
import { useCustomAlert } from '../contexts/AlertContext';
import {
  AccountState, loadAccount, signInWithGoogle, isUsernameAvailable, claimUsername,
  signOut, deleteAccount, normalizeUsername, USERNAME_RE,
} from '../utils/account';
import { googleSignInAvailable } from '../modules/google-signin';

type Check = 'idle' | 'checking' | 'available' | 'taken' | 'invalid' | 'offline';

export function AccountCard() {
  const { C } = useTheme();
  const styles = makeStyles(C);
  const { showAlert } = useCustomAlert();
  const [state, setState] = useState<AccountState | null>(null);
  const [busy, setBusy] = useState(false);
  const [name, setName] = useState('');
  const [check, setCheck] = useState<Check>('idle');
  const checkSeq = useRef(0);

  const refresh = useCallback(async () => {
    try { setState(await loadAccount()); } catch { setState({ status: 'signed_out' }); }
  }, []);
  useEffect(() => { refresh(); }, [refresh]);

  // Live "available / taken" check, a moment after typing stops
  useEffect(() => {
    if (state?.status !== 'needs_username') return;
    const n = normalizeUsername(name);
    if (!n) { setCheck('idle'); return; }
    if (!USERNAME_RE.test(n)) { setCheck('invalid'); return; }
    setCheck('checking');
    const seq = ++checkSeq.current;
    const t = setTimeout(async () => {
      const ok = await isUsernameAvailable(n);
      if (seq !== checkSeq.current) return; // a newer check is running
      setCheck(ok === null ? 'offline' : ok ? 'available' : 'taken');
    }, 450);
    return () => clearTimeout(t);
  }, [name, state?.status]);

  const handleGoogle = async () => {
    if (!googleSignInAvailable) {
      showAlert('Not available', 'Google sign-in needs the installed GainQuest app.');
      return;
    }
    setBusy(true);
    try {
      const r = await signInWithGoogle();
      if (r.ok) setState(r.state);
      else if (r.error === 'no_account') showAlert('No Google account', 'Add a Google account to this phone in Settings → Accounts, then try again.');
      else if (r.error === 'failed') showAlert('Sign-in failed', 'Could not sign in with Google. Check your internet and try again.');
      // 'cancelled': user closed the picker, nothing to say
    } finally {
      setBusy(false);
    }
  };

  const handleClaim = async () => {
    if (check !== 'available') return;
    setBusy(true);
    try {
      const r = await claimUsername(name);
      if (r === 'ok') { setName(''); await refresh(); }
      else if (r === 'taken') setCheck('taken');
      else if (r === 'not_allowed') showAlert('Username not allowed', 'Please pick a different username.');
      else showAlert('Could not save', 'Check your internet and try again.');
    } finally {
      setBusy(false);
    }
  };

  const handleSignOut = () => {
    showAlert('Sign out?', 'Your workouts and logs stay on this phone. You can sign in again any time.', [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Sign out', onPress: async () => { setBusy(true); await signOut(); setBusy(false); setState({ status: 'signed_out' }); } },
    ]);
  };

  const handleDelete = () => {
    showAlert(
      'Delete your account?',
      'This permanently deletes your username, friends and leaderboard scores from the server. Your workouts and logs on this phone are NOT deleted. This can\'t be undone.',
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Delete account',
          style: 'destructive',
          onPress: async () => {
            setBusy(true);
            const ok = await deleteAccount();
            setBusy(false);
            if (ok) { setState({ status: 'signed_out' }); showAlert('Account deleted', 'Your account and everything about it on the server is gone.'); }
            else showAlert('Could not delete', 'Check your internet and try again.');
          },
        },
      ]
    );
  };

  if (!state) {
    return <Card accent={C.accent}><View style={[styles.pad, styles.center]}><ActivityIndicator color={C.accent} /></View></Card>;
  }

  // ── Signed out ────────────────────────────────────────────────────────────
  if (state.status === 'signed_out') {
    return (
      <Card accent={C.accent}>
        <View style={styles.pad}>
          <Text style={styles.title}>Friends & Leaderboard</Text>
          <Text style={styles.sub}>
            Sign in to pick a username, add friends and compete on the weekly leaderboard. Everything else in GainQuest works without an account.
          </Text>
          <TouchableOpacity style={[styles.googleBtn, busy && { opacity: 0.6 }]} onPress={handleGoogle}
            disabled={busy} activeOpacity={0.85} accessibilityLabel="Continue with Google">
            {busy ? <ActivityIndicator color="#1F1F1F" /> : (
              <>
                <Ionicons name="logo-google" size={18} color="#1F1F1F" />
                <Text style={styles.googleTxt}>Continue with Google</Text>
              </>
            )}
          </TouchableOpacity>
        </View>
      </Card>
    );
  }

  // ── Server unreachable ────────────────────────────────────────────────────
  if (state.status === 'offline') {
    return (
      <Card accent={C.accent}>
        <View style={styles.pad}>
          <Text style={styles.title}>Can't reach the server</Text>
          <Text style={styles.sub}>You're signed in as {state.email}. Check your internet connection.</Text>
          <View style={{ marginTop: 12 }}><Btn label="Try again" icon="refresh" color={C.accent} outline onPress={refresh} /></View>
        </View>
      </Card>
    );
  }

  // ── Signed in, pick a username ────────────────────────────────────────────
  if (state.status === 'needs_username') {
    const hint: Record<Check, { text: string; color: string }> = {
      idle:      { text: '3–20 characters: letters, numbers and _', color: C.muted },
      checking:  { text: 'Checking…', color: C.muted },
      available: { text: '✓ Available', color: C.green },
      taken:     { text: '✗ Already taken, try another', color: C.red },
      invalid:   { text: 'Only a–z, 0–9 and _ · 3 to 20 characters', color: C.orange },
      offline:   { text: "Can't check right now. Are you online?", color: C.orange },
    };
    return (
      <Card accent={C.accent}>
        <View style={styles.pad}>
          <Text style={styles.title}>Choose your username</Text>
          <Text style={styles.sub}>This is how friends find you. It must be unique and can't be changed later.</Text>
          <View style={[styles.inputRow, { borderColor: check === 'available' ? C.green : check === 'taken' ? C.red : C.border }]}>
            <Text style={[styles.at, { color: C.muted }]}>@</Text>
            <TextInput
              style={[styles.input, { color: C.text }]}
              value={name}
              onChangeText={t => setName(t.replace(/\s/g, '').toLowerCase())}
              placeholder="your_name"
              placeholderTextColor={C.muted}
              autoCapitalize="none"
              autoCorrect={false}
              maxLength={20}
              returnKeyType="done"
              onSubmitEditing={handleClaim}
            />
            {check === 'checking' && <ActivityIndicator size="small" color={C.muted} />}
          </View>
          <Text style={[styles.hint, { color: hint[check].color }]}>{hint[check].text}</Text>
          <View style={{ marginTop: 12 }}>
            <Btn label={busy ? 'Saving…' : 'Save username'} icon="checkmark-circle" color={C.accent}
              disabled={check !== 'available' || busy} onPress={handleClaim} />
          </View>
          <TouchableOpacity onPress={handleSignOut} style={styles.link}>
            <Text style={[styles.linkTxt, { color: C.muted }]}>Signed in as {state.email} · Sign out</Text>
          </TouchableOpacity>
        </View>
      </Card>
    );
  }

  // ── Ready ─────────────────────────────────────────────────────────────────
  const p = state.profile;
  return (
    <>
    <Card accent={C.accent}>
      <View style={styles.pad}>
        <View style={styles.row}>
          <View style={[styles.avatar, { backgroundColor: p.avatar_color }]}>
            <Text style={styles.avatarTxt}>{p.username.charAt(0).toUpperCase()}</Text>
          </View>
          <View style={{ flex: 1 }}>
            <Text style={styles.title} numberOfLines={1}>@{p.username}</Text>
            <Text style={styles.sub} numberOfLines={1}>{state.email}</Text>
          </View>
        </View>
        <View style={{ marginTop: 14 }}>
          <Btn label="Sign out" icon="log-out-outline" color={C.accent} outline onPress={handleSignOut} />
        </View>
        <TouchableOpacity onPress={handleDelete} style={styles.link} disabled={busy}>
          <Text style={[styles.linkTxt, { color: C.red }]}>Delete account</Text>
        </TouchableOpacity>
      </View>
    </Card>

    <SectionHeader title="Friends" icon="people-outline" />
    <FriendsCard />
    </>
  );
}

function makeStyles(C: any) {
  return StyleSheet.create({
    pad:       { padding: 16 },
    center:    { alignItems: 'center', justifyContent: 'center', minHeight: 60 },
    row:       { flexDirection: 'row', alignItems: 'center', gap: 12 },
    title:     { fontSize: 16, fontWeight: '800', color: C.text },
    sub:       { fontSize: 13, color: C.muted, marginTop: 4, lineHeight: 19 },
    googleBtn: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 10, backgroundColor: '#FFFFFF',
                 borderWidth: 1, borderColor: '#DADCE0', borderRadius: 14, paddingVertical: 13, marginTop: 14, minHeight: 48 },
    googleTxt: { fontSize: 15, fontWeight: '700', color: '#1F1F1F' },
    inputRow:  { flexDirection: 'row', alignItems: 'center', borderWidth: 1.5, borderRadius: 14, paddingHorizontal: 12, marginTop: 14, backgroundColor: C.bg },
    at:        { fontSize: 16, fontWeight: '800', marginRight: 2 },
    input:     { flex: 1, fontSize: 16, fontWeight: '700', paddingVertical: 12 },
    hint:      { fontSize: 12, fontWeight: '700', marginTop: 6 },
    link:      { alignSelf: 'center', paddingVertical: 10, marginTop: 6 },
    linkTxt:   { fontSize: 13, fontWeight: '700' },
    avatar:    { width: 48, height: 48, borderRadius: 24, alignItems: 'center', justifyContent: 'center' },
    avatarTxt: { color: '#fff', fontSize: 20, fontWeight: '800' },
  });
}
