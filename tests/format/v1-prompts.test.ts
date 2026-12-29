import { createHash } from 'node:crypto';
import { describe, it, expect } from 'vitest';
import { StepLlm, forkAtFloor } from './_helpers.js';
import { resumeDebate } from '@/protocol/engine.js';
import { openStore } from '@/store/sqlite.js';

/**
 * A stored `last_word_v1` debate names the version, not the text. So whatever is
 * later written for newer versions, a v1 debate that is continued or challenged
 * must send exactly what it always sent. Recorded at 2e25811; never update it.
 */
describe('the prompts of last_word_v1', () => {
  it('are byte-identical to those of 2e25811, for a debate and for a challenge', async () => {
    const store = openStore(':memory:');
    const port = new StepLlm();
    await forkAtFloor(store, port);
    await resumeDebate({ store, port, debateId: 'root' });
    await resumeDebate({ store, port, debateId: 'fork' });
    const sent = port.calls.map(({ role, system, prompt }) => JSON.stringify([role, system, prompt])).sort();
    store.close();
    expect([sent.length, createHash('sha256').update(sent.join('\n')).digest('hex')]).toEqual([24, 'b000c90db1dec89efe566099f1c02dbd0cf766655f3779a2d2d2ff11ae42c9d9']);
  });
});
