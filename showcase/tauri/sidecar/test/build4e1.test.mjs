// Desktop build 4 E1, the turn flow (owner: "it's still not saying phrases like "still checking" "almost there" also
// sometimes it cancels and doesnt warn me or do anything, when it's thinking and getting the result"), by behavior
// with fake clocks and fake voices, plus source checks for the wiring in sidekick.mjs:
// - C1: every take while Hydra works adds on; nothing but Stop and sleep ends a turn;
// - C2: an opener at 1.1 s, then a progress line each 5.5 s of quiet (E4 tuned it from 8 s), never twice the same,
//   never over the owner or an ask;
// - C3: an ask is logged, said aloud in a voice turn, answered by a spoken yes or no, and given up after 60 s, aloud;
// - C4: idle sleep never comes while a turn or an ask is open; C5: the sleep word is exact while a turn runs;
// - every turn that ends without an answer says why.
// C6 (the clap level while Hydra speaks with no echo reference) is in the voice helper's --test-clap.
// Run: npm test
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { runInNewContext } from 'node:vm';
import { quickAnswer } from '../quick.mjs';
import { KEPT_HERE, createSplitSecrets, createTakenOut, secretSaid } from '../leaves-mac.mjs';
import { ASK_DEADLINE_MS, FILLER_MS, PROGRESS_MS, addOnTo, askForTake, endNote, ownTurn, skippedLine, spokenAnswer, spokenQuestion, startProgress, trackAsk, whileBusy } from '../voiceturn.mjs';
import { FILLERS, PROGRESS, createSpeaker } from '../speaker.mjs';
import { spokenText, SystemVoice } from '../sysvoice.mjs';
import { createPower, heardSleepWord, SLEEP_AFTER_MS } from '../power.mjs';
import { createTools, oneYesNoAtATime } from '../tools.mjs';
import { createWindowSequence } from '../hydramcp.mjs';
import { createLocalSync } from '../relay.mjs';
import { stripEmotes } from '../reply.mjs';
import { CueFilter } from '../speech.mjs';
import { VPS_QWEN_MODEL } from '../vps-model.mjs';
import { hostedLiveModel, SETTINGS_DEFAULTS } from '../agentsettings.mjs';

const side = readFileSync(new URL('../sidekick.mjs', import.meta.url), 'utf8');
const panel = readFileSync(new URL('../../../panel/panel.js', import.meta.url), 'utf8');
const workingSource = side.match(/^\s*working: (\(\) => .+),$/m)[1];

// A fake clock whose timers fire as it moves on.
function fakeClock() {
  let t = 0, timers = [];
  const c = {
    now: () => t,
    setTimer: (f, ms) => { const h = { f, at: t + ms }; timers.push(h); return h; },
    clearTimer: (h) => { timers = timers.filter((x) => x !== h); },
    advance(ms) {
      const end = t + ms;
      for (;;) {
        const next = timers.filter((h) => h.at <= end).sort((a, b) => a.at - b.at)[0];
        if (!next) break;
        t = next.at; timers = timers.filter((h) => h !== next); next.f();
      }
      t = end;
    },
    get pending() { return timers.length; },
  };
  return c;
}

// ---- C1: a take while Hydra works is an add-on, whatever opened it.
{
  for (const mode of ['wake', 'handsfree', 'hold', 'clap', 'keys', 'barge', '', undefined]) {
    assert.equal(whileBusy({ busy: true, mode }), 'add_on', `a ${mode || 'plain'} take while busy adds on`);
    assert.equal(whileBusy({ busy: false, mode }), 'new', `a ${mode || 'plain'} take with nothing running is a new request`);
  }
  assert.doesNotMatch(side, /interruptQuietly\('listening'\)/, 'a take never cancels the turn');
  assert.doesNotMatch(side, /interruptQuietly\('new request'\)/, 'nor does a request sent while it works');
  assert.deepEqual([...side.matchAll(/interruptQuietly\('(\w+)'\)/g)].map((m) => m[1]), ['sleep'], 'only sleep cancels quietly');
  const fromSource = (name) => side.match(new RegExp(`^function ${name}\\([\\s\\S]*?^}`, 'm'))[0];
  const additions = [], vpsInputs = [], queuedPrompts = [], stopIds = [];
  const life = new AbortController();
  let pairing = 'pair-a', idleRestarts = 0;
  const newPairingPrompt = Promise.withResolvers();
  const retiredPairingPrompt = Promise.withResolvers();
  const state = {
    config: { voiceSubscriptionFallback: true }, routed: null,
    routeBack: () => { state.routed = null; },
    busy: true, running: Promise.resolve(), queued: 0, requestPair: 'pair-a', pairingLife: life,
    console, ownTurn, AbortController, AbortSignal, randomUUID, createWindowSequence, localTurnLife: new AbortController(), localStopSequence: 0, pendingLocalStop: null, pendingNativeModel: null,
    localChatTurn: null, pending: new Map(),
    ui: ({ id }) => stopIds.push(id), menu: () => {}, power: { busy: () => idleRestarts++ },
    notePairing: () => pairing, localRequestPair: { run: (_binding, fn) => fn() },
    prompt: (text, _image, _note, _voice, _news, _listen, pair, signal) => {
      queuedPrompts.push([text, pair, signal.aborted]);
      return text === 'new pairing' ? newPairingPrompt.promise : retiredPairingPrompt.promise;
    },
    agentSettings: { current: SETTINGS_DEFAULTS }, hostedLiveModel,
    accountModel: () => null, VPS_QWEN_MODEL, vpsNativeInput: null, addOnTo, agent: { addInput: (text) => { additions.push(text); return true; } },
    turnWords: 'first', turnIntent: 'first', logLine: () => {}, voiceState: { send() {} }, voiceTurnStarts() {}, openTurn: { begin() {}, end() {} }, turnProgress: null, maybeCompact: () => {},
    yesNoOpen: new Map(), quickAnswer, KEPT_HERE, secretSaid, splitSecrets: createSplitSecrets(), takenOut: createTakenOut(), takeOutLater: [], battery: { now: () => null, refresh() {} }, heldCounts: { agents: () => 2 },
  };
  const { enqueue, cancelLocalTurns, working } = runInNewContext([
    ...['enqueue', 'quickAside', 'addOn', 'publishLocalStop', 'cancelLocalTurns'].map(fromSource),
    `({ enqueue, cancelLocalTurns, working: ${workingSource} })`,
  ].join('\n'), state);
  const asides = [];
  state.turnProgress = { aside: (line) => { asides.push(line); return true; }, resume() {} };
  await enqueue('how many agents are running', { interrupt: true, byVoice: true });
  assert.deepEqual(asides, ['2.'], 'a quick question during a long job is answered at once');
  assert.deepEqual([additions, queuedPrompts], [[], []], 'and the job never hears it');
  await enqueue('how many agents are running', { interrupt: true });
  assert.equal(asides.length, 1, 'typed words are not answered aloud');
  assert.equal(additions.splice(0).length, 1);
  const kept = [];
  state.say = (line) => kept.push(line);
  await enqueue('and use 4242 4242 4242 4242', { interrupt: true, byVoice: true });
  await enqueue('and use 4242 4242 4242 4242', { interrupt: true });
  assert.deepEqual([kept, additions, queuedPrompts], [[KEPT_HERE, KEPT_HERE], [], []], 'a card number never joins running work');
  state.turnProgress = null;
  await enqueue('same pairing', { interrupt: true });
  assert.equal(additions.length, 1);
  assert.match(additions[0], /same pairing$/);
  assert.deepEqual(queuedPrompts, []);
  state.vpsNativeInput = (text) => { vpsInputs.push(text); return true; };
  await enqueue('same pairing VPS', { interrupt: true });
  assert.deepEqual(vpsInputs, ['same pairing VPS']);
  assert.equal(additions.length, 1, 'a VPS add-on never reaches the local provider');
  assert.deepEqual(queuedPrompts, []);
  state.vpsNativeInput = null;
  pairing = 'pair-b';
  const first = enqueue('new pairing', { interrupt: true, pairingSignal: new AbortController().signal });
  pairing = 'pair-a';
  life.abort();
  const second = enqueue('retired pairing', { interrupt: true, pairBinding: 'pair-a', pairingSignal: life.signal });
  state.busy = false;
  newPairingPrompt.resolve();
  await first;
  assert.equal(working(), true, 'a remaining queued action holds idle sleep');
  assert.equal(idleRestarts, 0, 'finishing one action does not restart idle timing');
  retiredPairingPrompt.resolve();
  await second;
  assert.equal(additions.length, 1, 'a replacement or retired pairing cannot add to the old turn');
  assert.deepEqual(queuedPrompts, [['new pairing', 'pair-b', false], ['retired pairing', 'pair-a', true]]);
  assert.equal(working(), false, 'the queue no longer holds idle sleep when its last action drains');
  assert.equal(idleRestarts, 1, 'the last action restarts the five-minute idle clock');
  assert.deepEqual(stopIds, [1, null], 'normal completion clears the Stop indicator');

  state.routed = { slot: 'voiceSubscription' };
  const stopped = enqueue('canceled before starting', { pairingSignal: new AbortController().signal });
  assert.deepEqual(stopIds, [1, null, 2], 'a new submission has its own Stop indicator');
  cancelLocalTurns('stop');
  assert.deepEqual(stopIds, [1, null, 2, null], 'Stop clears the indicator immediately');
  await stopped;
  assert.equal(state.routed, null, 'Stop restores the primary subscription before the next turn');
  assert.deepEqual(stopIds, [1, null, 2, null], 'cancel cleanup leaves the Stop indicator clear');
  assert.equal(working(), false, 'a canceled submission does not hold idle sleep after draining');
  assert.equal(idleRestarts, 2, 'draining the canceled submission restarts idle timing');
  assert.equal(queuedPrompts.length, 2, 'the canceled submission never starts');
  assert.match(side, /state === 'listening' && whileBusy\(\{ busy \}\) === 'add_on'\) \{\n\s+addOnTake = true;\n\s+const via = [^\n]+\n\s+hush\(true\);/, 'Hydra holds its voice during an ordinary busy add-on');
  assert.match(side, /m\.state === 'idle'\) \{ voicePairing = null; addOnTake = false; hush\(false\);/, 'a take that ends (heard nothing) clears the add-on and lets the voice go on');
}

// ---- C2: the opener, then progress lines.
{
  const c = fakeClock();
  const said = [], shown = [];
  let live = true, muted = false, waiting = false;
  const voice = { beat: () => { said.push('beat'); return true; }, progress: (l) => { said.push(l); return true; } };
  const p = startProgress({ voice, live: () => live, muted: () => muted, waiting: () => waiting, onLine: (l) => shown.push(l), random: () => 0, ...c });
  assert.equal(PROGRESS_MS, 5500, 'one every 5 to 6 s (E4)');
  c.advance(FILLER_MS - 1); assert.deepEqual(said, [], 'nothing before 1.1 s');
  c.advance(1); assert.deepEqual(said, ['beat'], 'the opener at 1.1 s');
  c.advance(PROGRESS_MS - 1); assert.equal(said.length, 1, 'not before 5.5 s of quiet');
  c.advance(1); assert.equal(said.length, 2, 'a progress line after 5.5 s more');
  assert.ok(PROGRESS.includes(said[1]), 'from the PROGRESS list');
  assert.deepEqual(shown, [said[1]], 'shown as the working line too');
  c.advance(PROGRESS_MS); assert.equal(said.length, 3);
  assert.notEqual(said[2], said[1], 'never the same twice in a row');
  for (let i = 0; i < 20; i++) c.advance(PROGRESS_MS);
  for (let i = 2; i < said.length; i++) assert.notEqual(said[i], said[i - 1], 'never the same twice in a row');
  // New model text resets the 8 s; audio still playing pushes it out by its length.
  const n = said.length;
  c.advance(PROGRESS_MS / 2); p.touch(); c.advance(PROGRESS_MS - 1);
  assert.equal(said.length, n, 'text came: the 8 s start again');
  p.touch(5); c.advance(PROGRESS_MS + 4000);
  assert.equal(said.length, n, 'audio still playing (5 s): no line over it');
  c.advance(1001); assert.equal(said.length, n + 1, '8 s after the audio ends');
  // Never while the owner talks or the voice is muted, never while an ask waits.
  muted = true; c.advance(PROGRESS_MS * 3); assert.equal(said.length, n + 1, 'never while muted or the owner talks');
  muted = false; waiting = true; c.advance(PROGRESS_MS * 3); assert.equal(said.length, n + 1, 'never while an Allow ask waits');
  waiting = false; c.advance(PROGRESS_MS); assert.equal(said.length, n + 2, 'goes on after');
  // The answer started (stop), or the turn is over: no more.
  p.stop(); c.advance(PROGRESS_MS * 5); assert.equal(said.length, n + 2, 'stopped: no more lines');
  assert.equal(c.pending, 0, 'no timer left');
  const q = startProgress({ voice, live: () => live, ...c });
  live = false; c.advance(PROGRESS_MS * 3); assert.equal(said.length, n + 2, 'the turn is over: nothing');
  q.stop();
  // A voice that can't take it any more (it ended) stops the cadence.
  live = true; let tries = 0;
  const r = startProgress({ voice: { beat() {}, progress: () => { tries++; return false; } }, live: () => true, ...c });
  c.advance(FILLER_MS + PROGRESS_MS * 4); assert.equal(tries, 1, 'one refused line ends it'); r.stop();
  assert.ok(PROGRESS.includes('Still checking.') && PROGRESS.includes('Almost there.'), 'the owner\'s own phrases');
  assert.ok(PROGRESS.every((l) => !FILLERS.includes(l)), 'progress lines are not openers');
  assert.match(side, /progress\.touch\(\);/, 'model text touches it');
  assert.match(side, /if \(msg\.id === turnVoice\?\.id\) turnProgress\?\.touch\(pcmSecs\(msg\)\);/, 'and the turn\'s audio, by its length');
  assert.match(side, /if \(e\.stopReason !== 'tool_use'\) progress\.pause\(\);/, 'the answer pauses it (the lane E fix round resumes it on later work)');
}

// ---- C2: the voice takes a progress line after it began the answer (both engines), and logs progress:true.
{
  const logs = [];
  const until = async (f) => { for (let i = 0; i < 200 && !f(); i++) await new Promise((r) => setTimeout(r, 1)); };
  const made = [], out = [];
  class Studio {
    constructor(o) { Object.assign(this, o); this.said = []; made.push(this); }
    open() { return this; }
    say(t) { this.said.push(t); queueMicrotask(() => this.onAudio(new Int16Array([1, 2]), 44100)); }
    end() { queueMicrotask(() => this.onEnd()); }
    abort() {}
  }
  const sp = createSpeaker({ emit: (m) => out.push(m), log: (k, d) => logs.push([k, d]), LocalVoiceImpl: Studio, localStatus: async () => ({ ok: true }), bundled: () => null, fillers: FILLERS, keepWarmMs: 1e9 });
  sp.setProvider('voicestudio');
  const r = sp.start();
  r.say('Opening it now.');
  assert.equal(r.beat(), false, 'the opener stays once, before anything');
  assert.equal(r.progress('Still checking.'), true, 'a progress line after a sentence');
  assert.ok(logs.some(([k, d]) => k === 'speech_beat' && d.progress === true), 'logged progress:true');
  assert.match(r.progress('Can I open it? Say yes or no.', 'ask'), /^s\d+q1$/, 'an ask gives back its mark');
  assert.ok(logs.some(([k, d]) => k === 'speech_beat' && d.ask === true), 'an ask is logged as one');
  r.end();
  await until(() => out.some((m) => m.end));
  assert.deepEqual(made.at(-1).said, ['Opening it now.', 'Still checking.', 'Can I open it? Say yes or no.']);
  assert.deepEqual(out.filter((m) => m.pcm).map((m) => !!m.filler), [false, true, true], 'its audio is marked, not part of the answer');
  assert.equal(r.progress('Still on it.'), false, 'never once it ended');

  class Fish {
    constructor(o) { Object.assign(this, o); this.said = []; made.push(this); }
    open() { return this; }
    say(s) { this.said.push(s); }
    end() { this.ended = true; }
    abort() { this.aborted = true; }
    rebind(cbs) { Object.assign(this, cbs); return true; }
  }
  const fish = createSpeaker({ emit: () => {}, log: (k, d) => logs.push([k, d]), FishVoiceImpl: Fish, account: async () => ({ ok: true, credit: 4 }), beatPhrases: [], bundled: () => null });
  fish.setKey('k'); await new Promise((res) => setTimeout(res, 0));
  const f = fish.start();
  f.say('Opening it.');
  assert.equal(f.progress('Almost there.'), true, 'Fish: after a sentence too');
  assert.deepEqual(made.at(-1).said, ['Opening it.', 'Almost there.']);
  f.end();
  assert.equal(f.progress('Still on it.'), false, 'Fish: never once it ended');
}

// ---- C3: asks.
{
  // Spoken answers: a clear yes or no, else words for the turn.
  for (const t of ['yes', 'Yes.', 'yeah, do it', 'okay', 'sure thing', 'go ahead', 'Yes please', 'do it']) assert.equal(spokenAnswer(t), 'yes', t);
  for (const t of ['no', 'No!', 'nope', 'no thanks', "don't allow it", 'Not now.', 'skip it', 'cancel']) assert.equal(spokenAnswer(t), 'no', t);
  for (const t of ['open Safari', 'yes no', 'no, open the other one', 'I said yes to the email', '', 'what is the weather like today in Paris']) assert.equal(spokenAnswer(t), null, t);
  assert.equal(spokenQuestion('Open https://ui.elevenlabs.io/?'), 'Can I open ui.elevenlabs.io? Say yes or no.', 'the owner\'s case, as he hears it');
  assert.equal(spokenQuestion('Search the web for "orbs"?'), 'Can I search the web for "orbs"? Say yes or no.');
  assert.equal(spokenQuestion('In Notes, every step I\'d take:\n1. Click New'), 'Can I act in Notes? The steps are on the screen. Say yes or no.');
  assert.equal(skippedLine('Open https://ui.elevenlabs.io/?'), "I didn't hear a yes, so I skipped opening it.");
  assert.equal(skippedLine('Weird question?'), "I didn't hear a yes, so I skipped that.");
  assert.equal(ASK_DEADLINE_MS, 60_000);

  // The exact destination remains on the card. A voice yes cannot act on the shortened announcement.
  for (const [question, approvalTarget, announcement] of [
    [
      'Open https://example.com/share?view=grid&item=blue%20widget in Safari?',
      { action: 'open', kind: 'link', target: 'https://example.com/share?view=grid&item=blue%20widget', app: 'Safari' },
      'Can I open this link on example.com in Safari? Review the full address and choose Allow on screen.',
    ],
    [
      'Open /tmp/fixture/report_final%2026.txt in TextEdit?',
      { action: 'open', kind: 'path', target: '/tmp/fixture/report_final%2026.txt', app: 'TextEdit' },
      'Can I open this item in TextEdit? Review the full path and choose Allow on screen.',
    ],
    [
      'Open mailto:fixture@example.test?subject=a&body=' + 'fixture%20words'.repeat(12) + '?',
      { action: 'open', kind: 'link', target: 'mailto:fixture@example.test?subject=a&body=' + 'fixture%20words'.repeat(12) },
      'Can I open this email draft? Review the recipient and full link and choose Allow on screen.',
    ],
    [
      'Fetch these pages:\n- https://one.example.test\n- https://two.example.test?',
      null,
      'Can I fetch these pages? Review the full details and confirm on screen.',
    ],
  ]) {
    const playback = [], approvals = [], clock = fakeClock();
    const check = trackAsk({
      id: 'review', route: 'panel', question, approvalTarget, choices: true, ...clock,
      voice: { progress: (line, kind) => { playback.push([line, kind]); return 'playing'; } },
      resolve: (answer) => approvals.push(answer),
    });
    assert.equal(check.question, question);
    assert.deepEqual(playback, [[announcement, 'progress']]);
    assert.equal(spokenText(playback[0][0]), announcement, 'the Mac backend hears the same sentence');
    assert.equal(check.mark, null);
    check.played(100);
    assert.equal(askForTake([['review', { a: check }]], { text: 'yes', takeAt: 200 }), null);
    assert.equal(check.answer('yes', 'voice'), false, 'direct voice path also refuses');
    assert.deepEqual(approvals, []);
    assert.equal(check.answer('yes'), true, 'the existing visual Allow can answer it');
    assert.deepEqual(approvals, ['yes']);
    assert.equal(clock.pending, 0);
  }
  assert.equal(spokenText(spokenQuestion('Open /tmp/fixture/Report_[draft]_2026.txt in TextEdit?', {
    action: 'open', kind: 'path', target: '/tmp/fixture/Report_[draft]_2026.txt', app: 'TextEdit',
  })), 'Can I open /tmp/fixture/Report underscore left bracket draft right bracket underscore 2026.txt in TextEdit? Say yes or no.');
  assert.equal(spokenQuestion('Open https://example.com/help in Safari?', { action: 'open', kind: 'link', target: 'https://example.com/help', app: 'Safari' }),
    'Can I open example.com/help in Safari? Say yes or no.');
  assert.equal(spokenText(spokenQuestion("Open App_[draft] to read its window? It isn't open now.")),
    "Can I open App underscore left bracket draft right bracket to read its window? It isn't open now? Say yes or no.");
  const readableLink = 'https://example.com/annual-accounts-for-the-calendar-year-2026';
  assert.equal(spokenQuestion(`Open ${readableLink}?`, { action: 'open', kind: 'link', target: readableLink }),
    'Can I open example.com/annual-accounts-for-the-calendar-year-2026? Say yes or no.');

  // These real Open and Write calls show their original Allow prompt. Neither fake TTS reads raw encoded
  // destinations, changes literal file names, or allows a local HTML warning to be approved by voice.
  // Use the configured test directory. macOS's default can be inside the Open guard's system tree.
  const temp = realpathSync(os.tmpdir());
  const fixtureTemp = process.platform === 'darwin' && /^\/private\/var(?:\/|$)/.test(temp) ? '/private/tmp' : temp;
  const directory = mkdtempSync(path.join(fixtureTemp, 'hydra-confirmation-fixture-'));
  try {
    const root = realpathSync(directory);
    const link = 'https://example.test/share?view=grid&item=blue%20widget';
    const mail = 'mailto:fixture@example.test?subject=a&body=fixture%20words';
    const html = path.join(root, 'chart.html');
    writeFileSync(html, '<p>Fixture</p>');
    const file = path.join(root, 'Report_[draft]_2026.txt');
    const oldFile = path.join(root, 'Existing_[draft]_2026.txt');
    writeFileSync(oldFile, 'original');
    const fixtures = [
      ['open', { target: link, app: 'Safari' }, `Open ${link} in Safari?`, false,
        'Can I open this link on example.test in Safari? Review the full address and choose Allow on screen.'],
      ['open', { target: mail }, `Open ${mail}?`, false,
        'Can I open this email draft? Review the recipient and full link and choose Allow on screen.'],
      ['open', { target: html }, `Open ${html}? A page like that can run script when it opens.`, false,
        `Can I open ${html}? Review the full details and choose Allow on screen.`],
      ['write_file', { path: file, content: 'fixture' }, `Create ${file}?`, true,
        `Can I create ${root}/Report underscore left bracket draft right bracket underscore 2026.txt? Say yes or no.`],
      ['write_file', { path: oldFile, content: 'fixture' }, `Overwrite ${oldFile}?`, true,
        `Can I overwrite ${root}/Existing underscore left bracket draft right bracket underscore 2026.txt? Say yes or no.`],
    ];
    for (const provider of ['voicestudio', 'fish']) {
      const heard = [];
      class LocalVoice extends SystemVoice {
        async render(text) { heard.push(text); return null; }
      }
      class CloudVoice {
        open() { return this; }
        say(text) { heard.push(text); }
        end() {}
        abort() {}
      }
      const speaker = createSpeaker({
        emit: () => {}, LocalVoiceImpl: LocalVoice, FishVoiceImpl: CloudVoice, beatPhrases: [], bundled: () => null,
        localStatus: async () => ({ ok: true }), account: async () => ({ ok: true, credit: 1 }),
      });
      const approved = [];
      speaker.setProvider(provider);
      if (provider === 'fish') await speaker.setKey('fixture-no-network');
      for (const [name, args, question, allowsVoice, sentence] of fixtures) {
        const voice = speaker.start();
        const { tools } = createTools({
          allowActions: () => true, ui: () => {}, ask: async (opts) => {
            assert.equal(opts.placeholder, question, 'all details are still shown on screen');
            assert.deepEqual(opts.choices, ['Allow', "Don't allow"]);
            return new Promise((resolve) => {
              const ask = trackAsk({
                id: 'tool', route: 'panel', question: opts.placeholder, approvalTarget: opts.approvalTarget, choices: true, voice,
                resolve: (decision) => { approved.push(decision); resolve('no'); }, // the fixture never opens or edits anything
              });
              assert.equal(ask.voiced, allowsVoice);
              const yes = ask.answer('yes', 'voice');
              assert.equal(yes, allowsVoice);
              if (!yes) ask.answer('no');
            });
          },
        });
        await assert.rejects(() => tools.find((tool) => tool.name === name).execute(args), /said no/);
        assert.equal(heard.at(-1), sentence, provider);
        voice.abort();
      }
      assert.deepEqual(approved, ['no', 'no', 'no', 'yes', 'yes']);
      speaker.stopWarm();
    }
    assert.equal(existsSync(file), false);
    assert.equal(readFileSync(oldFile, 'utf8'), 'original');
  } finally {
    rmSync(directory, { recursive: true });
  }

  // A voice-turn ask: logged, said, then given up after 60 s, said too, closed and answered no.
  const c = fakeClock(), logs = [], said = [];
  let closed = 0, got;
  const voice = { progress: (l, k) => { said.push([l, k]); return k === 'ask' ? 'q1' : true; } };
  const a = trackAsk({ id: 'a1', route: 'panel', question: 'Open https://ui.elevenlabs.io/?', choices: true, voice, log: (k, d) => logs.push([k, d]), resolve: (v) => { got = v; }, close: () => closed++, ...c });
  assert.deepEqual(logs[0], ['ask', { id: 'a1', route: 'panel', yesno: true, spoken: true }], 'logged when shown');
  assert.deepEqual(said, [['Can I open ui.elevenlabs.io? Say yes or no.', 'ask']], 'said in Hydra\'s voice');
  assert.equal(a.voiced, true);
  c.advance(ASK_DEADLINE_MS - 1); assert.equal(got, undefined, 'waits a minute');
  c.advance(1);
  assert.equal(got, null, 'then the tool gets a no');
  assert.equal(closed, 1, 'and it closes on screen');
  assert.deepEqual(said.at(-1), ["I didn't hear a yes, so I skipped opening it.", undefined], 'said aloud (a plain line), never a silent wait');
  assert.deepEqual(logs.at(-1), ['ask_done', { id: 'a1', route: 'panel', answer: 'expired', ms: ASK_DEADLINE_MS }]);
  assert.equal(a.answer('yes'), false, 'answered once');

  // A spoken yes answers it; the screen's answers are logged without the typed words.
  const l2 = [];
  let v2;
  const b = trackAsk({ id: 'a2', route: 'overlay', question: 'Open Mail?', choices: true, voice, log: (k, d) => l2.push([k, d]), resolve: (v) => { v2 = v; }, ...c });
  c.advance(3000);
  assert.equal(b.answer('yes', 'voice'), true);
  assert.equal(v2, 'yes');
  assert.deepEqual(l2.at(-1), ['ask_done', { id: 'a2', route: 'overlay', answer: 'yes', ms: 3000, by: 'voice' }]);
  c.advance(ASK_DEADLINE_MS * 2); assert.equal(c.pending, 0, 'the deadline is gone once answered');
  const l3 = [];
  const typed = trackAsk({ id: 'a3', route: 'overlay', question: 'Paste the code', log: (k, d) => l3.push([k, d]), resolve: () => {}, ...c });
  assert.equal(c.pending, 0, 'a typed ask has no deadline (a sign-in code can take a while)');
  typed.answer('code#secret');
  assert.equal(l3.at(-1)[1].answer, 'typed'); assert.doesNotMatch(JSON.stringify(l3), /secret/, 'never the typed words');
  const before = said.length;
  const d = trackAsk({ id: 'a4', route: 'panel', question: 'Open Mail?', choices: true, voice: null, log: () => {}, resolve: () => {}, ...c });
  c.advance(ASK_DEADLINE_MS);
  assert.equal(d.voiced, false); assert.equal(said.length, before, 'not a voice turn: nothing said, but it still ends');
  assert.equal(d.open, false);

  // The deadline frees the one-at-a-time queue, so a later yes/no is shown (it never blocks behind a lost one).
  const c2 = fakeClock(), shown = [];
  const ask = oneYesNoAtATime((opts) => new Promise((resolve) => { shown.push(opts.placeholder); trackAsk({ id: opts.placeholder, route: 'panel', question: opts.placeholder, choices: true, resolve, ...c2 }); }));
  const first = ask({ placeholder: 'Open Aside?', choices: ['Allow', "Don't allow"] });
  const second = ask({ placeholder: 'Search the web?', choices: ['Allow', "Don't allow"] });
  await new Promise((r) => setTimeout(r, 0));
  assert.deepEqual(shown, ['Open Aside?']);
  c2.advance(ASK_DEADLINE_MS);
  assert.equal(await first, null);
  await new Promise((r) => setTimeout(r, 0));
  assert.deepEqual(shown, ['Open Aside?', 'Search the web?'], 'the next ask shows');
  c2.advance(ASK_DEADLINE_MS); assert.equal(await second, null);

  // Wiring: every local ask goes through trackAsk; a spoken yes or no reaches the ask Hydra said, not the turn.
  assert.match(side, /const a = trackAsk\(\{ id, route, question: opts\.prompt \|\| opts\.placeholder, approvalTarget, choices: !!opts\.choices, voice, log: logLine,/);
  assert.match(side, /const voice = opts\.choices && !onboarding && busy && turnVoice && !voiceMuted \? turnVoice : null;/, 'said only in a voice turn');
  const spoken = side.match(/^async function onSpoken\([\s\S]*?^\}/m)?.[0];
  assert.ok(spoken, 'the sidecar has a spoken take handler');
  assert.match(spoken, /const binding = MAC \? voiceApproval\.read\(nativeApproval\) : approval;\n  const asked = askForTake\(yesNoOpen, \{ text, takeAt: MAC \? Number\.MAX_SAFE_INTEGER : capturedAt, binding \}\);/, 'a spoken answer uses the approval bound when the take started');
  assert.match(spoken, /if \(MAC && !asked && couldAnswerApproval && isStandaloneApprovalAnswer\(text\)\) \{\n    addOnTake = false;\n    return discardVoiceArea\(area\);\n  \}[\s\S]*?if \(asked\) \{[^\n]*w\.a\.answer\(said === 'yes' \? 'yes' : null, 'voice'\); return; \}\n  if \(addOnTake\)/, 'drop stale standalone answers and resolve the bound yes or no before the add-on');
  assert.match(side, /waiting: \(\) => yesNoOpen\.size > 0/, 'no progress line over an ask');
  assert.match(panel, /if \(askNow\) \{ askHeld = askNow\.m; closeAsk\(askNow\.id, false\); \}/, 'the panel losing focus never answers no');
}

// ---- C4: idle sleep never comes while a turn or an ask is open; the 5 minutes count from its end.
{
  const c = fakeClock();
  const state = { busy: true, queued: 0, localChatTurn: null, pending: new Map() };
  const working = runInNewContext(workingSource, state);
  const changes = [];
  const p = createPower({ ...c, working, onChange: (x) => changes.push(x) });
  c.advance(6 * 60_000);
  assert.equal(p.asleep, false, 'a 6 minute turn: still awake');
  state.busy = false;
  state.pending.set('approval', true);
  assert.equal(working(), true, 'a pending ask counts as working');
  state.pending.clear();
  state.localChatTurn = { active: true };
  assert.equal(working(), true, 'active local Chat counts as working');
  state.localChatTurn = null;
  p.busy(); // as the queue draining and an answered ask do in sidekick.mjs
  c.advance(SLEEP_AFTER_MS - 2000);
  assert.equal(p.asleep, false, 'the 5 minutes count from the end of the turn');
  c.advance(4000);
  assert.equal(p.asleep, true);
  assert.deepEqual(changes, [{ asleep: true, why: 'idle' }]);
  p.stop();
}

// ---- C5: the sleep word is exact while a turn runs, and what was heard is logged.
{
  assert.equal(heardSleepWord('sleep least', 'Sleep beast', { strict: true }), false, 'a near miss never ends the work');
  assert.equal(heardSleepWord('Sleep beast.', 'Sleep beast', { strict: true }), true, 'the exact words do');
  assert.equal(heardSleepWord('sleep least', 'Sleep beast'), true, 'awake and idle it stays forgiving');
  assert.equal(heardSleepWord('good night Hydra', 'Goodnight Hydra', { strict: true }), true, 'a word heard as two is still exact');
  assert.match(side, /heardSleepWord\(text, sleepWordNow\(\), \{ strict: busy \}\)\) \{ logLine\('sleep_word', \{ heard: text\.slice\(0, 120\), strict: busy \}\);/);
}

// ---- Every turn that ends without an answer says why.
{
  assert.deepEqual(endNote({ how: 'end', answered: true, voice: true }), { line: '', spoken: false }, 'it answered: nothing more');
  assert.deepEqual(endNote({ how: 'end', voice: true }), { line: "I didn't get an answer back that time. Ask me again?", spoken: true });
  assert.equal(endNote({ how: 'max_turns', voice: false }).spoken, false, 'shown always, said only in a voice turn');
  assert.match(endNote({ how: 'max_turns' }).line, /ran out of steps/);
  assert.deepEqual(endNote({ how: 'stall', message: 'Claude stopped answering.', voice: true }), { line: 'Claude stopped answering.', spoken: true });
  assert.deepEqual(endNote({ how: 'error', message: 'No connection.', voice: true }), { line: 'No connection.', spoken: true });
  assert.deepEqual(endNote({ how: 'stop', voice: true }), { line: 'Okay, stopping.', spoken: false }, 'Stop is silence');
  assert.deepEqual(endNote({ how: 'sleep', voice: true }), { line: "I stopped that because I'm going to sleep.", spoken: false }, 'so is sleep, but it is shown');
  assert.equal(endNote({ how: 'stop', answered: true }).line, 'Okay, stopping.', 'a stop always says so');
  assert.match(side, /else if \(e\.type === 'max_turns'\) hitMax = true;/, 'the step limit is noticed');
  assert.match(side, /if \(ending\.line && !cutOff\) \{[^\n]*reply\.push\(n\);/, 'said in the reply when the voice is live');
  assert.doesNotMatch(side, /!\(controller\.signal\.aborted && quiet\)\) \{\n\s+const c = new CueFilter\(\);/, 'a quiet stop is no longer left out of the thread');
}

// The prompt finalizer feeds the real local relay sender. A stopped or failed reply still has
// its text and ending in the paired thread, with no identity that could reveal an unfinished file.
{
  const saveReplySource = side.match(/^  const saveReply = \(signal\) => \{[\s\S]*?^  \};/m)?.[0];
  const finalizerSource = side.match(/^    if \(!replySaveStarted && !pairingSignal\.aborted .*\) \{\n      saveReply\(\);\n    \}/m)?.[0];
  assert.ok(saveReplySource && finalizerSource, 'the guarded prompt finalizer sends the local reply');
  const turnId = randomUUID(), threadId = randomUUID(), recreatedThreadId = randomUUID(), fileId = randomUUID();
  const pairBinding = 'fixture-pair';
  const cases = [
    { title: 'successful file reply', endLine: '', hasTurnId: true, saved: true },
    { title: 'recreated thread', endLine: '', hasTurnId: true, recreated: true, saved: true },
    { title: 'pair changed during file response', endLine: '', hasTurnId: true, pairChanged: true },
    { title: 'unavailable file reply', endLine: '', hasTurnId: true, unavailable: true },
    { title: 'stopped reply', endLine: 'Okay, stopping.', aborted: true },
    { title: 'failed reply', endLine: 'No connection.', failed: true },
  ];
  for (const fixture of cases) {
    const posted = [], saved = [];
    let pending, currentPair = pairBinding;
    const returnedThreadId = fixture.recreated ? recreatedThreadId : threadId;
    const sync = createLocalSync({
      pairing: () => currentPair,
      now: () => 0,
      retry: [],
      api: { async req(url, { signal, ...options }) {
        assert.ok(signal instanceof AbortSignal && !signal.aborted, 'the relay request carries a live deadline');
        posted.push({ url, ...options });
        if (fixture.unavailable) return Response.json({ error: 'reply_unavailable' }, { status: 503 });
        if (fixture.recreated && options.body.threadId) return Response.json({ error: 'not_found' }, { status: 404 });
        if (fixture.pairChanged) currentPair = 'next-fixture-pair';
        return Response.json({
          threadId: returnedThreadId,
          ...(options.body.turnId && { attachments: [{ id: fileId, threadId: returnedThreadId }] }),
        });
      } },
      onArtifacts: (receipt) => saved.push(receipt),
    });
    sync.rememberThread(threadId, pairBinding);
    runInNewContext([saveReplySource, finalizerSource].join("\n"), {
      replySaveStarted: false, goesOnAfter: () => false, history: null, session: null, request: null,
      CueFilter, stripEmotes,
      pairingSignal: { aborted: false }, drawPair: pairBinding, notePairing: () => currentPair,
      turnWords: 'Save the draft', lastReply: 'Draft text.', endLine: fixture.endLine, retryNext: false,
      completedArtifactTurnId: turnId, lastFailed: fixture.failed === true,
      controller: { signal: { aborted: fixture.aborted === true } },
      localSync: { record: (reply) => {
        assert.equal(reply.pairBinding, pairBinding, `${fixture.title}: explicit producer pairing`);
        return (pending = sync.record(reply));
      } },
    });
    assert.ok(pending, fixture.title);
    await pending;
    const reply = {
      user: 'Save the draft', assistant: ['Draft text.', fixture.endLine].filter(Boolean).join('\n'),
      ...(fixture.hasTurnId && { turnId }), at: '1970-01-01T00:00:00.000Z',
    };
    const request = { url: '/api/agent/relay/local', method: 'POST', timeout: 20_000, pairBinding };
    const expectedPosts = [{ ...request, body: { ...reply, threadId } }];
    if (fixture.recreated) expectedPosts.push({ ...request, body: reply });
    assert.deepEqual(posted, expectedPosts, fixture.title);
    assert.deepEqual(saved, fixture.saved ? [{ turnId, threadId: returnedThreadId }] : [], fixture.title);
  }
}

console.log('build 4 E1 (turn flow): ok');
