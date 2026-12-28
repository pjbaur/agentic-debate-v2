// Dependency-free screenshot driver (headless Chrome over CDP, Node 22 WebSocket).
// usage: node chrome.mjs <steps.mjs> <outdir>
// steps default-exports one async ({page, shot, sleep}) => {...} or an array of them; an array runs in parallel, one browser each.
import { spawn } from 'node:child_process'; import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path'; import { pathToFileURL } from 'node:url';
const CHROME = process.env.CHROME ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
export const VIEW = { desktop: [1440, 900], laptop: [1280, 800], mobile: [390, 844] };
export async function launch(outdir) {
  fs.mkdirSync(outdir, { recursive: true });
  const prof = fs.mkdtempSync(path.join(os.tmpdir(), 'cap-'));
  const chrome = spawn(CHROME, ['--headless=new', '--remote-debugging-port=0', `--user-data-dir=${prof}`, '--hide-scrollbars', '--no-first-run', 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'] });
  const ws = await new Promise((ok, no) => { let b = ''; chrome.stderr.on('data', d => { b += d; const m = /ws:\/\/\S+/.exec(b); if (m) ok(m[0]); }); setTimeout(() => no(new Error('no chrome: ' + b)), 15000); });
  const sock = new WebSocket(ws); await new Promise(r => sock.addEventListener('open', r));
  let n = 0; const wait = new Map(), logs = [];
  sock.addEventListener('message', e => { const m = JSON.parse(e.data); if (m.id) { const w = wait.get(m.id); wait.delete(m.id); m.error ? w[1](new Error(JSON.stringify(m.error))) : w[0](m.result); } else if (m.method === 'Runtime.exceptionThrown') logs.push(m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text); else if (m.method === 'Log.entryAdded' && m.params.entry.level === 'error') logs.push(m.params.entry.text); });
  const send = (method, params = {}, sessionId) => new Promise((ok, no) => { const id = ++n; wait.set(id, [ok, no]); sock.send(JSON.stringify({ id, method, params, sessionId })); });
  const { targetId } = await send('Target.createTarget', { url: 'about:blank' }); const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
  const s = (m, p) => send(m, p, sessionId); await s('Page.enable'); await s('Runtime.enable'); await s('Log.enable');
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const page = { logs, send: s,
    view: async v => { const [width, height] = VIEW[v] ?? v; await s('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: v === 'mobile' ? 2 : 1, mobile: v === 'mobile' }); },
    goto: async (url, ms = 500) => { await s('Page.navigate', { url }); await sleep(ms); },
    eval: async x => { const r = await s('Runtime.evaluate', { expression: x, awaitPromise: true, returnByValue: true }); if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text); return r.result.value; },
    until: async (x, ms = 10000) => { const t = Date.now(); while (!(await page.eval(x))) { if (Date.now() - t > ms) throw new Error('timeout: ' + x); await sleep(50); } },
    click: async sel => { const p = await page.eval(`(()=>{const e=document.querySelector(${JSON.stringify(sel)});if(!e)return null;e.scrollIntoView({block:'nearest'});const r=e.getBoundingClientRect();return [r.x+r.width/2,r.y+r.height/2]})()`); if (!p) throw new Error('no element ' + sel); for (const type of ['mousePressed', 'mouseReleased']) await s('Input.dispatchMouseEvent', { type, x: p[0], y: p[1], button: 'left', clickCount: 1 }); },
    type: text => s('Input.insertText', { text }),
    key: async (key, code = key, vk = 0) => { for (const type of ['keyDown', 'keyUp']) await s('Input.dispatchKeyEvent', { type, key, code, windowsVirtualKeyCode: vk, ...(key === 'Enter' && type === 'keyDown' ? { text: '\r' } : {}) }); } };
  const shot = async (name, full = false) => { const r = await s('Page.captureScreenshot', { format: 'png', captureBeyondViewport: full }); fs.writeFileSync(path.join(outdir, name + '.png'), Buffer.from(r.data, 'base64')); };
  return { page, shot, sleep, close: async () => { if (chrome.exitCode === null && chrome.signalCode === null) { const gone = new Promise(r => chrome.once('exit', r)); chrome.kill(); await Promise.race([gone, sleep(5000)]); } chrome.stderr.destroy(); sock.close(); try { fs.rmSync(prof, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); } catch { /* temp profile: the OS clears it */ } } };
}
if (import.meta.filename === path.resolve(process.argv[1] ?? '')) {
  const steps = (await import(pathToFileURL(path.resolve(process.argv[2])).href)).default;
  await Promise.all([steps].flat().map(async (step, i) => {
    const b = await launch(process.argv[3]);
    try { await step(b); if (b.page.logs.length) console.log('PAGE ERRORS', i, b.page.logs); console.log('ok', i); }
    catch (e) { process.exitCode = 1; console.log('FAILED', i, e.message, b.page.logs); }
    finally { await b.close(); }
  }));
}
