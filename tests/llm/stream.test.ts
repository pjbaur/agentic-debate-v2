import { describe, it, expect } from 'vitest';
import type { CompletionChunk, CompletionRequest } from '@/llm/port.js';
import { collectStream, completeAsStream } from '@/llm/port.js';
import { CannedLlm, CannedExhaustedError } from '@/llm/canned.js';
import { PiLlm } from '@/llm/pi.js';

// The streaming path (Phase 10a) is an additive view: it yields `delta` chunks
// then one terminal `done` whose `result` is equivalent to the batch `complete`.
// These tests pin (a) CannedLlm's deterministic chunked deltas, (b) the
// stream-vs-batch equivalence, (c) PiLlm's pi-ai→CompletionChunk translation
// with an injected fake stream (no network), and (d) the completeAsStream
// fallback. The batch path itself is unchanged — covered by the existing
// canned.test / pi.test suites which stay green untouched.

function req(role: CompletionRequest['role'], prompt = 'go'): CompletionRequest {
  return { role, model: 'canned/test', system: 'sys', prompt };
}

/** Drain a streaming iterable into the ordered list of chunks it emitted. */
async function drain(s: AsyncIterable<CompletionChunk>): Promise<CompletionChunk[]> {
  const out: CompletionChunk[] = [];
  for await (const c of s) out.push(c);
  return out;
}

describe('CannedLlm.stream', () => {
  it('emits scripted chunks as ordered deltas, then a done with the joined text', async () => {
    const llm = new CannedLlm({
      debater_a: [{ text: 'hello world', chunks: ['hello', ' ', 'world'], usage: { input_tokens: 2, output_tokens: 3 } }],
    });
    const chunks = await drain(llm.stream(req('debater_a')));
    expect(chunks.map((c) => c.type)).toEqual(['delta', 'delta', 'delta', 'done']);
    expect(chunks[0]).toEqual({ type: 'delta', text: 'hello' });
    expect(chunks[1]).toEqual({ type: 'delta', text: ' ' });
    expect(chunks[2]).toEqual({ type: 'delta', text: 'world' });
    expect(chunks[3]).toEqual({
      type: 'done',
      result: { text: 'hello world', usage: { input_tokens: 2, output_tokens: 3 } },
    });
  });

  it('emits the whole text as a single delta when no chunks are scripted', async () => {
    const llm = new CannedLlm({ judge: [{ text: 'one shot' }] });
    const chunks = await drain(llm.stream(req('judge')));
    expect(chunks).toEqual([
      { type: 'delta', text: 'one shot' },
      { type: 'done', result: { text: 'one shot', usage: { input_tokens: 0, output_tokens: 0 } } },
    ]);
  });

  it('done.result is equivalent to complete() for the same scripted response', async () => {
    // Two identically-scripted ports: one consumed via the batch path, one via
    // stream. The terminal done.result must deep-equal the batch result (the
    // load-bearing equivalence that lets 10b record the same event-sourced result).
    const script = { debater_b: [{ text: 'same', chunks: ['sa', 'me'], usage: { input_tokens: 5, output_tokens: 6, cost: 0.07 } }] };
    const batch = new CannedLlm(script);
    const stream = new CannedLlm(script);
    const batchResult = await batch.complete(req('debater_b'));
    const chunks = await drain(stream.stream(req('debater_b')));
    const done = chunks[chunks.length - 1];
    expect(done?.type).toBe('done');
    if (done?.type === 'done') {
      expect(done.result).toEqual(batchResult);
      expect(done.result.usage.cost).toBe(0.07);
    }
  });

  it('advances the same cursor as complete (mixed stream/complete calls proceed in order)', async () => {
    const llm = new CannedLlm({ debater_a: [{ text: 'first', chunks: ['first'] }, { text: 'second' }] });
    // stream then complete: each consumes the next scripted response in order.
    const first = await drain(llm.stream(req('debater_a')));
    const second = await llm.complete(req('debater_a'));
    expect(first.find((c) => c.type === 'delta')).toEqual({ type: 'delta', text: 'first' });
    expect(second.text).toBe('second');
    // A third call is exhausted (cursor advanced twice).
    await expect(llm.complete(req('debater_a'))).rejects.toBeInstanceOf(CannedExhaustedError);
  });

  it('throws CannedExhaustedError when the script is spent, like complete', async () => {
    const llm = new CannedLlm({ judge: [{ text: 'only' }] });
    await drain(llm.stream(req('judge')));
    await expect(drain(llm.stream(req('judge')))).rejects.toBeInstanceOf(CannedExhaustedError);
  });

  it('throws CannedExhaustedError for an unscripted role', async () => {
    const llm = new CannedLlm({ judge: [{ text: 'x' }] });
    await expect(drain(llm.stream(req('debater_a')))).rejects.toBeInstanceOf(CannedExhaustedError);
  });

  it('records the request in calls, like complete', async () => {
    const llm = new CannedLlm({ debater_a: [{ text: 'x', chunks: ['x'] }] });
    await drain(llm.stream(req('debater_a', 'the prompt')));
    expect(llm.calls).toHaveLength(1);
    expect(llm.calls[0]?.role).toBe('debater_a');
    expect(llm.calls[0]?.prompt).toBe('the prompt');
  });

  it('honors the scripted delay before emitting the first chunk', async () => {
    const llm = new CannedLlm({ debater_a: [{ text: 'slow', chunks: ['slow'], delayMs: 30 }] });
    const started = performance.now();
    await drain(llm.stream(req('debater_a')));
    expect(performance.now() - started).toBeGreaterThanOrEqual(25);
  });
});

describe('PiLlm.stream (injected stream fn — no network)', () => {
  // Shape mirrors the real pi-ai AssistantMessage/Usage/AssistantMessageEvent as
  // confirmed from the installed @earendil-works/pi-ai types.
  const finalMessage = {
    role: 'assistant',
    content: [
      { type: 'thinking', thinking: 'hmm' },
      { type: 'text', text: 'the answer' },
      { type: 'text', text: 'continued' },
    ],
    usage: { input: 100, output: 40, cacheRead: 0, cacheWrite: 0, totalTokens: 140, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
    stopReason: 'stop',
  };

  function llmWith(streamFn: () => AsyncIterable<unknown>): PiLlm {
    return new PiLlm({
      streamFn: streamFn as never,
      completeFn: (async () => finalMessage) as never,
      modelResolver: (() => ({})) as never,
    });
  }

  it('translates text_delta events into delta chunks and done into a mapped result', async () => {
    async function* fakeStream() {
      yield { type: 'start', partial: finalMessage };
      yield { type: 'text_delta', contentIndex: 0, delta: 'the ', partial: finalMessage };
      yield { type: 'thinking_delta', contentIndex: 0, delta: 'hmm', partial: finalMessage };
      yield { type: 'text_delta', contentIndex: 0, delta: 'answer', partial: finalMessage };
      yield { type: 'text_end', contentIndex: 0, content: 'the answer', partial: finalMessage };
      yield { type: 'done', reason: 'stop', message: finalMessage };
    }
    const llm = llmWith(fakeStream);
    const chunks = await drain(llm.stream({ role: 'debater_a', model: 'zai/glm-5.1', system: 's', prompt: 'p' }));
    // Only text_delta produces delta chunks (thinking_delta is ignored — the
    // batch path discards non-text content too).
    const deltas = chunks.filter((c) => c.type === 'delta').map((c) => (c as { text: string }).text);
    expect(deltas).toEqual(['the ', 'answer']);
    const done = chunks[chunks.length - 1];
    expect(done).toEqual({
      type: 'done',
      // done.text is the full message's joined text blocks — NOT the delta
      // concatenation (deltas are partial; done is authoritative).
      result: { text: 'the answer\ncontinued', usage: { input_tokens: 100, output_tokens: 40, cost: 0 } },
    });
  });

  it('done.result is equivalent to complete() for the same message (shared mapResult)', async () => {
    async function* fakeStream() {
      yield { type: 'done', reason: 'stop', message: finalMessage };
    }
    const llm = llmWith(fakeStream);
    const batchResult = await llm.complete({ role: 'judge', model: 'm', system: 's', prompt: 'p' });
    const chunks = await drain(llm.stream({ role: 'judge', model: 'm', system: 's', prompt: 'p' }));
    const done = chunks[chunks.length - 1];
    expect(done?.type).toBe('done');
    if (done?.type === 'done') expect(done.result).toEqual(batchResult);
  });

  it('throws on a stream error event (mirrors complete throwing)', async () => {
    async function* fakeStream() {
      yield { type: 'text_delta', contentIndex: 0, delta: 'partial', partial: finalMessage };
      yield { type: 'error', reason: 'error', error: { ...finalMessage, errorMessage: 'provider boom', stopReason: 'error' } };
    }
    const llm = llmWith(fakeStream);
    await expect(
      drain(llm.stream({ role: 'debater_b', model: 'm', system: 's', prompt: 'p' })),
    ).rejects.toThrow(/pi-ai stream error: provider boom/);
  });

  it('throws on an unknown model, like complete', async () => {
    async function* fakeStream() {
      yield { type: 'done', reason: 'stop', message: finalMessage };
    }
    const llm = new PiLlm({
      streamFn: fakeStream as never,
      completeFn: (async () => finalMessage) as never,
      modelResolver: (() => undefined) as never,
    });
    await expect(
      drain(llm.stream({ role: 'debater_a', model: 'zai/nope', system: 's', prompt: 'p' })),
    ).rejects.toThrow(/unknown model/i);
  });
});

describe('completeAsStream (batch→stream fallback)', () => {
  it('yields exactly one done chunk with the batch result and no deltas', async () => {
    const llm = new CannedLlm({ judge: [{ text: 'batch', usage: { input_tokens: 1, output_tokens: 2 } }] });
    const chunks = await drain(completeAsStream(llm, req('judge')));
    expect(chunks).toEqual([
      { type: 'done', result: { text: 'batch', usage: { input_tokens: 1, output_tokens: 2 } } },
    ]);
  });

  it('propagates a batch throw (the fallback inherits throw/delegate behavior)', async () => {
    const llm = new CannedLlm({ judge: [{ text: 'only' }] });
    await llm.complete(req('judge'));
    await expect(drain(completeAsStream(llm, req('judge')))).rejects.toBeInstanceOf(CannedExhaustedError);
  });
});

describe('collectStream (stream→result dual of completeAsStream)', () => {
  it('returns the terminal done.result and observes deltas in arrival order', async () => {
    const llm = new CannedLlm({
      debater_a: [{ text: 'hello world', chunks: ['hello', ' ', 'world'], usage: { input_tokens: 2, output_tokens: 3, cost: 0.04 } }],
    });
    const seen: string[] = [];
    const result = await collectStream(llm.stream(req('debater_a')), (d) => seen.push(d));
    // done.result is authoritative: the provider's joined text + usage.
    expect(result).toEqual({ text: 'hello world', usage: { input_tokens: 2, output_tokens: 3, cost: 0.04 } });
    expect(seen).toEqual(['hello', ' ', 'world']);
  });

  it('is equivalent to complete for the same scripted response (10a done-equivalence)', async () => {
    const stream = new CannedLlm({ judge: [{ text: 'batch-equiv', chunks: ['batch', '-equiv'], usage: { input_tokens: 5, output_tokens: 6 } }] });
    const batch = new CannedLlm({ judge: [{ text: 'batch-equiv', chunks: ['batch', '-equiv'], usage: { input_tokens: 5, output_tokens: 6 } }] });
    expect(await collectStream(stream.stream(req('judge')))).toEqual(await batch.complete(req('judge')));
  });

  it('ignores empty deltas (onDelta not called for empty fragments)', async () => {
    const llm = new CannedLlm({ debater_a: [{ text: 'ab', chunks: ['a', '', 'b'] }] });
    const seen: string[] = [];
    await collectStream(llm.stream(req('debater_a')), (d) => seen.push(d));
    expect(seen).toEqual(['a', 'b']);
  });

  it('works without an onDelta observer (returns the result only)', async () => {
    const llm = new CannedLlm({ debater_a: [{ text: 'solo', chunks: ['so', 'lo'] }] });
    expect(await collectStream(llm.stream(req('debater_a')))).toEqual({ text: 'solo', usage: { input_tokens: 0, output_tokens: 0 } });
  });

  it('throws when the stream ends without a done chunk (malformed transport)', async () => {
    async function* noDone(): AsyncIterable<CompletionChunk> {
      yield { type: 'delta', text: 'orphan' };
    }
    await expect(collectStream(noDone())).rejects.toThrow(/without a done chunk/);
  });

  it('propagates a provider throw (a port error surfaces as a throw at the seam)', async () => {
    const llm = new CannedLlm({ debater_a: [{ text: 'only' }] });
    await llm.complete(req('debater_a')); // exhaust the one scripted response (shared cursor)
    await expect(collectStream(llm.stream(req('debater_a')))).rejects.toBeInstanceOf(CannedExhaustedError);
  });
});
