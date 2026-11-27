// utils/account.ts — the optional GainQuest account (Google sign-in + a unique username),
// used only for Friends & the Leaderboard. Everything else in the app works without it.
import { supabase } from './supabase';
import { googleSignIn, googleSignOut } from '../modules/google-signin';
import { GOOGLE_WEB_CLIENT_ID } from '../constants/supabase';
import { logError } from './logError';

export type Profile = { id: string; username: string; avatar_color: string };

export type AccountState =
  | { status: 'signed_out' }
  | { status: 'needs_username'; email: string }   // signed in with Google, no username yet
  | { status: 'ready'; email: string; profile: Profile }
  | { status: 'offline'; email: string };          // signed in, but the server can't be reached

/** Same rule as the server: 3-20 characters, a-z, 0-9 and _. */
export const USERNAME_RE = /^[a-z0-9_]{3,20}$/;
export const normalizeUsername = (s: string) => s.trim().toLowerCase();

/** Avatar colours handed out at random when the username is created. */
const AVATAR_COLORS = ['#3B82F6', '#14B8A6', '#8B5CF6', '#F97316', '#EC4899', '#22C55E', '#EAB308', '#EF4444'];

/** Who is signed in, and whether they have picked a username yet. */
export async function loadAccount(): Promise<AccountState> {
  const { data: { session } } = await supabase.auth.getSession();
  if (!session) return { status: 'signed_out' };
  const email = session.user.email ?? '';
  const { data, error } = await supabase
    .from('profiles').select('id, username, avatar_color').eq('id', session.user.id).maybeSingle();
  if (error) {
    logError('loadAccount', error);
    return { status: 'offline', email };
  }
  return data ? { status: 'ready', email, profile: data as Profile } : { status: 'needs_username', email };
}

export type SignInError = 'cancelled' | 'no_account' | 'failed';

/** "Continue with Google": account picker, then the server sign-in. */
export async function signInWithGoogle(): Promise<{ ok: true; state: AccountState } | { ok: false; error: SignInError }> {
  try {
    const g = await googleSignIn(GOOGLE_WEB_CLIENT_ID);
    const { error } = await supabase.auth.signInWithIdToken({ provider: 'google', token: g.idToken, nonce: g.nonce });
    if (error) throw error;
    return { ok: true, state: await loadAccount() };
  } catch (e: any) {
    if (e?.code === 'CANCELLED') return { ok: false, error: 'cancelled' };
    if (e?.code === 'NO_ACCOUNT') return { ok: false, error: 'no_account' };
    logError('signInWithGoogle', e);
    return { ok: false, error: 'failed' };
  }
}

/** Live check while typing. null = couldn't ask the server (offline). */
export async function isUsernameAvailable(name: string): Promise<boolean | null> {
  const n = normalizeUsername(name);
  if (!USERNAME_RE.test(n)) return false;
  const { data, error } = await supabase.rpc('username_available', { name: n });
  if (error) { logError('usernameAvailable', error); return null; }
  return data === true;
}

export type ClaimResult = 'ok' | 'taken' | 'not_allowed' | 'failed';

/** Creates the profile with this username (the server makes sure nobody else has it). */
export async function claimUsername(name: string): Promise<ClaimResult> {
  const username = normalizeUsername(name);
  if (!USERNAME_RE.test(username)) return 'not_allowed';
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return 'failed';
  const avatar_color = AVATAR_COLORS[Math.floor(Math.random() * AVATAR_COLORS.length)];
  const { error } = await supabase.from('profiles').insert({ id: user.id, username, avatar_color });
  if (!error) return 'ok';
  if (error.code === '23505') return 'taken';                       // unique username
  if (error.code === '22023' || error.code === '23514') return 'not_allowed'; // bad word / format
  logError('claimUsername', error);
  return 'failed';
}

export async function signOut(): Promise<void> {
  await supabase.auth.signOut().catch(e => logError('signOut', e));
  await googleSignOut();
}

/** Deletes the account and everything about it on the server (username, friends, scores). */
export async function deleteAccount(): Promise<boolean> {
  const { error } = await supabase.rpc('delete_my_account');
  if (error) { logError('deleteAccount', error); return false; }
  // The account no longer exists on the server, so just forget the session on this phone
  await supabase.auth.signOut({ scope: 'local' }).catch(e => logError('signOutLocal', e));
  await googleSignOut();
  return true;
}
