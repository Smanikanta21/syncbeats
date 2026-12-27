import Link from 'next/link';
import { ArrowUpRight, AudioLines, LockKeyhole } from 'lucide-react';
import { requireTestOwner } from '@/lib/testAccess';
import ConnectionTest from './ConnectionTest';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'Playback test', robots: { index: false, follow: false } };

export default async function TestPage() {
  const rooms = await requireTestOwner();
  return (
    <main className="relative mx-auto flex min-h-dvh w-full max-w-xl flex-col justify-center gap-8 px-6 py-16 text-foreground">
      <header>
        <div className="flex items-center gap-2 text-xs font-medium text-foreground/65">
          <LockKeyhole size={14} aria-hidden /> Private preview
        </div>
        <h1 className="mt-3 text-4xl font-semibold tracking-tight">Playback test</h1>
        <p className="mt-3 text-sm leading-6 text-foreground/70">Check your connection, then try the player in a room you host.</p>
      </header>
      <ConnectionTest />
      <section aria-labelledby="rooms">
        <h2 id="rooms" className="text-lg font-semibold">Your rooms</h2>
        <p className="mb-4 mt-1 text-sm leading-5 text-foreground/70">
          Only you can open this preview. Playback controls affect everyone in the selected room.
        </p>
        {rooms.map(id => (
          <a key={id} href={'/test/room/' + id} className="group flex items-center gap-3 border-t border-foreground/15 py-4 hover:text-foreground/70">
            <AudioLines size={20} aria-hidden />
            <span className="flex-1 font-medium tabular-nums">Room {id}</span>
            <span className="text-sm">Open player</span><ArrowUpRight size={16} aria-hidden />
          </a>
        ))}
        {!rooms.length && <Link prefetch={false} href="/room/default" className="text-sm font-medium underline underline-offset-4">Set up your first room</Link>}
      </section>
    </main>
  );
}
