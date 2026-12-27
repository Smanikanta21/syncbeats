import { requireTestOwner } from '@/lib/testAccess';
import SessionLayout from '@/app/(session)/layout';
import RoomPage from '@/app/(session)/room/[id]/page';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'Playback test', robots: { index: false, follow: false } };

export default async function TestRoomPage({ params }: { params: Promise<{ id: string }> }) {
  await requireTestOwner((await params).id);
  return (
    <SessionLayout>
      <RoomPage params={params} />
    </SessionLayout>
  );
}
