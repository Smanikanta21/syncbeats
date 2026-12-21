import { testCatalog } from "../services/catalogSearch.test";
import './RoomQueue.test';
import { testPlayback } from './RoomPlayback.test';
import { testPersistence } from './RoomPersistence.test';
import { testHybridSessions } from './HybridSession.test';
import { testAutoplay } from './RoomAutoplay.test';

import { testRoomRecovery } from './RoomRecovery.test';
import { testAudioRecovery } from '../utils/audioRecovery.test';

async function main() {
  testPlayback();
  testHybridSessions();
  await testAutoplay();
  await testCatalog();
  await testPersistence();
  await testRoomRecovery();
  await testAudioRecovery();
}
void main().catch(error => { console.error(error); process.exitCode = 1; });
