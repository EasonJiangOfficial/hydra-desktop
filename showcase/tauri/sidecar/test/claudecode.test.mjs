// The Claude Code route ("Sign in with Claude"), driven by a stubbed SDK query. Run: npm test
import assert from 'node:assert/strict';
import { z } from 'zod';
import { CLAUDE_CODE_UPDATING, ClaudeCodeAgent, claudeCodeInstaller, closeSpare, fingerprint, resumeId } from '../claudecode.mjs';
import { agentEvents } from '../agentstream.mjs';
import { CLAUDE_CODE_MANIFEST } from '@kenkaiiii/gg-core';
import { readFileSync } from 'node:fs';

const SESSION = 'sess-1', TOOL_ID = 'toolu_1', MSG1 = 'msg_1', MSG2 = 'msg_2';
const ev = (event) => ({ type: 'stream_event', event, parent_tool_use_id: null, session_id: SESSION });

// A fake query(): connects to our MCP server like Claude Code does, calls one tool, then answers.
function fakeQuery(script) {
  const calls = { options: null, inputs: [], interrupts: 0, closes: 0 };
  const query = ({ prompt, options }) => {
    calls.options = options;
    const inputs = prompt[Symbol.asyncIterator]();
    let rpc;
    const connect = async () => {
      const waiting = new Map();
      const transport = { onmessage: undefined, async send(msg) { waiting.get(msg.id)?.(msg); } };
      await options.mcpServers.gg.instance.connect(transport);
      let n = 0;
      return (method, params) => new Promise((resolve) => { const id = ++n; waiting.set(id, resolve); transport.onmessage({ jsonrpc: '2.0', id, method, params }); });
    };
    const ctx = {
      async nextInput() { const x = await inputs.next(); if (!x.done) calls.inputs.push(x.value); return x.value; },
      async rpc(method, params) { rpc ??= await connect(); return rpc(method, params); },
    };
    return Object.assign(script(ctx), { interrupt: async () => { calls.interrupts++; }, close: () => { calls.closes++; } });
  };
  return { query, calls };
}

async function* toolRun(ctx) {
  await ctx.nextInput();
  yield { type: 'system', subtype: 'init', session_id: SESSION };
  const listed = await ctx.rpc('tools/list', {});
  assert.deepEqual(listed.result.tools.map((t) => t.name), ['read_file'], 'our tools are listed over MCP');
  yield ev({ type: 'message_start', message: { id: MSG1, usage: { input_tokens: 10, cache_read_input_tokens: 4 } } });
  yield ev({ type: 'content_block_delta', delta: { type: 'text_delta', text: 'Checking. ' } });
  yield { type: 'assistant', parent_tool_use_id: null, message: { id: MSG1, model: 'claude-haiku-5-5', content: [{ type: 'text', text: 'Checking. ' }, { type: 'tool_use', id: TOOL_ID, name: 'mcp__gg__read_file', input: { path: '~/a.txt' } }] } };
  yield ev({ type: 'message_delta', delta: { stop_reason: 'tool_use' }, usage: { input_tokens: 10, output_tokens: 5 } });
  yield ev({ type: 'message_stop' });
  const called = await ctx.rpc('tools/call', { name: 'read_file', arguments: { path: '~/a.txt' }, _meta: { 'claudecode/toolUseId': TOOL_ID } });
  assert.deepEqual(called.result.content, [{ type: 'text', text: 'pancake' }], 'the tool result goes back to Claude Code');
  yield { type: 'user', parent_tool_use_id: null, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: TOOL_ID, content: [{ type: 'text', text: 'pancake' }] }] } };
  yield ev({ type: 'message_start', message: { id: MSG2, usage: {} } });
  yield ev({ type: 'content_block_delta', delta: { type: 'text_delta', text: 'It says pancake.' } });
  yield { type: 'assistant', parent_tool_use_id: null, message: { id: MSG2, model: 'claude-haiku-5-5', content: [{ type: 'text', text: 'It says pancake.' }] } };
  yield ev({ type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { input_tokens: 20, output_tokens: 4 } });
  yield ev({ type: 'message_stop' });
  yield { type: 'result', subtype: 'success', is_error: false, result: 'It says pancake.', session_id: SESSION };
}

const ran = [];
const readFile = { name: 'read_file', description: 'Read a file', parameters: z.object({ path: z.string() }), execute: async (a) => { ran.push(a.path); return 'pancake'; } };
const { query, calls } = fakeQuery(toolRun);
let saved = null;
const agent = new ClaudeCodeAgent({
  model: 'claude-haiku-5-5', system: 'You are Roamie.', tools: [readFile], maxTurns: 24, thinking: 'low',
  priorMessages: [{ role: 'user', content: 'hi' }, { role: 'assistant', content: [{ type: 'text', text: 'hello!' }] }],
  transformContext: (msgs) => msgs.map((m, i) => (i === msgs.length - 1 ? { ...m, content: `<live-state>now</live-state>\n\n${m.content}` } : m)),
  executable: '/bin/claude', cwd: '/home/me', env: { A: '1' }, query, onRateLimit: () => {}, onResume: (s) => { saved = s; },
});

const types = [];
for await (const e of agentEvents(agent.prompt('what is in a.txt?'))) types.push(e.type);
assert.deepEqual(types, ['message_start', 'text_delta', 'turn_end', 'tool_call_start', 'tool_call_end', 'checkpoint', 'message_start', 'text_delta', 'turn_end', 'agent_done'], 'SDK messages map to agent events');
assert.deepEqual(ran, ['~/a.txt'], 'the bridged tool ran once');

const o = calls.options;
assert.equal(o.systemPrompt.prompt, 'You are Roamie.');
assert.deepEqual(o.tools, [], 'none of Claude Code\'s own tools');
assert.deepEqual(o.allowedTools, ['mcp__gg__read_file']);
assert.equal(o.cwd, '/home/me'); assert.equal(o.pathToClaudeCodeExecutable, '/bin/claude'); assert.deepEqual(o.env, { A: '1', CLAUDE_CODE_MAX_MCP_DESCRIPTION_LENGTH: '16384', CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1', DISABLE_TELEMETRY: '1' }, 'no telemetry or other non-essential traffic from Claude Code');
assert.equal(o.effort, 'low'); assert.equal(o.maxTurns, 24); assert.equal(o.resume, undefined, 'a fresh session');
assert.deepEqual((await o.canUseTool('Bash', {})).behavior, 'deny', 'anything not ours is denied');
const sent = calls.inputs[0].message.content.map((p) => p.text).join('\n');
assert.match(sent, /<conversation_so_far>[\s\S]*User: hi[\s\S]*Assistant: hello!/, 'a fresh session is seeded with the history');
assert.match(sent, /<live-state>now<\/live-state>\n\nwhat is in a\.txt\?$/, 'the pending turn carries the live block');

const msgs = agent.getMessages();
assert.deepEqual(msgs.map((m) => m.role), ['system', 'user', 'assistant', 'user', 'assistant', 'tool', 'assistant']);
assert.equal(msgs[3].content, 'what is in a.txt?', 'the saved user turn has no live block');
assert.deepEqual(msgs[4].content.map((p) => p.type), ['text', 'tool_call']);
assert.equal(msgs[4].content[1].name, 'read_file', 'the MCP prefix is stripped');
assert.equal(msgs[5].content[0].content, 'pancake');
assert.equal(msgs[6].content[0].text, 'It says pancake.');
assert.equal(calls.closes, 1, 'the query is closed after the run');

// The next prompt continues the same Claude Code session, also after the agent is rebuilt from saved messages.
assert.equal(saved.sessionId, SESSION);
assert.equal(resumeId(saved, [...msgs, { role: 'user', content: 'and b?' }]), SESSION);
const fromDisk = msgs.map((m) => JSON.parse(JSON.stringify(m)));
assert.equal(resumeId(saved, [...fromDisk, { role: 'user', content: 'and b?' }]), SESSION, 'survives a save and reload');
assert.equal(resumeId(saved, [...msgs, { role: 'assistant', content: 'other route' }, { role: 'user', content: 'x' }]), undefined, 'turns from another provider start fresh');
assert.equal(resumeId(saved, msgs.slice(0, 3)), undefined, 'trimmed history starts fresh');
assert.equal(fingerprint({ role: 'user', content: [{ type: 'text', text: 'a' }, { type: 'image', data: 'x' }] }), fingerprint({ role: 'user', content: [{ type: 'text', text: 'a' }, { type: 'image', data: '' }] }), 'old images dropped on save keep the fingerprint');

// A failed run reaches the caller as an error, with Claude Code's own message.
async function* failing(ctx) {
  await ctx.nextInput();
  yield { type: 'assistant', parent_tool_use_id: null, message: { id: 'x', model: '<synthetic>', content: [{ type: 'text', text: 'API Error: 401 not logged in' }] } };
  yield { type: 'result', subtype: 'success', is_error: true, result: '' };
}
const bad = new ClaudeCodeAgent({ model: 'm', system: 's', tools: [], executable: '/bin/claude', cwd: '/', env: {}, query: fakeQuery(failing).query, onRateLimit: () => {} });
await assert.rejects(async () => { for await (const _ of agentEvents(bad.prompt('hi'))); }, /401 not logged in/);

// Stop: the run ends quietly and the dangling tool call gets a result.
const stopper = fakeQuery(async function* (ctx) {
  await ctx.nextInput();
  yield { type: 'assistant', parent_tool_use_id: null, message: { id: 'y', model: 'm', content: [{ type: 'tool_use', id: 't9', name: 'mcp__gg__read_file', input: { path: 'x' } }] } };
  await new Promise((r) => setTimeout(r, 30));
  yield { type: 'result', subtype: 'error_during_execution', errors: [] };
});
const ctl = new AbortController();
const stopped = new ClaudeCodeAgent({ model: 'm', system: 's', tools: [readFile], executable: '/bin/claude', cwd: '/', env: {}, query: stopper.query, signal: ctl.signal, onRateLimit: () => {} });
setTimeout(() => ctl.abort(), 10);
const stopTypes = [];
for await (const e of agentEvents(stopped.prompt('go'))) stopTypes.push(e.type);
assert.deepEqual(stopTypes, ['agent_done']);
assert.equal(stopper.calls.interrupts, 1, 'Claude Code is interrupted');
assert.equal(stopped.getMessages().at(-1).content[0].isError, true, 'the open tool call is closed');

// Warm spare: once a run ends, the next one's Claude Code is started ahead (same options, the session to resume)
// and the next prompt takes it instead of starting one; its tools still go through our bridge.
{
  const cold = fakeQuery(toolRun), warmed = fakeQuery(toolRun), starts = [];
  let closes = 0;
  const startup = async ({ options }) => { starts.push(options); return { query: (prompt) => warmed.query({ prompt, options }), close: () => { closes++; } }; };
  const opts = { model: 'claude-haiku-5-5', system: 'You are Roamie.', tools: [readFile], executable: '/bin/claude', cwd: '/', env: {}, onRateLimit: () => {}, keepWarm: true, query: cold.query, startup };
  const a = new ClaudeCodeAgent(opts);
  ran.length = 0;
  for await (const _ of agentEvents(a.prompt('one'))) {}
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(starts.length, 1, 'a spare is started when the run ends');
  assert.equal(starts[0].resume, SESSION, 'the spare continues the same session');
  const types2 = [];
  for await (const e of agentEvents(a.prompt('two'))) types2.push(e.type);
  assert.ok(warmed.calls.options, 'the next prompt runs on the spare');
  assert.equal(cold.calls.inputs.length, 1, 'no second cold start');
  assert.ok(types2.includes('tool_call_end') && types2.at(-1) === 'agent_done', 'tool events still arrive through the spare');
  assert.deepEqual(ran, ['~/a.txt', '~/a.txt'], 'the spare served our tool');
  a.warm();
  const b = new ClaudeCodeAgent({ ...opts, model: 'claude-sonnet-5-5', query: fakeQuery(toolRun).query });
  for await (const _ of agentEvents(b.prompt('other model'))) {}
  await new Promise((r) => setTimeout(r, 0));
  assert.ok(closes >= 1, 'a spare made for other options is closed, not used');
  closeSpare();
}
// A spare that died while waiting: the prompt falls back to a fresh start.
{
  const cold = fakeQuery(toolRun);
  const dead = { query: () => Object.assign((async function* () { throw new Error('process exited'); })(), { interrupt: async () => {}, close: () => {} }), close: () => {} };
  const opts = { model: 'm', system: 's', tools: [readFile], executable: '/bin/claude', cwd: '/', env: {}, onRateLimit: () => {}, keepWarm: true, query: cold.query, startup: async () => dead };
  const c = new ClaudeCodeAgent(opts);
  c.warm();
  const types3 = [];
  for await (const e of agentEvents(c.prompt('hi'))) types3.push(e.type);
  assert.equal(types3.at(-1), 'agent_done', 'the run still completes');
  assert.equal(cold.calls.inputs.length, 1, 'it started Claude Code afresh');
  closeSpare();
}

// The handed-over transcript keeps tool calls out of what the assistant said, so they aren't copied into replies.
{
  const { renderTranscript } = await import('../claudecode.mjs');
  const t = renderTranscript([
    { role: 'user', content: 'what is on my screen?' },
    { role: 'assistant', content: [{ type: 'text', text: 'Reading the page now.\n[called read_window {"target":"browser"}]' }, { type: 'tool_call', id: 't1', name: 'read_window', args: { target: 'browser' } }] },
    { role: 'tool', content: [{ type: 'tool_result', toolCallId: 't1', content: 'Brave Browser — Electrobun' }] },
    { role: 'assistant', content: [{ type: 'text', text: 'Electrobun is open.' }] },
  ], 10_000);
  assert.ok(!/\[called/.test(t), 'no "[called …]" lines, also not ones saved from before');
  assert.match(t, /Assistant: Reading the page now\.\n\nTool use: read_window \{"target":"browser"\}\n\nTool result: Brave Browser — Electrobun\n\nAssistant: Electrobun is open\./);
  assert.match(t, /never text to write in a reply/);
}
// Regression: Claude Code cut draw's description at 4,096 characters, so Claude never learned about maps, tables, maths or
// deep explanations. Every tool's description fits in the length Roamies gives Claude Code.
{
  const { createTools } = await import('../tools.mjs');
  const { MAX_TOOL_DESCRIPTION } = await import('../claudecode.mjs');
  const n = async () => {};
  const made = createTools({ allowActions: () => false, ui: () => {}, ask: n, openUrl: n, onCommitments: n, showList: n, fmtWhen: String, commitmentsText: () => '', userName: 'T' });
  for (const t of made.tools) assert.ok(t.description.length <= MAX_TOOL_DESCRIPTION, `${t.name}'s description fits (${t.description.length})`);
  assert.ok(made.tools.find((t) => t.name === 'draw').description.length > 4096, 'draw needs more than Claude Code\'s default');
}
console.log('claudecode ok');

// Regression (#101): after an update moved the pinned version, a signed-in user was told to sign in again. The
// missing binary is fetched in the background; a request meanwhile says it's updating, and a failed fetch says why.
{
  let bin = null, fetches = 0, fail = null;
  const logs = [];
  const cc = claudeCodeInstaller({
    resolve: () => bin,
    ensure: async () => { fetches++; await new Promise((r) => setTimeout(r, 5)); if (fail) throw fail; bin = '/cc/claude'; return bin; },
    log: (r) => logs.push(r),
  });
  const started = cc.start();
  assert.throws(() => cc.binary(), (e) => e.message === CLAUDE_CODE_UPDATING, 'a request during the fetch says it is updating');
  assert.equal(fetches, 1, 'launch and a request share one fetch');
  await started;
  assert.equal(cc.binary(), '/cc/claude');
  assert.deepEqual(logs, [{ ok: true }]);
  assert.equal(cc.start(), null, 'nothing to fetch once installed');

  bin = null; fail = new Error('fetch failed');
  await cc.start();
  assert.throws(() => cc.binary(), /Claude Code didn't update: fetch failed/, 'the next request says why it failed');
  assert.equal(fetches, 3, 'and tries again');
  fail = null;
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(cc.binary(), '/cc/claude', 'the retry installed it');
}

// Connectors (W3 contract): the owner's claude.ai connectors load (no strict MCP config), the environment is his
// claude.ai login's only (no API key, OAuth token, profile or cloud provider), and every connector call is gated.
{
  const gated = [];
  const c = fakeQuery(toolRun);
  const env = { HOME: '/h', ANTHROPIC_API_KEY: 'k', ANTHROPIC_PROFILE: 'p', ANTHROPIC_BASE_URL: 'u', CLAUDE_CODE_OAUTH_TOKEN: 't', CLAUDE_CODE_USE_BEDROCK: '1', CLAUDE_CODE_USE_VERTEX: '1', AWS_BEARER_TOKEN_BEDROCK: 'b', ENABLE_CLAUDEAI_MCP_SERVERS: 'false', CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1', CLAUDE_CONFIG_DIR: '/cfg' };
  const a = new ClaudeCodeAgent({ model: 'claude-opus-5-5', system: 's', tools: [readFile], executable: '/bin/claude', cwd: '/', env, query: c.query, onRateLimit: () => {},
    connectors: true, gate: async (name, input) => { gated.push([name, input]); return name.endsWith('search_threads'); } });
  for await (const e of agentEvents(a.prompt('mail?'))) void e;
  const co = c.calls.options;
  assert.equal(co.strictMcpConfig, undefined, 'no strict MCP config: claude.ai connectors load');
  assert.equal(co.disableClaudeAiConnectors, undefined);
  assert.deepEqual(co.env, { HOME: '/h', CLAUDE_CONFIG_DIR: '/cfg', CLAUDE_CODE_MAX_MCP_DESCRIPTION_LENGTH: '16384', DISABLE_TELEMETRY: '1', DISABLE_ERROR_REPORTING: '1', ENABLE_TOOL_SEARCH: 'true' }, 'only the claude.ai login\'s environment (and tool search on)');
  assert.equal(co.model, 'claude-opus-5-5');
  assert.deepEqual(co.allowedTools, ['mcp__gg__read_file'], 'connector tools are never pre-allowed');
  assert.equal((await co.canUseTool('mcp__claude_ai_Gmail__search_threads', { q: 'x' }, {})).behavior, 'allow', 'a read the gate lets through');
  const no = await co.canUseTool('mcp__claude_ai_Gmail__send_message', { to: 'a' }, {});
  assert.equal(no.behavior, 'deny', 'a send the owner did not allow');
  assert.deepEqual(gated.map(([n]) => n), ['mcp__claude_ai_Gmail__search_threads', 'mcp__claude_ai_Gmail__send_message'], 'every connector call reaches the gate');
  assert.equal((await co.canUseTool('Bash', {}, {})).behavior, 'deny', 'Claude Code\'s own tools stay off');
  assert.equal((await co.canUseTool('mcp__gg__read_file', {}, {})).behavior, 'allow');
  // Without connectors, as before: strict, and no connector call can pass.
  assert.equal(o.strictMcpConfig, true);
  assert.equal((await o.canUseTool('mcp__claude_ai_Gmail__search_threads', {}, {})).behavior, 'deny');
}

// The SDK drives gg-core's pinned Claude Code binary: updating one without the other is a version mismatch.
{
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  assert.equal(pkg.dependencies['@anthropic-ai/claude-agent-sdk'], CLAUDE_CODE_MANIFEST.sdkVersion, `@anthropic-ai/claude-agent-sdk must stay on ${CLAUDE_CODE_MANIFEST.sdkVersion}, the version gg-core's Claude Code is pinned to`);
}

for (const model of ['claude-opus-5-6', 'claude-sonnet-5-6']) {
  for (const thinking of [undefined, 'max']) {
    const sdk = fakeQuery(failing);
    const selected = new ClaudeCodeAgent({ model, thinking, system: 's', tools: [], executable: '/bin/claude', cwd: '/', env: {}, query: sdk.query, onRateLimit: () => {} });
    await assert.rejects(async () => { for await (const _ of agentEvents(selected.prompt('hi'))); }, /401 not logged in/);
    const options = sdk.calls.options;
    assert.equal(options.model, model);
    assert.deepEqual(options.thinking, { type: 'adaptive' });
    assert.equal(options.effort, thinking ?? 'low');
    for (const key of ['temperature', 'speed', 'tool_choice', 'prefill', 'maxThinkingTokens']) assert.equal(options[key], undefined);
  }
}

for (const packet of [
  ev({ type: 'message_delta', delta: { stop_reason: 'schema_enforcement_failed' } }),
  { type: 'assistant', message: { stop_reason: 'schema_enforcement_failed', content: [] } },
]) {
  const sdk = fakeQuery(async function* (ctx) {
    await ctx.nextInput();
    yield packet;
    yield { type: 'result', subtype: 'success', is_error: false, result: 'invalid' };
  });
  const broken = new ClaudeCodeAgent({ model: 'claude-opus-5-6', system: 's', tools: [], executable: '/bin/claude', cwd: '/', env: {}, query: sdk.query });
  await assert.rejects(async () => { for await (const _ of agentEvents(broken.prompt('hi'))); }, /That answer broke off/);
}

for (const model of ['claude-opus-5-5', 'claude-opus-5-6']) {
  let stopped = false;
  const gate = Promise.withResolvers();
  const sdk = fakeQuery(async function* (ctx) {
    await ctx.nextInput();
    yield ev({ type: 'message_start', message: { model } });
    yield ev({ type: 'content_block_delta', delta: { type: 'text_delta', text: 'First' } });
    await Promise.race([gate.promise, new Promise(resolve => setTimeout(resolve, 300))]);
    stopped = true;
    yield ev({ type: 'message_stop' });
    yield { type: 'result', subtype: 'success', is_error: false, result: 'First' };
  });
  const agent = new ClaudeCodeAgent({ model, system: 's', tools: [], executable: '/bin/claude', cwd: '/', env: {}, query: sdk.query });
  let early = false;
  for await (const event of agentEvents(agent.prompt('hi'))) {
    if (event.type === 'text_delta') { early = !stopped; gate.resolve(); }
  }
  assert.ok(early, model);
}

{
  const sdk = fakeQuery(async function* (ctx) {
    await ctx.nextInput();
    for (const [id, model, text, stop_reason] of [
      ['first', 'claude-opus-5-6', 'Refused draft.', 'refusal'],
      ['second', 'claude-opus-5-6', 'Refused draft.', 'refusal'],
      ['third', 'claude-opus-4-8', 'Answer.', 'end_turn'],
    ]) {
      yield ev({ type: 'message_start', message: { id, model } });
      yield ev({ type: 'content_block_delta', delta: { type: 'text_delta', text } });
      yield { type: 'assistant', message: { id, model, content: [{ type: 'text', text }] } };
      if (id === 'second') yield { type: 'system', subtype: 'model_refusal_fallback', direction: 'retry', fallback_model: 'claude-opus-4-8' };
      yield ev({ type: 'message_delta', delta: { stop_reason }, usage: { output_tokens: 10 } });
      yield ev({ type: 'message_stop' });
    }
    yield { type: 'result', subtype: 'success', is_error: false, result: 'Answer.' };
  });
  const agent = new ClaudeCodeAgent({ model: 'claude-opus-5-6', system: 's', tools: [], executable: '/bin/claude', cwd: '/', env: {}, query: sdk.query });
  const events = [];
  for await (const e of agentEvents(agent.prompt('hi'))) events.push(e);
  assert.deepEqual(events.filter(e => e.type === 'withdraw_text').map(e => e.length), [14, 14]);
  assert.equal(events.reduce((s, e) => e.type === 'text_delta' ? s + e.text : e.type === 'withdraw_text' ? s.slice(0, -e.length) : s, ''), 'Answer.');
  assert.equal(events.find(e => e.type === 'model')?.model, 'claude-opus-4-8');
  assert.doesNotMatch(JSON.stringify(agent.getMessages()), /Refused draft/);
}

{
  const sdk = fakeQuery(async function* (ctx) {
    await ctx.nextInput();
    throw new Error('API Error: 400 In order to access this model, your organization or workspace must have data retention enabled.');
  });
  const agent = new ClaudeCodeAgent({ model: 'claude-fable-5-2', system: 's', tools: [], executable: '/bin/claude', cwd: '/', env: {}, query: sdk.query });
  await assert.rejects(async () => { for await (const _ of agentEvents(agent.prompt('hi'))); },
    { code: 'opus_retention', message: 'Fable 5.2 needs 30-day data retention turned on for this Claude account.' });
}

{
  const sdk = fakeQuery(async function* (ctx) {
    await ctx.nextInput();
    yield ev({ type: 'message_start', message: { model: 'claude-opus-5-6' } });
    yield ev({ type: 'message_delta', delta: { stop_reason: 'refusal' } });
    yield ev({ type: 'message_stop' });
    yield { type: 'assistant', message: { stop_reason: 'refusal', content: [{ type: 'text', text: 'Late draft' }] } };
    yield { type: 'result', subtype: 'success', is_error: true, result: 'raw error' };
  });
  const agent = new ClaudeCodeAgent({ model: 'claude-opus-5-6', system: 's', tools: [], executable: '/bin/claude', cwd: '/', env: {}, query: sdk.query });
  const output = [];
  for await (const e of agentEvents(agent.prompt('hi'))) if (e.type === 'text_delta') output.push(e.text);
  assert.deepEqual(output, ["I can't help with that one."]);
  assert.equal(agent.getMessages().at(-1).content[0].text, output[0]);
  assert.doesNotMatch(JSON.stringify(agent.getMessages()), /Late draft/);
}

for (const words of [0, 1, 200]) {
  for (const ending of ['answer', 'stop', 'drop']) {
    const draft = 'Draft😀 '.repeat(words);
    const signal = new AbortController();
    const resume = Promise.withResolvers();
    const sdk = fakeQuery(async function* (ctx) {
      await ctx.nextInput();
      const model = 'claude-opus-5-6';
      yield ev({ type: 'message_start', message: { model } });
      if (draft) yield ev({ type: 'content_block_delta', delta: { type: 'text_delta', text: draft } });
      yield { type: 'assistant', message: { id: 'draft', model, content: [{ type: 'text', text: draft }] } };
      yield ev({ type: 'message_delta', delta: { stop_reason: 'refusal' } });
      if (ending === 'drop') throw new Error('Connection lost');
      yield ev({ type: 'message_stop' });
      if (ending === 'stop') { await resume.promise; return; }
      yield ev({ type: 'message_start', message: { model: 'claude-opus-4-8' } });
      yield ev({ type: 'content_block_delta', delta: { type: 'text_delta', text: 'Replacement.' } });
      yield { type: 'assistant', message: { id: 'final', model: 'claude-opus-4-8', content: [{ type: 'text', text: 'Replacement.' }] } };
      yield ev({ type: 'message_delta', delta: { stop_reason: 'end_turn' } });
      yield ev({ type: 'message_stop' });
      yield { type: 'result', subtype: 'success', is_error: false, result: 'Replacement.' };
    });
    const agent = new ClaudeCodeAgent({ signal: signal.signal, model: 'claude-opus-5-6', system: 's', tools: [], executable: '/bin/claude', cwd: '/', env: {}, query: sdk.query });
    const { StreamingReply } = await import('../reply.mjs');
    const { cleanEvent } = await import('../relay.mjs');
    const wire = [];
    const reply = new StreamingReply(event => wire.push(...cleanEvent(event)));
    const run = async () => {
      for await (const e of agentEvents(agent.prompt('hi'))) {
        if (e.type === 'text_delta') reply.push(e.text);
        if (e.type === 'withdraw_text') reply.tool();
        if (e.type === 'turn_end') {
          reply.turnEnd(e.stopReason);
          if (ending === 'stop') { signal.abort(); resume.resolve(); }
        }
      }
    };
    if (ending === 'drop') await assert.rejects(run(), /Connection lost/);
    else await run();
    assert.deepEqual(wire.filter(e => e.type === 'withdraw_text').map(e => e.length), words ? [draft.length] : []);
    assert.equal(wire.reduce((text, e) => e.type === 'text' ? text + e.delta : text.slice(0, -e.length), ''), ending === 'answer' ? 'Replacement.' : '');
    assert.doesNotMatch(JSON.stringify(agent.getMessages()), /Draft/);
    assert.equal(agent.getMessages().filter(m => m.role === 'assistant').length, ending === 'answer' ? 1 : 0);
  }
}

for (const model of ['claude-opus-5-5', 'claude-opus-5-6']) {
  const sdk = fakeQuery(async function* (ctx) {
    await ctx.nextInput();
    for (const text of ['Half', 'Answer']) {
      yield ev({ type: 'message_start', message: { model } });
      yield ev({ type: 'content_block_delta', delta: { type: 'text_delta', text } });
      if (text === 'Answer') yield ev({ type: 'message_delta', delta: { stop_reason: 'end_turn' } });
      yield ev({ type: 'message_stop' });
    }
    yield { type: 'result', subtype: 'success', is_error: false, result: 'Answer' };
  });
  const agent = new ClaudeCodeAgent({ model, system: 's', tools: [], executable: '/bin/claude', cwd: '/', env: {}, query: sdk.query });
  const deltas = [];
  for await (const e of agentEvents(agent.prompt('hi'))) {
    if (e.type === 'text_delta') deltas.push(e.text);
    if (e.type === 'withdraw_text') deltas.push(-e.length);
  }
  assert.deepEqual(deltas, ['Half', -4, 'Answer']);
}

if (process.env.HYDRA_RELAY_SCHEMA) {
  const { titles, answer } = JSON.parse(readFileSync(new URL('./refusal.fixture.json', 'file://' + process.env.HYDRA_RELAY_SCHEMA)));
  const sdk = fakeQuery(async function* (ctx) {
    await ctx.nextInput();
    for (const [i, path] of [...titles, titles.at(-1), 'read'].entries()) {
      await ctx.rpc('tools/call', { name: path === 'read' ? 'read_file' : 'create_task', arguments: { path }, _meta: { 'claudecode/toolUseId': 't' + i } });
    }
    yield ev({ type: 'message_start', message: { model: 'claude-opus-5-6' } });
    yield ev({ type: 'message_delta', delta: { stop_reason: 'refusal' } });
    yield ev({ type: 'message_stop' });
    yield { type: 'result', subtype: 'success', is_error: true };
  });
  const write = { ...readFile, name: 'create_task', execute: async ({ path }) => ({ content: 'ok', details: { writeSummary: 'Task: ' + path, actionId: 'action-' + titles.indexOf(path) } }) };
  const agent = new ClaudeCodeAgent({ model: 'claude-opus-5-6', system: 's', tools: [readFile, write], executable: '/bin/claude', cwd: '/', env: {}, query: sdk.query });
  const output = [];
  for await (const e of agentEvents(agent.prompt('hi'))) if (e.type === 'text_delta') output.push(e.text);
  assert.deepEqual(output, [answer]);
  assert.equal(agent.getMessages().at(-1).content[0].text, answer);
}

{
  const sdk = fakeQuery(async function* (ctx) {
    const first = await ctx.nextInput();
    await ctx.rpc('tools/call', { name: 'create_task', arguments: { path: 'Film' }, _meta: { 'claudecode/toolUseId': 't1' } });
    yield ev({ type: 'message_start', message: { model: 'claude-opus-5-6' } });
    yield ev({ type: 'content_block_delta', delta: { type: 'text_delta', text: 'Added.' } });
    yield ev({ type: 'message_delta', delta: { stop_reason: 'end_turn' } });
    yield ev({ type: 'message_stop' });
    yield { type: 'result', subtype: 'success', is_error: false, result: 'Added.', user_message_uuids: [first.uuid] };
    const second = await ctx.nextInput();
    yield ev({ type: 'message_start', message: { model: 'claude-opus-5-6' } });
    yield ev({ type: 'message_delta', delta: { stop_reason: 'refusal' } });
    yield ev({ type: 'message_stop' });
    yield { type: 'result', subtype: 'success', is_error: true, user_message_uuids: [second.uuid] };
  });
  const write = { ...readFile, name: 'create_task', execute: async () => ({ content: 'ok', details: { writeSummary: 'Task: Film', actionId: 'a' } }) };
  const agent = new ClaudeCodeAgent({ model: 'claude-opus-5-6', system: 's', tools: [write], executable: '/bin/claude', cwd: '/', env: {}, query: sdk.query });
  const output = [];
  for await (const e of agentEvents(agent.prompt('hi'))) {
    if (e.type === 'tool_call_end') agent.addInput('and this');
    if (e.type === 'text_delta') output.push(e.text);
  }
  assert.deepEqual(output, ['Added.', "I can't help with that one."]);
}
