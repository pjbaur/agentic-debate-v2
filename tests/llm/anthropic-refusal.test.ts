import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PiLlm } from '@/llm/pi.js';

/** What Anthropic sends, as far as pi-ai reads it: a whole reply in the real provider code, without a network. */
const reply = (delta: object, text = ''): Response => {
  const usage = { input_tokens: 1, output_tokens: 1 };
  const events = [
    { type: 'message_start', message: { id: 'msg', type: 'message', role: 'assistant', model: 'm', content: [], stop_reason: null, usage } },
    ...(text ? [
      { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
      { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } },
      { type: 'content_block_stop', index: 0 },
    ] : []),
    { type: 'message_delta', delta, usage },
    { type: 'message_stop' },
  ];
  const body = events.map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join('');
  return new Response(body, { headers: { 'content-type': 'text/event-stream', 'request-id': 'req_1' } });
};
const refusal = (stop_details: object | null) => reply({ stop_reason: 'refusal', stop_details });
const REQUEST = { role: 'judge' as const, model: 'anthropic/claude-opus-5-5', system: 's', prompt: 'p', reasoning: 'low' as const };

describe('a call to Anthropic', () => {
  let answer: () => Response;
  let sent: { thinking?: object }[];
  beforeEach(() => {
    sent = [];
    vi.stubEnv('ANTHROPIC_API_KEY', 'not a real key');
    vi.stubGlobal('fetch', async (_url: unknown, init: { body: string }) => { sent.push(JSON.parse(init.body)); return answer(); });
  });
  afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });
  const llm = new PiLlm();

  it('asks for no summary of the thinking', async () => {
    answer = () => reply({ stop_reason: 'end_turn' }, 'ok');
    expect((await llm.complete(REQUEST)).text).toBe('ok');
    expect(sent).toHaveLength(1);
    expect(sent[0]!.thinking).toMatchObject({ type: 'adaptive', display: 'omitted' });
  });

  it('that is refused says the category and the request, on both paths', async () => {
    answer = () => refusal({ type: 'refusal', category: 'reasoning_extraction', explanation: 'Blocked.' });
    const said = 'Blocked. (refusal category: reasoning_extraction, request: req_1)';
    await expect(llm.complete(REQUEST)).rejects.toThrow(said);
    await expect((async () => { for await (const _ of llm.stream(REQUEST)); })()).rejects.toThrow(said);
  });

  it('that is refused without a category says so', async () => {
    answer = () => refusal(null);
    await expect(llm.complete(REQUEST)).rejects.toThrow('(refusal category: none given, request: req_1)');
  });

  it('that fails otherwise names the request alone', async () => {
    answer = () => new Response('{"type":"error","error":{"type":"invalid_request_error","message":"no credit"}}', { status: 400, headers: { 'content-type': 'application/json', 'request-id': 'req_2' } });
    await expect(llm.complete(REQUEST)).rejects.toThrow(/no credit.* \(request: req_2\)$/);
  });
});
