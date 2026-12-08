import './RoomQueue.test';
import { testPlayback } from './RoomPlayback.test';
import { testPersistence } from './RoomPersistence.test';
import { testHybridSessions } from './HybridSession.test';
import { testAutoplay } from './RoomAutoplay.test';

async function main() {
  testPlayback();
  testHybridSessions();
  await testPersistence();
  await testAutoplay();
}
void main().catch(error => { console.error(error); process.exitCode = 1; });
