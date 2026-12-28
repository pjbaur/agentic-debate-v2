import { spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { fileURLToPath } from 'node:url';
import type { LlmPort } from '../llm/port.js';
import { servePlay, type PlayServer } from '../server/play-server.js';
import { openStore } from '../store/sqlite.js';
import { loadRecordings } from './recordings.js';

export interface PlayOptions {
  port: number;
  db: string;
  live: boolean;
  model?: string;
}

/** What `play` needs only when it is live. Neither is touched otherwise. */
export interface LiveDeps {
  createPort: () => LlmPort;
  /** Why this model cannot be called, or null. */
  modelProblem: (model?: string) => Promise<string | null>;
}

export const loadPlayPage = (): string => readFileSync(fileURLToPath(new URL('../server/play.html', import.meta.url)), 'utf-8');

const canListen = (port: number): Promise<boolean> =>
  new Promise((resolve) => {
    const probe = createServer().once('error', () => resolve(false));
    probe.listen(port, '127.0.0.1', () => probe.close(() => resolve(true)));
  });

/** Start `debate play`. Throws a plain sentence when it cannot. Without `live` no
 *  database is created, no port object exists and no lock is taken. */
export async function startPlay({ port, db, live, model }: PlayOptions, deps: LiveDeps, recordingsDir?: string): Promise<PlayServer> {
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error('--port must be a number from 0 to 65535.');
  const problem = live ? await deps.modelProblem(model) : null;
  if (problem) throw new Error(problem);
  const recordings = loadRecordings(recordingsDir);
  const store = live || existsSync(db) ? openStore(db, { exclusive: live }) : null;
  try {
    return await servePlay({ port, html: loadPlayPage(), recordings, store, ...(live ? { live: { port: deps.createPort(), model } } : {}) });
  } catch (error) {
    store?.close();
    if ((error as NodeJS.ErrnoException).code !== 'EADDRINUSE') throw error;
    let free = port + 1;
    while (free < 65535 && !(await canListen(free))) free++;
    throw new Error(`Port ${port} is already in use. Try --port ${free}.`);
  }
}

/** Show the page in the default browser. Whoever has none can use the printed address. */
export function openBrowser(url: string): void {
  const [command, ...args] =
    process.platform === 'darwin' ? ['open', url]
    : process.platform === 'win32' ? ['cmd', '/c', 'start', '', url]
    : ['xdg-open', url];
  spawn(command!, args, { stdio: 'ignore', detached: true }).on('error', () => {}).unref();
}
