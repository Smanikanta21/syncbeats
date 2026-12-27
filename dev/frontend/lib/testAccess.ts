import 'server-only';

import { cookies } from 'next/headers';
import { notFound, redirect } from 'next/navigation';

type OwnerRoom = { id: string; host_id: string; ended_at: string | null };
type Access = { status: 'allowed'; rooms: string[] } | { status: 'login' | 'denied' | 'unavailable' };

/** Check the session against the same trusted backend as the app's /api rewrite.
 * Never use the request Host, an email supplied by the browser or decoded JWT claims.
 */
async function testAccess(token: string | undefined, roomId?: string): Promise<Access> {
  const owner = process.env.SYNCBEATS_TEST_USER_ID?.trim();
  if (!owner || (roomId !== undefined && !/^\d{6}$/.test(roomId))) return { status: 'denied' };
  if (!token) return { status: 'login' };

  const base = process.env.INTERNAL_BACKEND_URL || (process.env.NODE_ENV === 'development'
    ? 'http://127.0.0.1:4000' : process.env.NEXT_PUBLIC_SERVER_URL || 'https://api.syncbeats.in');
  const read = (path: string) => fetch(base.replace(/\/+$/, '') + path, {
    headers: { Authorization: 'Bearer ' + token },
    cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(8000),
  });
  try {
    const response = await read('/auth/me');
    if (response.status === 401) return { status: 'login' };
    if (!response.ok) return { status: 'unavailable' };
    const { user } = await response.json();
    if (user?.id !== owner || !user.email_verified_at) return { status: 'denied' };

    const mine = await read('/rooms/mine');
    if (!mine.ok) return { status: 'unavailable' };
    const { rooms } = await mine.json() as { rooms: OwnerRoom[] };
    const ids = rooms.filter(room => room.host_id === owner && room.ended_at === null &&
      typeof room.id === 'string' && /^\d{6}$/.test(room.id)).map(room => room.id);
    if (roomId && !ids.includes(roomId)) return { status: 'denied' };
    return { status: 'allowed', rooms: ids };
  } catch {
    return { status: 'unavailable' };
  }
}

export async function requireTestOwner(roomId?: string) {
  const token = (await cookies()).get('sb_token')?.value;
  const access = await testAccess(token, roomId);
  if (access.status === 'login') {
    const path = roomId ? '/test/room/' + roomId : '/test';
    redirect('/login?returnTo=' + encodeURIComponent(path));
  }
  if (access.status !== 'allowed') notFound();
  return access.rooms;
}
