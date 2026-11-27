// utils/challenges.ts — step challenges with friends (server side: supabase/challenges.sql).
// Also uploads my step counts, which is what challenges are scored on.
import { supabase } from './supabase';
import { logError } from './logError';
import { getSteps, toDateStr, todayStr } from '../db/database';

export type ChallengeKind = 'most' | 'target';

export type ChallengeMember = {
  user_id: string;
  username: string;
  avatar_color: string;
  status: 'invited' | 'joined';
  total: number;
  reached_at: string | null;
  is_me: boolean;
};

export type Challenge = {
  id: string;
  kind: ChallengeKind;
  target: number | null;
  start_day: string;   // YYYY-MM-DD
  end_day: string;     // YYYY-MM-DD, last day that counts
  creator: string;
  is_creator: boolean;
  my_status: 'invited' | 'joined';
  members: ChallengeMember[];  // joined first, best first
};

export type ChallengePhase = 'invite' | 'upcoming' | 'running' | 'finished';

export function phaseOf(c: Challenge, today = todayStr()): ChallengePhase {
  if (c.my_status === 'invited') return 'invite';
  if (c.kind === 'target' && c.members.some(m => m.reached_at)) return 'finished';
  if (today < c.start_day) return 'upcoming';
  if (today > c.end_day) return 'finished';
  return 'running';
}

/** The winner once a challenge is over (null = nobody, e.g. no one reached the target). */
export function winnerOf(c: Challenge): ChallengeMember | null {
  const joined = c.members.filter(m => m.status === 'joined');
  if (c.kind === 'target') return joined.find(m => m.reached_at) ?? null;
  const best = joined[0];
  return best && best.total > 0 ? best : null;
}

async function signedIn(): Promise<boolean> {
  const { data: { session } } = await supabase.auth.getSession();
  return !!session;
}

/** null = not signed in or offline. */
export async function loadChallenges(): Promise<Challenge[] | null> {
  if (!(await signedIn())) return null;
  const { data, error } = await supabase.rpc('get_my_challenges');
  if (error) { logError('loadChallenges', error); return null; }
  return (data ?? []) as Challenge[];
}

/** Start a challenge and invite friends. start = YYYY-MM-DD, days = how many days it lasts. */
export async function createChallenge(opts: {
  kind: ChallengeKind; target: number | null; start: string; days: number; friendIds: string[];
}): Promise<boolean> {
  await uploadMySteps(); // so my count is right from the start
  const { error } = await supabase.rpc('create_challenge', {
    p_kind: opts.kind, p_target: opts.kind === 'target' ? opts.target : null,
    p_start: opts.start, p_days: opts.days, p_friends: opts.friendIds,
  });
  if (error) { logError('createChallenge', error); return false; }
  return true;
}

export async function respondChallenge(id: string, accept: boolean): Promise<boolean> {
  if (accept) await uploadMySteps();
  const { data, error } = await supabase.rpc('respond_challenge', { cid: id, accept });
  if (error) { logError('respondChallenge', error); return false; }
  return data === true;
}

/** Leave (or, for the creator, cancel for everyone). */
export async function leaveChallenge(id: string): Promise<boolean> {
  const { error } = await supabase.rpc('leave_challenge', { cid: id });
  if (error) { logError('leaveChallenge', error); return false; }
  return true;
}

let lastUpload = 0;

/** Send the last 7 days' step counts (only steps; nothing else leaves the phone), so days the
 *  app wasn't opened still count in challenges. */
export async function uploadMySteps(force = false): Promise<void> {
  if (!force && Date.now() - lastUpload < 60_000) return; // at most once a minute
  try {
    const { data: { session } } = await supabase.auth.getSession();
    if (!session) return;
    lastUpload = Date.now();
    const rows = Array.from({ length: 7 }, (_, i) => {
      const d = new Date(); d.setDate(d.getDate() - i);
      const day = i === 0 ? todayStr() : toDateStr(d);
      return { user_id: session.user.id, day, steps: getSteps(day) };
    });
    // The server only takes recent days; if a phone's clock or an older server refuses the
    // oldest ones, fall back to fewer days rather than sending nothing
    for (const n of [7, 3, 1]) {
      const { error } = await supabase.from('daily_scores').upsert(rows.slice(0, n), { onConflict: 'user_id,day' });
      if (!error) return;
      if (n === 1) logError('uploadMySteps', error);
    }
  } catch (e) {
    logError('uploadMySteps', e);
  }
}
