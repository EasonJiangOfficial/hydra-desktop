import './ownhome.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createGeminiLive } from '../gemini-live.mjs';
import { createLiveBook } from '../live-book.mjs';
import { createLimits } from '../limits.mjs';
import { createVoiceBrain, brainSystem, fellBackLine } from '../voice-brain.mjs';

/** Google refuses in one of its ways. The call goes on with this Mac's own model, and it is said once. */
function call(refuses, { limits = createLimits(), book } = {}) {
  let opened = 0;
  const state = { refuses };
  class Socket {
    constructor() { opened++; const why = state.refuses; setTimeout(() => { if (why === 'offline') { this.onerror?.({}); this.onclose?.({ code: 1006, reason: '' }); } else this.onopen?.({}); }, 1); }
    send(raw) {
      const { event_type } = JSON.parse(raw), tell = (event) => setTimeout(() => this.onmessage?.({ data: JSON.stringify(event) }), 1);
      if (event_type === 'interaction.create') {
        if (state.refuses?.message) tell({ event_type: 'error', error: state.refuses });
        else if (state.refuses?.reason) setTimeout(() => this.onclose?.(state.refuses), 1);
        else tell({ event_type: 'interaction.created', interaction_id: 'i1' });
      } else if (event_type === 'input') { tell({ event_type: 'output.audio.append', data: 'AAAA' }); tell({ event_type: 'output.transcript.delta', transcript_id: 't1', text: 'Lima.' }); tell({ event_type: 'output.audio.stop' }); tell({ event_type: 'interaction.status_update', status: 'idle' }); }
    }
    close() {}
  }
  const live = createGeminiLive({ key: async () => 'k', WebSocketImpl: Socket, book, quietMs: 5, openMs: 3000 }), ran = [];
  const brain = createVoiceBrain({
    routes: async () => [{ provider: 'gemini-live', model: 'gemini-live-1', live, onFailure: ({ code }) => { if (['gemini_down', 'slow'].includes(code)) limits.mark('gemini-live', Date.now() + 60_000, 'down'); } }, { provider: 'local', model: 'qwen' }],
    tools: [], context: async () => 'In front: Notes', system: brainSystem('Sam'), limits, warm() {}, settleMs: 2,
    run: async function* (route, request) { ran.push(route.provider); if (route.live) { yield* route.live.turn(request); return; } yield { type: 'text_delta', text: 'From here.' }; yield { type: 'agent_done' }; },
  });
  return { brain, ran, state, live, limits, opened: () => opened };
}

for (const [what, refuses, line] of [
  ['a wrong key', { code: 401, message: 'API key not valid. Please pass a valid API key.' }, "Google didn't accept the key. You can paste it again in Settings, under Speaking. The model on this Mac answers for now, and it is slower."],
  ['a project that needs billing', { code: 'FAILED_PRECONDITION', message: 'Please enable billing on this project' }, "Google wants billing on for that key, so I don't use it. The model on this Mac answers for now, and it is slower."],
  ['the free limit reached', { code: 'RESOURCE_EXHAUSTED', message: 'You exceeded your current quota' }, "Google's free limit is used up for now. The model on this Mac answers for now, and it is slower."],
  ['the free limit of the day (Google\'s own words, Dec 22)', { code: 'rate_limit_exceeded', message: 'Rate limit exceeded for model gemini-live-1 (limit: 20 requests per day on Free Tier). Please retry in 22h55m9s or upgrade your tier at https://aistudio.google.com/rate-limit.' }, /^Google's free limit is used up until (?:tomorrow )?\d+:\d\d [ap]m\. The model on this Mac answers for now, and it is slower\.$/],
  ['the free limit reached, said as the line closes', { code: 1011, reason: 'You exceeded your current quota, please check your plan and billing details.' }, null],
  ['no network', 'offline', "I can't reach Google. The model on this Mac answers for now, and it is slower."],
]) {
  test(`${what}: the sentence is answered on this Mac, it is said once, and Google is left alone after that`, async () => {
    const { brain, ran, opened } = call(refuses), first = await brain.finish('what is the capital of Peru');
    assert.deepEqual([first.reply, first.failed], ['From here.', false]);
    if (line instanceof RegExp) assert.match(fellBackLine(first.fellBack), line); else if (line) assert.equal(fellBackLine(first.fellBack), line); else assert.match(fellBackLine(first.fellBack), /^Google/);
    const second = await brain.finish('and of Chile');
    assert.deepEqual([second.reply, second.fellBack], ['From here.', null]);
    assert.ok(ran.every((provider) => ['gemini-live', 'local'].includes(provider)));
    assert.equal(opened(), 1, 'no second try');
  });
}

test('when the free limit comes back so does Google, and the next time it runs out is said again', async () => {
  let at = 0;
  const limits = createLimits({ now: () => at }), { brain, state } = call({ code: 'RESOURCE_EXHAUSTED', message: 'quota' }, { limits, book: createLiveBook({ now: () => at }) });
  assert.equal((await brain.finish('one')).fellBack.kind, 'limit');
  at = Date.now() + 48 * 3_600_000;
  state.refuses = null;
  assert.deepEqual([(await brain.finish('two')).reply], ['Lima.']);
});
