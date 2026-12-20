import assert from 'assert';
import { Room } from './Room';

function preparedRoom(): Room {
  const room = new Room('654321');
  room.initializeFromDatabase({ hostId: 'host', trackUrl: null, playbackState: 'IDLE', positionMs: 0 });
  room.addParticipant({ socketId: 'device', displayName: 'Device', joinedAt: Date.now(), isReady: false, volume: 100 });
  room.addTracks([{ trackUrl: 'youtube:pxCWiYFkvTg', title: 'Fixture', durationSec: 180 }], 'device');
  room.setParticipantReady('device', true, room.snapshot().trackUrl!);
  room.play('device');
  return room;
}

export async function testRoomRecovery(): Promise<void> {
  const empty = preparedRoom();
  const reconnect = preparedRoom();
  const savedTrack = empty.snapshot().trackUrl;
  empty.removeParticipant('device');
  reconnect.removeParticipant('device');
  reconnect.addParticipant({ socketId: 'device2', displayName: 'Device', joinedAt: Date.now(), isReady: false, volume: 100 });
  assert.equal(reconnect.snapshot().participants[0].isReady, false);
  await new Promise(resolve => setTimeout(resolve, 3100));
  assert.equal(empty.snapshot().isPlaying, false, 'an actually empty room pauses after grace');
  assert.equal(empty.snapshot().trackUrl, savedTrack, 'empty pause retains audio and queue');
  const pausedPosition = empty.snapshot().pauseOffset;
  assert.ok(pausedPosition !== undefined && pausedPosition > 0);
  empty.play('missing');
  assert.equal(empty.snapshot().isPlaying, false, 'empty room cannot start itself');
  assert.equal(empty.snapshot().pauseOffset, pausedPosition);
  assert.equal(reconnect.snapshot().isPlaying, true, 'reconnect within grace retains the timeline');
  reconnect.pause('device2');
  console.log('Room recovery: empty pause, stable position, retained queue and reconnect grace passed');
}
