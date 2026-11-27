// utils/friends.ts — find people by username, friend requests, and the friends list.
// Needs a signed-in account with a username (see utils/account.ts).
import { supabase } from './supabase';
import { logError } from './logError';
import { normalizeUsername } from './account';

export type Person = { id: string; username: string; avatar_color: string };

export type FriendsData = {
  friends: Person[];    // accepted, either side
  incoming: Person[];   // they asked me, waiting for me
  outgoing: Person[];   // I asked them, waiting for them
};

/** How a search result relates to me — decides the button next to it. */
export type Relation = 'none' | 'friend' | 'incoming' | 'outgoing';

async function myId(): Promise<string | null> {
  const { data: { session } } = await supabase.auth.getSession();
  return session?.user.id ?? null;
}

/** Everyone I'm friends with or have a pending request with. null = couldn't reach the server. */
export async function loadFriends(): Promise<FriendsData | null> {
  const me = await myId();
  if (!me) return null;
  const { data, error } = await supabase
    .from('friendships')
    .select(`requester_id, addressee_id, status,
      requester:profiles!friendships_requester_id_fkey(id, username, avatar_color),
      addressee:profiles!friendships_addressee_id_fkey(id, username, avatar_color)`)
    .order('created_at', { ascending: false });
  if (error) { logError('loadFriends', error); return null; }

  const out: FriendsData = { friends: [], incoming: [], outgoing: [] };
  for (const row of (data ?? []) as any[]) {
    const iAsked = row.requester_id === me;
    const other: Person | null = iAsked ? row.addressee : row.requester;
    if (!other) continue;
    if (row.status === 'accepted') out.friends.push(other);
    else if (iAsked) out.outgoing.push(other);
    else out.incoming.push(other);
  }
  out.friends.sort((a, b) => a.username.localeCompare(b.username));
  return out;
}

export function relationOf(id: string, f: FriendsData | null): Relation {
  if (!f) return 'none';
  if (f.friends.some(p => p.id === id)) return 'friend';
  if (f.incoming.some(p => p.id === id)) return 'incoming';
  if (f.outgoing.some(p => p.id === id)) return 'outgoing';
  return 'none';
}

/** Usernames starting with what was typed (at least 2 characters). null = offline. */
export async function searchUsers(q: string): Promise<Person[] | null> {
  const n = normalizeUsername(q).replace(/^@/, '');
  if (n.length < 2) return [];
  const { data, error } = await supabase.rpc('search_profiles', { q: n });
  if (error) { logError('searchUsers', error); return null; }
  return (data ?? []) as Person[];
}

export type SendResult = 'sent' | 'accepted' | 'exists' | 'not_found' | 'self' | 'failed';

/** Send a friend request. If they had already asked me, this makes us friends straight away. */
export async function sendFriendRequest(username: string): Promise<SendResult> {
  const { data, error } = await supabase.rpc('send_friend_request', { to_username: normalizeUsername(username) });
  if (error) { logError('sendFriendRequest', error); return 'failed'; }
  return (data as SendResult) ?? 'failed';
}

/** Accept a request someone sent me. */
export async function acceptFriendRequest(fromId: string): Promise<boolean> {
  const me = await myId();
  if (!me) return false;
  const { error } = await supabase
    .from('friendships').update({ status: 'accepted' })
    .eq('requester_id', fromId).eq('addressee_id', me);
  if (error) { logError('acceptFriendRequest', error); return false; }
  return true;
}

/** Decline a request, cancel one I sent, or unfriend — all the same: the row goes away. */
export async function removeFriendship(otherId: string): Promise<boolean> {
  const me = await myId();
  if (!me) return false;
  const { error } = await supabase
    .from('friendships').delete()
    .or(`and(requester_id.eq.${me},addressee_id.eq.${otherId}),and(requester_id.eq.${otherId},addressee_id.eq.${me})`);
  if (error) { logError('removeFriendship', error); return false; }
  return true;
}
