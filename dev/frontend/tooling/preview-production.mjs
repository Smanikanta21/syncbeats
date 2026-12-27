// An explicit, loopback-only preview. Never change where a public preview points.
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const api = 'https://api.syncbeats.in';
console.warn('LIVE BACKEND — account changes and room controls affect production.');
console.warn('Open http://127.0.0.1:3100 in a private window and use a dedicated test room.');
const child = spawn(process.execPath, [
  require.resolve('next/dist/bin/next'), 'dev', '--webpack', '--hostname', '127.0.0.1', '--port', '3100',
], {
  stdio: 'inherit',
  env: { ...process.env, INTERNAL_BACKEND_URL: api, NEXT_PUBLIC_PREVIEW_PRODUCTION: '1',
    NEXT_PUBLIC_SERVER_URL: api, NEXT_PUBLIC_CATALOG_PLAYBACK: 'stream' },
});
for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => child.kill(signal));
child.once('exit', code => { process.exitCode = code ?? 1; });
