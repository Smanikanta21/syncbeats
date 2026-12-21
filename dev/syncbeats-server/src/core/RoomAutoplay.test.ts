import assert from 'assert';
import { RoomManager } from './RoomManager';
import { RoomAutoplayService, selectBlendedQueries, type AutoplayUserContext } from './RoomAutoplayService';
import { trackKey } from './RoomQueue';

export async function testAutoplay(): Promise<void> {
  // 1. Multi-user taste blending excludes any participant's disliked artists and rotates across users
  const userA: AutoplayUserContext = {
    userId: 'user-a',
    queries: [
      { query: 'Arijit Singh songs', artist: 'Arijit Singh', weight: 30 },
      { query: 'Tycho songs', artist: 'Tycho', weight: 20 },
    ],
    dislikedArtists: new Set(),
  };
  const userB: AutoplayUserContext = {
    userId: 'user-b',
    queries: [
      { query: 'Arijit Singh songs', artist: 'Arijit Singh', weight: 25 },
      { query: 'Daft Punk songs', artist: 'Daft Punk', weight: 25 },
    ],
    dislikedArtists: new Set(['arijit singh']),
  };
  const blended = selectBlendedQueries([userA, userB], null, 4, () => 0.1);
  assert.ok(!blended.some(q => q.includes('Arijit Singh')), 'disliked artist from any user in room is excluded');
  assert.ok(blended.some(q => q.includes('Tycho')) && blended.some(q => q.includes('Daft Punk')),
    'both participants tastes are represented in blended queries');

  // 2. Live room end-of-queue autoplay adds tracks and starts playback when waiting
  const manager = RoomManager.getInstance();
  const roomId = 'autoplay-test-room';
  manager.remove(roomId);
  const room = manager.getOrCreate(roomId);
  room.initializeFromDatabase({ hostId: 'user-a', trackUrl: null, playbackState: 'IDLE', positionMs: 0 });
  room.addParticipant({ socketId: 'sock-a', displayName: 'A', userId: 'user-a', joinedAt: Date.now(), isReady: false, volume: 100 });
  room.addParticipant({ socketId: 'sock-b', displayName: 'B', userId: 'user-b', joinedAt: Date.now(), isReady: false, volume: 100 });

  const initial = room.addTracks([{ trackUrl: 'youtube:aaaaaaaaaaa', title: 'Initial Song', artist: 'Tycho', durationSec: 120 }], 'user-a').added[0];
  room.setParticipantReady('sock-a', true, initial.trackUrl);
  // Muting one device (play on this device OFF) releases readiness gate and sets isMuted
  room.setParticipantBlocked('sock-b', true, true);
  room.play('sock-a');
  const snapWhilePlaying = room.snapshot();
  assert.strictEqual(snapWhilePlaying.isPlaying, true, 'muting device B lets room start playback without blocking');
  assert.strictEqual(snapWhilePlaying.participants.find(p => p.socketId === 'sock-b')?.isMuted, true);

  const service = new RoomAutoplayService(manager, {
    loadUserContext: async (userId) => userId === 'user-a' ? userA : userB,
    searchTracks: async (query) => {
      if (query.includes('Tycho')) {
        return [
          { url: 'https://www.youtube.com/watch?v=aaaaaaaaaaa', title: 'Initial Song (Duplicate)', artist: 'Tycho', durationSec: 120 },
          { url: 'https://www.youtube.com/watch?v=bbbbbbbbbbb', title: 'Awake', artist: 'Tycho', durationSec: 210 },
        ];
      }
      return [
        { url: 'https://www.youtube.com/watch?v=ccccccccccc', title: 'Instant Crush', artist: 'Daft Punk', durationSec: 240 },
      ];
    },
    random: () => 0.4,
  });

  // Simulate track ending before prefetch finished
  const endedInstance = snapWhilePlaying.playbackInstanceId!;
  room.handleTrackEnded(initial.trackUrl, endedInstance);
  assert.strictEqual(room.snapshot().isPlaying, false);

  const added = await service.handleNeedAutoplay(roomId, initial);
  assert.strictEqual(added.length, 2, 'autoplay adds recommended tracks excluding already-queued duplicates');
  assert.ok(!added.some(t => t.key === trackKey('youtube:aaaaaaaaaaa')));
  assert.strictEqual(room.getCurrentItem()?.id, added[0].id, 'autoplay advances to the first recommended track');
  assert.strictEqual(room.snapshot().pendingPlay || room.snapshot().isPlaying, true, 'autoplay schedules playback after end-of-queue');

  // 3. Autoplay OFF prevents adding tracks
  room.setAutoplay(false);
  room.setCurrentItem(added[added.length - 1].id, false);
  const noneWhenOff = await service.handleNeedAutoplay(roomId, added[added.length - 1]);
  assert.strictEqual(noneWhenOff.length, 0, 'autoplay does nothing when disabled');

  // 4. Repeat ALL prevents adding tracks
  room.setAutoplay(true);
  room.setRepeatMode('all');
  const noneWhenRepeat = await service.handleNeedAutoplay(roomId, added[added.length - 1]);
  assert.strictEqual(noneWhenRepeat.length, 0, 'autoplay does nothing when repeat mode is not off');

  // 5. Manual pause cancels waitingForAutoplay so a late lookup won't resume playback
  room.setRepeatMode('off');
  room.setParticipantReady('sock-a', true, room.getTrackUrl()!);
  room.play('sock-a');
  const instance2 = room.snapshot().playbackInstanceId!;
  room.handleTrackEnded(room.getTrackUrl()!, instance2);
  room.pause('sock-a');
  assert.strictEqual(room.consumePendingAutoplay(), false, 'manual pause cancels pending autoplay start');

  manager.remove(roomId);
  console.log('RoomAutoplay: multi-user blending, deduplication, mute readiness, and cancellation checks passed');
}
