// `npm run check:page`: plays the recorded library in headless Chrome. No model is called.
// It starts `debate play` on a free port with a database that does not exist, and stops it again.
import { spawn } from 'node:child_process'; import { tmpdir } from 'node:os'; import path from 'node:path';
import { launch } from './chrome.mjs';
const server = spawn(process.execPath, ['--import', 'tsx', 'src/cli.ts', 'play', '--no-open', '--port', '0', '--db', path.join(tmpdir(), 'last-word-check-none.db')], { stdio: ['ignore', 'pipe', 'inherit'] });
try {
  process.env.APP_URL = await new Promise((ok, no) => { let b = ''; server.stdout.on('data', d => { b += d; const m = /http:\/\/127\.0\.0\.1:\d+\//.exec(b); if (m) ok(m[0]); }); server.once('exit', c => no(new Error(`play stopped with ${c}`))); });
  const { journeys } = await import('./journey.mjs'), { regressions } = await import('./regressions.mjs'), steps = [...journeys, ...regressions];
  const one = async () => { for (let s; (s = steps.shift());) { const b = await launch(path.join(tmpdir(), 'last-word-check')); try { await s(b); } catch (e) { process.exitCode = 1; console.log('FAIL', e.message, b.page.logs); } finally { await b.close(); } } };
  await Promise.all([one(), one()]); // two browsers at a time
} finally { server.kill('SIGTERM'); }
console.log(process.exitCode ? 'The page check failed.' : 'The page check passed.');
