import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';
import { keepListening } from '../speech.mjs';
import * as voiceTurn from '../voiceturn.mjs';
import * as powerModule from '../power.mjs';
import { addOnTo, afterHeld, askForTake, bindAskForTake, createEarlyFront, trackAsk, createVoiceApprovalScope, createVoiceFloor, createVoicedLines, spokenAnswer, voiceInstruction, isStandaloneApprovalAnswer } from '../voiceturn.mjs';
import { createChatVoice } from '../chatvoice.mjs';
import { createTurnState } from '../turnstate.mjs';
import { createLiveBook } from '../live-book.mjs';
import { createChanging } from '../changing.mjs';
import { KEPT_HERE, STOPPED_HERE, createSplitSecrets, createTakenOut, secretSaid, withoutSaid } from '../leaves-mac.mjs';

function fakeClock() {
  let now = 0;
  const timers = new Set();
  return {
    now: () => now,
    setTimer(fn, ms) { const timer = { fn, at: now + ms }; timers.add(timer); return timer; },
    clearTimer: (timer) => timers.delete(timer),
    advance(ms) {
      const end = now + ms;
      for (;;) {
        const next = [...timers].filter((timer) => timer.at <= end).sort((a, b) => a.at - b.at)[0];
        if (!next) break;
        now = next.at;
        timers.delete(next);
        next.fn();
      }
      now = end;
    },
  };
}

test('a web wake stays awake for a 40-second take and after it ends empty', () => {
  const clock = fakeClock();
  let taking = true;
  const power = powerModule.createPower({ ...clock, taking: () => taking });
  power.sleep();
  power.wake('web');
  clock.advance(40_000);
  assert.equal(power.asleep, false, 'still awake while listening');
  taking = false;
  power.takeEnded();
  assert.equal(power.asleep, false, 'still awake after an empty tap take');
  clock.advance(12_000);
  assert.equal(power.asleep, false, 'no confirmation timer remains');
});

test('an empty clap take and a phrase wake with no take go back to sleep', () => {
  const clock = fakeClock();
  const changes = [];
  const power = powerModule.createPower({ ...clock, onChange: (change) => changes.push(change) });
  power.sleep();
  power.wake('clap');
  power.takeEnded();
  assert.deepEqual(changes.at(-1), { asleep: true, why: 'unconfirmed' });
  power.wake('phrase');
  clock.advance(11_999);
  assert.equal(power.asleep, false);
  clock.advance(1);
  assert.deepEqual(changes.at(-1), { asleep: true, why: 'unconfirmed' });
});

test('a late hands-free wake cannot make a tap wake provisional', () => {
  const clock = fakeClock();
  const power = powerModule.createPower(clock);
  power.sleep();
  power.wake('web');
  assert.equal(power.wake('clap'), false);
  clock.advance(12_000);
  power.takeEnded();
  assert.equal(power.asleep, false);
});

// Run the sidecar's power callback and voice handler with the shell's message shapes and no app or microphone.
const sidekick = readFileSync(new URL('../sidekick.mjs', import.meta.url), 'utf8');
const powerSource = sidekick.match(/^let [^\n]*pendingWake = null,[\s\S]*?^const power = createPower\(\{[\s\S]*?^\}\);/m)[0];
const voiceSource = sidekick.match(/^const micPick = [^\n]*\n([\s\S]*?^function onVoice\(m\) \{[\s\S]*?^\})/m)[1];
const spokenSource = ['onSpoken', 'routeSpoken'].map((name) => sidekick.match(new RegExp(`^async function ${name}\\([\\s\\S]*?^\\}`, 'm'))[0]).join('\n');
const addOnSource = ["leaveOut", "stopForHeld", "judge", "addOn"].map((name) => sidekick.match(new RegExp(`^function ${name}\\([\\s\\S]*?^\\}`, "m"))[0]).join("\n");
const voiceInputSource = sidekick.match(/^const voiceInputEnabled = [^\n]+/m)?.[0] ?? '';
const recoverSource = sidekick.match(/^function recoverVoice\([\s\S]*?^\}/m)[0];
const stopMenu = sidekick.match(/^  else if \(id === 'stop'\) \{[\s\S]*?^  \}/m)?.[0] ?? '';
const sleepWordSource = sidekick.match(/^const sleepWordNow = [^\n]+/m)[0];
const voiceConfigSource = sidekick.match(/^let voiceConfigSent = [^\n]*\n[\s\S]*?^const voiceConfig = \(\) => \{[\s\S]*?^\};/m)[0];
const wakeSource = readFileSync(new URL('../voiceturn.mjs', import.meta.url), 'utf8').match(/^export (function wakeActions\(why\) \{[\s\S]*?^\})/m)[1];
const wakeRoutes = sidekick.match(/^  else if \(m\.type === 'agent_power'\)[\s\S]*?^  else if \(m\.type === 'orb_listen'\) tapToTalk\(m\.from\);/m)[0];
const tapToTalk = sidekick.match(/^function tapToTalk\(where\) \{[\s\S]*?^\}/m)[0];
const autoRoute = sidekick.match(/^  else if \(m\.type === 'auto_listen'\) \{[\s\S]*?^  \}/m)[0];
const scheduleFollowUp = sidekick.match(/^    const follow = !stalled[\s\S]*?^    autoTurn = [^\n]*/m)[0];
const localChatSource = sidekick.match(/^function onLocalChat\(m\) \{[\s\S]*?^\}/m)[0];
const panelWake = sidekick.match(/^  else if \(id === 'power:wake'\) [^\n]*/m)[0];
const cancelRoute = sidekick.match(/^  else if \(m\.type === 'listen_cancel'\)[\s\S]*?\} \/\/ Esc while the mic is on/m)[0];

function sidecar({ busy = false, holdReply = false, wakeCueDelay = 0, realSpoken = false, mac = false, launched = false } = {}) {
  const clock = fakeClock();
  const said = [], logged = [], sent = [], spoken = [], hushed = [], refreshed = [], speechActions = [], additions = [], requests = [];
  const noop = () => {};
  const config = { voice: true };
  const state = {
    ...powerModule,
    createPower: (options) => powerModule.createPower({ ...options, ...clock }),
    Date: { now: clock.now }, setTimeout: clock.setTimer, clearTimeout: clock.clearTimer,
    config, HOME: "/fixture", hands: async () => null, createEarlyFront, hostedLiveModel: () => false, localTurnLife: new AbortController(), voiceFloor: createVoiceFloor(), voiceInstruction, chatVoice: null, notificationPull: null, vpsNativeInput: null,
    voiceApproval: createVoiceApprovalScope({ token: () => 'approval-' + sent.length, send: (token) => sent.push({ nativeApproval: token }) }),
    agentSettings: { current: {} }, servedNow: (field) => Object.hasOwn(state.agentSettings.current, field),
    VOICE_OK: true, HANDS_OK: false, MAC: mac, NEEDS_MODEL: false, viewGate: { owner: () => false, stop: noop, foregroundSignal: () => new AbortController().signal },
    voiceReady: () => true, speechLangId: () => 'auto', phraseListening: () => false, phraseOn: () => false, wakePhraseNow: () => 'Hey Hydra',
    clapTalkOn: () => false, pointEarlyOn: () => true, bargeOn: () => false, clapSensitivity: () => 0.5, notchMode: () => 'off',
    busy, queued: 0, voiceBusy: false, voiceHelperUp: true, saidPending: false, emptyTake: false, addOnTake: false,
    voicePairing: null, voiceResetPending: null, voiceTakeEpoch: 0, pairOf: (pair) => pair, keyDoor: { shut: [], asking: false, retry: async () => {}, opened() {} }, notePairing: () => null, pairingLife: new AbortController(),
    pendingLocalStop: null, pending: new Map(), yesNoOpen: new Map(), approvalOpen: 0, askTake: null, takeVia: null, cutTake: false, snap: null,
    clapCalibrating: false, trayClapMeter: false, desktopClapMeter: false, bargeUnavailable: false,
    autoTurn: null, autoListenOn: () => !!config.autoListen, snoozeListenOn: () => !!config.snoozeListen,
    listenSecs: () => 8, hydraRevoked: false, onboarding: false, intro: null, langInfo: null, voiceOnOverlay: false, stopRevision: 0, voiceMuted: false,
    localChatTurn: null, localChatTimer: null, modelWait: null, controller: null, foldWait: null, barAsk: null, ink: { stop: noop },
    cancelLocalTurns: noop, endIntro: noop, configToSave: () => config, writeJson: async () => {}, CONFIG_PATH: '',
    panelNote: noop, randomUUID: () => 'reset-old-process', volumeNow: () => 100, via: 'menu',
    resumedAt: -Infinity, talkHowLong: () => 'Try again', VOICE_ON: () => false,
    whileBusy: ({ busy }) => busy ? 'add_on' : 'new', overReply: () => holdReply ? 'hold' : 'stop',
    afterHeld, spokenAnswer, KEPT_HERE, secretSaid, splitSecrets: createSplitSecrets(), takenOut: createTakenOut(), takeOutLater: [], restartWithout: false, changing: createChanging(), STOPPED_HERE, withoutSaid, voicedLines: createVoicedLines({ now: clock.now }), heardTrack: { playing: false, said: () => '', finished: noop },
    createBattery: () => null, heldCounts: {}, brainSystem: () => '', userName: 'Sam', createVoiceBrain: () => null, createVoiceHydra: () => null, localHydraTools: null, createGeminiLive: () => ({ hearing: false, typedAt: 0, had: () => false, rest: noop, hush: noop, discard: noop, micOff: noop, close: noop }), googleHears: () => false, googleCould: () => false, liveUp: () => false, saveConfig: noop, justListening: voiceTurn.justListening, saveOver: async () => {}, readNewest: async () => null, keyDoor: { shut: [], load: async () => {}, opened: noop }, deleteAll: async () => {}, lastReply: '', turnActed: false, hasWords: () => false, THINKING: ['minimal'], secrets: null, liveKey: null, brainRoutes: async () => [], brainContext: async () => '', createVoiceTools: () => [], createScreenWatch: () => null, voiceLimits: null,
    resumeCut: () => { state.cutTake = false; state.resumedAt = clock.now(); },
    say: (line) => said.push(line), logLine: (kind, meta) => logged.push([kind, { ...meta }]), turnTrace: { begin() {}, mark() {} }, voiceBrain: null, screenWatch: null,
    send: (message) => {
      sent.push({ ...message });
      if (wakeCueDelay && message.type === 'cue' && message.name === 'wake') clock.advance(wakeCueDelay);
    },
    onSpoken: (words) => { power.talked(); spoken.push(words); },
    addOnTo, askForTake, bindAskForTake, isStandaloneApprovalAnswer, isEcho: voiceTurn.isEcho, repeatedAsk: voiceTurn.repeatedAsk,
    syncVoiceApproval: () => state.voiceApproval.update(bindAskForTake(state.yesNoOpen, clock.now())), turnWords: 'previous request', turnIntent: 'previous request', requestPair: null,
    agent: { addInput: (value) => { additions.push(value); return true; } },
    enqueue: (value) => { requests.push(value); }, takeSnap: () => null,
    asksAsleep: noop, interruptQuietly: noop, nativeNow: noop, ui: noop, menu: noop, pushWeb: noop, refreshHydraTools: noop, warmLocalPick: noop,
    stir: () => refreshed.push(['stir', state.voiceBusy]), pendingNow: () => refreshed.push(['pendingNow', state.voiceBusy]),
    namedInterruptedVoices: new WeakSet(), turnVoice: {}, saidCap: null, pendingVoice: {},
    turnProgress: { stop: () => speechActions.push('progress'), resume: noop }, noteInterrupted: () => speechActions.push('note'),
    speech: { playbackId: null, stopScope: null, stop(scope) { this.stopScope = scope; this.playbackId = null; speechActions.push('stop'); } }, warmUp: noop, hush: (on) => hushed.push(on), whereNow: noop, micPick: noop, askArm: noop,
    problem: () => ({ text: 'Recognition failed' }),
    createLiveBook, bookFile: () => ({ load: () => null, save() {} }), path, DATA_DIR: '',
  };
  state.voiceState = createTurnState({ publish: noop, recover: (what, was) => state.recoverVoice(what, was), now: clock.now, setTimer: clock.setTimer, clearTimer: clock.clearTimer });
  if (!launched) state.voiceState.send('wake');
  const routeSource = `${tapToTalk}\nfunction route(m) { if (false) {}\n${autoRoute}\n${wakeRoutes}\n${cancelRoute}\n}`;
  const menuSource = `function menuAction(id) { if (false) {}\n${panelWake}\n${stopMenu}\n}`;
  const { power, onVoice, onLocalChat, route, menuAction, voiceConfig, setDeafened, setMuted } = runInNewContext(
    `${wakeSource}\n${voiceInputSource}\n${powerSource}\n${sleepWordSource}\n${voiceConfigSource}\n${voiceSource}\n${recoverSource}\nthis.recoverVoice = recoverVoice;\n${realSpoken ? spokenSource + addOnSource : ""}\n${localChatSource}\n${routeSource}\n${menuSource}\n({ power, onVoice, onLocalChat, route, menuAction, voiceConfig,
      setDeafened: typeof setVoiceDeafened === 'function' ? setVoiceDeafened : null,
      setMuted: typeof setVoiceMuted === 'function' ? setVoiceMuted : null });`, state);
  const voiceState = (state, mode = 'handsfree') => onVoice({
    type: 'voice_state', state, mode: state === 'listening' ? mode : null, ask: state === 'listening' ? false : null,
  });
  const nothingHeard = () => onVoice({ type: 'voice_error', code: 'nothing_heard', spoke: false });
  const silentCancel = () => onVoice({ type: 'voice_state', state: 'idle', mode: null, ask: null, cancelled: true });
  const finishEmpty = (via) => {
    voiceState('processing');
    voiceState('idle');
    if (via !== 'wake') nothingHeard();
  };
  const finishWords = (text) => {
    voiceState('processing');
    onVoice({ type: 'voice', text, area: null, ms: 300, via: 'recognizer' });
    voiceState('idle');
  };
  if (!launched) power.sleep();
  sent.length = 0;
  speechActions.length = 0;
  return { clock, power, onLocalChat, route, menuAction, voiceConfig, setDeafened, setMuted, onVoice, voiceState, silentCancel, finishEmpty, finishWords, said, logged, sent, spoken, state, hushed, refreshed, speechActions, additions, requests };
}

function conversation() {
  const r = sidecar({ realSpoken: true, mac: true });
  r.state.config.autoListen = true;
  r.state.phraseOn = () => true;
  r.route({ type: 'agent_power', on: true, from: 'phrase' });
  r.voiceState('listening', 'wake');
  r.finishWords('Open the calendar');
  const reply = (turn, lastReply = 'Done.', byVoice = true) => runInNewContext(
    '(() => {' + scheduleFollowUp + '; return listen; })()',
    Object.assign(r.state, { turn, lastReply, byVoice, listenDuringTurn: byVoice && r.state.phraseOn() && !r.state.langInfo?.online, keepListening, voice: null, controller: new AbortController(),
      stalled: false, interruptedAfter: '', voiceInterrupted: () => false, listenAfter: false, answered: true,
      how: 'end', followEpoch: r.state.voiceTakeEpoch }));
  return { ...r, reply };
}

test('an attached Mac waits for playback then takes the next command without a wake word, even after a tool-only turn', () => {
  const r = conversation();
  const host = readFileSync(new URL('../../../roamies/host.js', import.meta.url), 'utf8');
  const voiceOut = readFileSync(new URL('../../../roamies/voice-out.js', import.meta.url), 'utf8');
  const intervals = new Set(), Roamie = { orbAttached: true };
  const ctx = { Roamie, window: { Roamie }, getAgent: () => ({ typing: () => false, working: () => {} }),
    ask: null, Date: { now: r.clock.now }, send: r.route, setInterval: (f) => intervals.add(f) && f,
    clearInterval: (f) => intervals.delete(f), responding: false, toolsRan: false, agentish: false, research: false,
    waveTurn: false, endTalk() {}, notchOn: () => false };
  runInNewContext(voiceOut, ctx);
  Roamie.voiceOut.setNative(true);
  const done = runInNewContext(host.slice(host.indexOf('  let autoListen ='), host.indexOf('  async function playTools')) +
    host.match(/^  function agentEvent\(e\) \{[\s\S]*?^  \}/m)[0] + '\nagentEvent', ctx);
  for (const turn of [1, 2]) {
    const listen = r.reply(turn, turn === 1 ? 'Done.' : '');
    assert.equal(listen?.turn, turn);
    const speech = 'speech-' + turn;
    done({ type: 'done', listen: { ...listen, speech }, speech });
    const tick = () => { r.clock.advance(500); for (const f of intervals) f(); };
    tick(); tick();
    const listens = () => r.sent.filter((m) => m.type === 'listen');
    assert.equal(listens().length, turn - 1);
    Roamie.voiceOut.handle({ id: speech, end: true });
    tick(); tick();
    r.route({ type: 'auto_listen', turn });
    assert.deepEqual(listens().at(-1), { type: 'listen', wait: 8, via: 'conversation' });
    assert.equal(listens().length, turn);
    const take = 'next-' + turn;
    r.onVoice({ type: 'voice_take_started', take });
    r.onVoice({ type: 'voice_state', state: 'listening', mode: 'handsfree', via: 'conversation', take });
    r.clock.advance(40_000);
    r.onVoice({ type: 'voice', text: 'Next ' + turn, take });
    r.onVoice({ type: 'voice_state', state: 'idle', take });
  }
  assert.deepEqual(r.requests, ['Open the calendar', 'Next 1', 'Next 2']);
  assert.equal(r.reply(3, 'Typed', false), null);
});

test('typed chat takes the microphone back from an open follow-up without sending its late words', () => {
  const r = conversation();
  r.reply(1);
  r.route({ type: 'auto_listen', turn: 1 });
  r.onVoice({ type: 'voice_take_started', take: 'old' });
  r.onVoice({ type: 'voice_state', state: 'listening', mode: 'handsfree', via: 'conversation', take: 'old' });
  r.onLocalChat({ active: true, id: 1 });
  assert.deepEqual(r.sent.at(-1), { type: 'chat_listen_cancel', take: 'old' });
  r.onVoice({ type: 'voice', text: 'Late words', take: 'old' });
  assert.deepEqual(r.requests, ['Open the calendar']);
});

test('online speech or wake switched off keeps the original bounded auto-listen', () => {
  for (const reason of ['online', 'wake']) {
    const r = conversation();
    if (reason === 'online') r.state.langInfo = { online: true };
    else r.state.phraseOn = () => false;
    r.reply(1);
    r.route({ type: 'auto_listen', turn: 1 });
    assert.deepEqual(r.sent.at(-1), { type: 'listen', wait: 8 });
  }
});

test('an approval arriving before capture cancels an ordinary conversation take', () => {
  const r = conversation();
  r.reply(1);
  r.route({ type: 'auto_listen', turn: 1 });
  r.onVoice({ type: 'voice_take_started', take: 'bound', nativeApproval: 'other' });
  r.onVoice({ type: 'voice_state', state: 'listening', mode: 'handsfree', via: 'conversation', take: 'bound' });
  assert.deepEqual(r.sent.at(-1), { type: 'chat_listen_cancel', take: 'bound' });
  r.onVoice({ type: 'voice', take: 'bound', text: 'Yes' });
  assert.deepEqual(r.requests, ['Open the calendar']);
});

test('a local hands-free activation holds the first take, but never a manual or approval take', () => {
  for (const via of ['phrase', 'clap', 'wake', 'orb', 'keys', 'ask', 'listen', 'chat_speech']) {
    const r = sidecar({ realSpoken: true, mac: true });
    r.state.config.autoListen = true;
    r.state.phraseOn = () => true;
    r.route({ type: 'agent_power', on: true, from: 'phrase' });
    r.onVoice({ type: 'voice_take_started', take: 'first' });
    r.onVoice({ type: 'voice_state', state: 'listening', mode: via === 'phrase' ? 'wake' : 'handsfree', via, ask: via === 'ask', take: 'first' });
    const held = ['phrase', 'clap', 'wake', 'orb'].includes(via);
    assert.equal(r.sent.some(m => m.type === 'continue_take' && m.take === 'first'), held, via);
    if (!held) continue;
    r.clock.advance(2 * powerModule.SLEEP_AFTER_MS);
    assert.equal(r.power.asleep, false);
    r.onVoice({ type: 'voice', take: 'first', text: 'Open Finder' });
    assert.deepEqual(r.requests, ['Open Finder']);
  }
});

function livePast(r, ms) {
  for (let left = ms; left > 0; left -= 1000) { r.clock.advance(Math.min(1000, left)); r.state.voiceState.tick(); }
}
function openCall() {
  const r = conversation();
  r.reply(1);
  r.route({ type: 'auto_listen', turn: 1 });
  r.onVoice({ type: 'voice_take_started', take: 'quiet' });
  r.onVoice({ type: 'voice_state', state: 'listening', mode: 'handsfree', via: 'conversation', take: 'quiet' });
  r.sent.length = 0;
  return r;
}

test('a quiet open call keeps its microphone and hears the next words, past every lost-ending limit', () => {
  for (const ms of [66_000, 5 * 60_000, 3 * powerModule.SLEEP_AFTER_MS]) {
    const r = openCall();
    livePast(r, ms);
    assert.deepEqual(r.logged.filter(([kind]) => kind === 'voice_recovered'), [], String(ms));
    assert.equal(r.sent.some((m) => m.type === 'listen_cancel'), false, String(ms));
    r.onVoice({ type: 'voice', text: 'Next tab', take: 'quiet' });
    r.onVoice({ type: 'voice_state', state: 'idle', take: 'quiet' });
    assert.deepEqual(r.requests, ['Open the calendar', 'Next tab'], String(ms));
  }
});

test('an open call whose words never finish is still recovered, and so is a plain take that hears nothing', () => {
  const r = openCall();
  livePast(r, 120_000);
  r.onVoice({ type: 'voice_partial', text: 'Next', take: 'quiet' });
  livePast(r, 70_000);
  assert.deepEqual(r.logged.filter(([kind]) => kind === 'voice_recovered'), [['voice_recovered', { what: 'take_lost' }]]);
  const plain = sidecar({ realSpoken: true });
  plain.power.wake('tap');
  plain.voiceState('listening');
  livePast(plain, 70_000);
  assert.deepEqual(plain.logged.filter(([kind]) => kind === 'voice_recovered'), [['voice_recovered', { what: 'take_lost' }]]);
});

test('a microphone helper that crashed and came back ends the take it was in', () => {
  const r = openCall();
  r.onVoice({ type: 'voice_ready' });
  assert.equal(r.state.voiceState.state.take, false);
  assert.equal(r.state.voiceBusy, false);
  r.onVoice({ type: 'voice_take_started', take: 'after' });
  r.onVoice({ type: 'voice_state', state: 'listening', mode: 'handsfree', via: 'conversation', take: 'after' });
  livePast(r, 40_000);
  r.onVoice({ type: 'voice', text: 'Next tab', take: 'after' });
  assert.deepEqual(r.requests, ['Open the calendar', 'Next tab']);
});

test('quiet conversation stays active across idle deadlines until explicit sleep', () => {
  const r = conversation();
  r.reply(1);
  r.route({ type: 'auto_listen', turn: 1 });
  r.onVoice({ type: 'voice_take_started', take: 'silent' });
  r.onVoice({ type: 'voice_state', state: 'listening', mode: 'handsfree', via: 'conversation', take: 'silent' });
  livePast(r, 3 * powerModule.SLEEP_AFTER_MS);
  assert.equal(r.power.asleep, false);
  r.route({ type: 'agent_power', on: false, from: 'sleep_word' });
  assert.equal(r.power.asleep, true);
  assert.ok(r.sent.some((m) => m.type === 'listen_cancel'));
  r.onVoice({ type: 'voice', text: 'Late words', take: 'silent' });
  assert.deepEqual(r.requests, ['Open the calendar']);
});

test('a delayed playback completion cannot reopen the mic after control changes or an approval', () => {
  for (const change of ['sleep', 'stop', 'deafen', 'cancel', 'mic', 'revoke', 'restart', 'approval', 'off', 'null']) {
    const r = conversation();
    r.reply(1);
    if (change === 'sleep') { r.power.sleep(); r.power.talked(); }
    if (change === 'stop') r.menuAction('stop');
    if (change === 'deafen') r.setDeafened(true);
    if (change === 'cancel') r.route({ type: 'listen_cancel' });
    if (change === 'mic') r.onVoice({ type: 'voice_error', code: 'recognition' });
    if (change === 'revoke') Object.assign(r.state, { hydraRevoked: true, autoTurn: null }); // as revokePairing leaves it
    if (change === 'restart') r.onVoice({ type: 'voice_ready' });
    if (change === 'approval') r.state.approvalOpen = 1;
    if (change === 'off') { r.state.config.autoListen = false; r.state.config.snoozeListen = true; }
    if (change === 'null') r.state.autoTurn = null;
    r.route({ type: 'auto_listen', turn: change === 'null' ? null : 1 });
    assert.equal(r.sent.filter((m) => m.type === 'listen').length, 0, change);
  }
});

test('voice configuration follows the account sleep word and keeps the Mac fallback', () => {
  const { voiceConfig, state, sent } = sidecar();
  state.config.sleepWord = 'Sleep locally';
  voiceConfig();
  assert.equal(sent.findLast((item) => item.type === 'voice_config').sleepWord, 'Sleep locally');
  state.agentSettings.current.sleepWord = 'Sleep everywhere';
  voiceConfig();
  assert.equal(sent.findLast((item) => item.type === 'voice_config').sleepWord, 'Sleep everywhere');
});

test('Deafen prevents voice worker startup even when voice and wake were enabled', () => {
  const r = sidecar();
  r.state.config.voiceDeafened = true;
  r.voiceConfig();
  assert.equal(r.sent.findLast(({ type }) => type === 'voice_config').enabled, false);
  r.route({ type: 'agent_power', on: true, from: 'phrase' });
  assert.equal(r.power.asleep, true);
  r.route({ type: 'orb_listen', from: 'web' });
  assert.ok(!r.sent.some(({ type }) => type === 'listen'));
});

test('Mute keeps voice input; Stop sleeps until a new phrase; Deafen retires the take through rapid off/on', () => {
  const r = sidecar();
  r.setMuted(true);
  r.route({ type: 'agent_power', on: true, from: 'phrase' });
  assert.equal(r.power.asleep, false);
  r.voiceState('listening', 'wake');
  r.menuAction('stop');
  assert.equal(r.power.asleep, true);
  const reset = r.sent.findLast(({ pairingReset }) => pairingReset).pairingReset;
  r.route({ type: 'agent_power', on: true, from: 'phrase' });
  assert.equal(r.power.asleep, true, 'queued event from the stopped helper');
  r.onVoice({ type: 'voice_take_reset', reset });
  r.onVoice({ type: 'voice_ready' });
  r.route({ type: 'agent_power', on: true, from: 'phrase' });
  assert.equal(r.power.asleep, false, 'the current worker can wake Hydra');

  r.voiceState('listening', 'wake');
  r.setDeafened(true);
  assert.equal(r.sent.findLast(({ type }) => type === 'voice_config').enabled, false);
  assert.equal(r.state.voiceBusy, false);
  assert.equal(r.state.voiceMuted, true);
  r.finishWords('retired voice');
  assert.deepEqual(r.spoken, []);
  r.setDeafened(false);
  assert.equal(r.sent.findLast(({ type }) => type === 'voice_config').enabled, true);
  r.voiceState('listening', 'wake');
  r.finishWords('previous helper');
  assert.deepEqual(r.spoken, [], 'rapid toggle waits for worker retirement');
  r.onVoice({ type: 'voice_take_reset', reset });
  r.onVoice({ type: 'voice_ready' });
  r.voiceState('listening', 'wake');
  r.finishWords('new helper');
  assert.deepEqual(r.spoken, ['new helper']);

  r.setDeafened(true);
  r.state.config.voice = false;
  r.setDeafened(false);
  assert.equal(r.sent.findLast(({ type }) => type === 'voice_config').enabled, false, 'undeafen preserves Voice Off');
});

test('a current named interruption retires speech and autoplay, leaving work and approvals open', () => {
  for (const busy of [false, true]) {
    const r = sidecar({ busy });
    r.power.wake('phrase');
    r.power.talked();
    Object.assign(r.state, { autoTurn: 9, saidPending: true });
    r.state.speech.playbackId = 'active-reply';
    const approval = { a: { voiced: false } };
    r.state.yesNoOpen.set('pending-approval', approval);
    const listening = { type: 'voice_state', state: 'listening', mode: 'handsfree', via: 'barge_name', take: 'new-take', playback: 'active-reply' };
    r.onVoice(listening);
    assert.deepEqual(r.speechActions, [], 'an unbound listening event cannot cut a reply');
    r.onVoice({ type: 'voice_take_started', take: 'new-take' });
    r.onVoice(listening);
    r.onVoice(listening);
    assert.deepEqual(r.speechActions, ['progress', 'note', 'stop']);
    assert.equal(r.state.addOnTake, busy);
    assert.equal(r.state.autoTurn, null);
    assert.equal(r.state.saidPending, false);
    assert.equal(r.state.namedInterruptedVoices.has(r.state.turnVoice), true);
    assert.equal(r.state.yesNoOpen.get('pending-approval'), approval);
    assert.equal(r.state.busy, busy);

    r.onVoice({ type: 'voice_state', state: 'idle', cancelled: true, take: 'new-take' });
    assert.equal(r.state.voiceBusy, false);
    assert.equal(r.state.cutTake, false);
    assert.deepEqual(r.speechActions, ['progress', 'note', 'stop'], 'an empty take never resumes old output');
    assert.deepEqual(r.spoken, []);
    assert.equal(r.state.yesNoOpen.get('pending-approval'), approval);

    r.onVoice({ type: 'voice_take_started', take: 'new-take' });
    r.menuAction('stop');
    const stops = r.speechActions.filter((event) => event === 'stop').length;
    r.onVoice(listening);
    assert.equal(r.state.voiceBusy, false);
    assert.equal(r.speechActions.filter((event) => event === 'stop').length, stops, 'Stop invalidates the queued named event');
  }
});

test('neither scoped trigger can accept words from the successor reply', () => {
  for (const via of ['barge_name', 'barge_clap']) {
    const r = sidecar({ busy: true });
    r.power.wake('phrase');
    r.power.talked();
    r.state.speech.playbackId = 'second-reply';
    r.onVoice({ type: 'voice_take_started', take: 'old-take' });
    r.onVoice({ type: 'voice_state', state: 'listening', mode: 'handsfree', via, take: 'old-take', playback: 'first-reply' });
    r.onVoice({ type: 'voice_partial', text: 'successor reply', take: 'old-take' });
    r.onVoice({ type: 'voice', text: 'successor reply', take: 'old-take' });
    r.onVoice({ type: 'voice_state', state: 'idle', take: 'old-take' });
    assert.deepEqual(r.speechActions, []);
    assert.deepEqual(r.spoken, []);
    assert.deepEqual(r.hushed, [false]);
    assert.equal(r.state.voiceBusy, false);
    assert.equal(r.state.speech.playbackId, 'second-reply');
    assert.equal(r.sent.filter((msg) => msg.type === 'chat_listen_cancel' && msg.take === 'old-take').length, 1);
  }
});

test('a declined clap replacement releases only the hold it inherited from generic barge-in', () => {
  for (const newerTake of [false, true]) {
    const r = sidecar({ busy: true });
    r.power.wake('phrase');
    r.power.talked();
    r.state.speech.playbackId = 'first-reply';
    r.onVoice({ type: 'voice_take_started', take: 'generic-take' });
    r.onVoice({ type: 'voice_state', state: 'listening', via: 'barge', take: 'generic-take' });
    assert.equal(r.state.voiceBusy, true);
    assert.deepEqual(r.hushed, [true]);

    r.state.speech.playbackId = 'successor';
    r.onVoice({ type: 'voice_take_started', take: 'clap-replacement' });
    r.onVoice({ type: 'voice_state', state: 'listening', via: 'barge_clap', take: 'clap-replacement', playback: 'first-reply' });
    r.onVoice({ type: 'voice_state', state: 'idle', take: 'generic-take', cancelled: true });
    r.onVoice({ type: 'voice_state', state: 'idle', cancelled: true });
    assert.equal(r.state.voiceBusy, true);
    assert.deepEqual(r.hushed, [true]);

    if (newerTake) {
      r.onVoice({ type: 'voice_take_started', take: 'newer-take' });
      r.onVoice({ type: 'voice_state', state: 'listening', via: 'clap', take: 'newer-take' });
    }
    const holds = r.hushed.length;
    const declinedIdle = { type: 'voice_state', state: 'idle', take: 'clap-replacement', cancelled: true };
    r.onVoice(declinedIdle);
    r.onVoice(declinedIdle);
    assert.equal(r.state.voiceBusy, newerTake);
    assert.deepEqual(r.hushed.slice(holds), newerTake ? [] : [false]);
    assert.deepEqual(r.speechActions, []);
    assert.equal(r.state.speech.playbackId, 'successor');
  }
});

test('an ordinary clap holds audio through its take without stopping a successor', () => {
  for (const busy of [false, true]) {
    for (const startsEarly of [false, true]) {
      const r = sidecar({ busy });
      r.power.wake('phrase');
      r.power.talked();
      r.onVoice({ type: 'voice_take_started', take: 'idle-clap' });
      if (startsEarly) r.state.speech.playbackId = 'successor';
      r.onVoice({ type: 'voice_state', state: 'listening', mode: 'handsfree', via: 'clap', take: 'idle-clap' });
      if (!startsEarly) r.state.speech.playbackId = 'successor';
      assert.deepEqual(r.hushed, [true]);
      r.onVoice({ type: 'voice_state', state: 'idle', take: 'idle-clap' });
      assert.deepEqual(r.hushed, [true, false]);
      assert.deepEqual(r.speechActions, []);
      assert.equal(r.state.speech.playbackId, 'successor');
    }
  }
});

test('a named follow-up gets to the agent or queues once while that turn has a pending approval', () => {
  for (const acceptsAddition of [true, false]) {
    const r = sidecar({ busy: true, realSpoken: true });
    r.power.wake('phrase');
    r.power.talked();
    r.state.speech.playbackId = 'spoken';
    if (!acceptsAddition) r.state.agent.addInput = () => false;
    const approval = { a: { voiced: false } };
    r.state.yesNoOpen.set('existing-tool-approval', approval);
    r.onVoice({ type: 'voice_take_started', take: 'new-take' });
    r.onVoice({ type: 'voice_state', state: 'listening', mode: 'handsfree', via: 'barge_name', take: 'new-take', playback: 'spoken' });
    r.onVoice({ type: 'voice', text: 'open Finder', take: 'new-take' });
    r.onVoice({ type: 'voice', text: 'open Finder', take: 'new-take' });
    r.onVoice({ type: 'voice_state', state: 'idle', take: 'new-take' });
    assert.deepEqual(r.additions.map((line) => line.endsWith('open Finder')), acceptsAddition ? [true] : []);
    assert.deepEqual(r.requests, acceptsAddition ? [] : ['open Finder']);
    assert.equal(r.state.yesNoOpen.get('existing-tool-approval'), approval);
    assert.equal(r.state.busy, true);
  }
});

test('an embedded Chat take returns text only to that Chat and never answers a native approval', () => {
  const r = sidecar({ busy: true, realSpoken: true });
  r.power.wake('phrase');
  r.power.talked();
  r.clock.advance(40);
  r.state.speech.playbackId = 'web-chat-playback';
  r.state.chatVoice = createChatVoice({
    speak: () => ({ id: 'web-chat-playback', say() {} }), stopVoice: (scope) => r.state.speech.stop(scope),
    playbackId: () => r.state.speech.playbackId, canSpeak: () => true, canListen: () => true,
    send() {}, now: r.clock.now, makeScope: () => 'expected-helper-ack',
  });
  const nativeApproval = { a: { voiced: true, heardAt: 1, open: true, question: 'Can I open Finder?',
    answer: () => assert.fail('embedded words must not reach the native approval') } };
  r.state.yesNoOpen.set('native-approval', nativeApproval);
  r.state.chatVoice.begin(88);
  r.state.chatVoice.queue(88, 'current web reply');
  r.state.chatVoice.setApproval(88, 'web-approval');
  r.clock.advance(40);
  r.onVoice({ type: 'voice_take_started', take: 'chat-take', capturedAt: 80 });
  r.onVoice({ type: 'voice_state', state: 'listening', mode: 'handsfree', via: 'barge_name', take: 'chat-take', playback: 'web-chat-playback', capturedAt: 80, chatApproval: 'expected-helper-ack' });
  r.onVoice({ type: 'voice', text: 'yes', take: 'chat-take' });
  r.onVoice({ type: 'voice', text: 'repeated', take: 'chat-take' });
  assert.deepEqual(r.state.chatVoice.snapshot(), {
    id: 88, interrupted: true, interruptedAt: 80, approvalScope: 'web-approval', heard: { take: 'chat-take', text: 'yes' },
  });
  assert.deepEqual(r.additions, []);
  assert.deepEqual(r.requests, []);
  assert.equal(r.state.yesNoOpen.get('native-approval'), nativeApproval);
});

test('a native named or tap take drops unbound approval words before routing them to the model', () => {
  for (const via of ['barge_name', 'orb']) {
    for (const change of ['absent', 'none-at-start', 'successor', 'resolved-before-final', 'successor-before-final', 'no-change', 'ordinary-command']) {
      const r = sidecar({ busy: true, realSpoken: true, mac: true });
      r.power.wake('phrase');
      r.power.talked();
      r.state.speech.playbackId = 'spoken';
      const answers = [];
      const approval = (name) => ({
        a: { voiced: true, open: true, heardAt: r.clock.now(), question: 'Can I open Finder?',
          answer: (value) => { answers.push([name, value]); } },
        to() {},
      });
      if (!['absent', 'none-at-start'].includes(change)) r.state.yesNoOpen.set('id', approval('prior'));
      const sync = () => r.state.voiceApproval.update(bindAskForTake(r.state.yesNoOpen, r.clock.now()));
      sync();
      const nativeApproval = r.sent.findLast(({ nativeApproval }) => nativeApproval)?.nativeApproval;
      if (['none-at-start', 'successor', 'ordinary-command'].includes(change)) {
        r.state.yesNoOpen.set('id', approval('successor'));
        sync();
      }
      // A delayed notification can arrive after an entirely different approval with the same timestamp and ID.
      r.onVoice({ type: 'voice_take_started', take: 'bound-take', nativeApproval, capturedAt: 777 });
      r.onVoice({ type: 'voice_state', state: 'listening', mode: 'handsfree', via, take: 'bound-take', playback: 'spoken' });
      if (change === 'resolved-before-final') { r.state.yesNoOpen.clear(); sync(); }
      if (change === 'successor-before-final') { r.state.yesNoOpen.set('id', approval('successor')); sync(); }
      const command = 'Yes, list all.';
      r.onVoice({ type: 'voice', text: change === 'ordinary-command' ? command : 'yes', take: 'bound-take' });
      const caseName = via + ' ' + change;
      assert.deepEqual(answers, change === 'no-change' ? [['prior', 'yes']] : [], caseName);
      assert.equal(r.additions.length, change === 'ordinary-command' ? 1 : 0, caseName);
      if (change === 'ordinary-command') assert.ok(r.additions[0].endsWith(command), caseName);
      assert.deepEqual(r.requests, [], caseName);
      assert.equal(r.state.busy, true, caseName);
      assert.equal(r.power.asleep, false, caseName);
    }
  }
});

test('unbound No does not create a new request after the old native turn ended', () => {
  const r = sidecar({ realSpoken: true, mac: true });
  r.power.wake('phrase');
  r.power.talked();
  r.state.speech.playbackId = 'spoken';
  r.onVoice({ type: 'voice_take_started', take: 'named-take' });
  r.onVoice({ type: 'voice_state', state: 'listening', via: 'barge_name', take: 'named-take', playback: 'spoken' });
  r.onVoice({ type: 'voice', text: 'No, thanks.', take: 'named-take' });
  assert.deepEqual(r.requests, []);
  assert.equal(r.power.asleep, false);
});

for (const via of ['listen', 'conversation']) test('without an interruption or approval, ' + via + ' still accepts a conversational yes', () => {
  const r = sidecar({ realSpoken: true, mac: true });
  r.power.wake('phrase');
  r.power.talked();
  r.state.config.autoListen = true;
  r.state.phraseOn = () => true;
  r.onVoice({ type: 'voice_take_started', take: 'follow-up' });
  r.onVoice({ type: 'voice_state', state: 'listening', via, take: 'follow-up' });
  r.onVoice({ type: 'voice', text: 'Yes.', take: 'follow-up' });
  assert.deepEqual(r.requests, ['Yes.']);
});

test('a late named event from the retired helper cannot cut or reopen listening under Deafen', () => {
  const r = sidecar();
  r.power.wake('phrase');
  r.onVoice({ type: 'voice_take_started', take: 'old-take' });
  r.setDeafened(true);
  r.onVoice({ type: 'voice_state', state: 'listening', mode: 'handsfree', via: 'barge_name', take: 'old-take' });
  assert.equal(r.state.voiceBusy, false);
  assert.deepEqual(r.speechActions, []);
});

test('Deafen or recognizer failure after a playback cut retires both native and embedded Chat fresh captures', () => {
  for (const via of ['barge_name', 'barge_clap']) for (const chat of [false, true]) for (const deafen of [false, true]) {
    const r = sidecar({ busy: true, realSpoken: true, mac: true });
    r.power.wake('phrase');
    r.power.talked();
    const playback = 'active-playback', take = 'fresh-take';
    r.state.speech.playbackId = playback;
    if (chat) {
      r.state.chatVoice = createChatVoice({
        speak: () => ({ id: playback, say() {} }), stopVoice: (scope) => r.state.speech.stop(scope),
        playbackId: () => r.state.speech.playbackId, canSpeak: () => true,
        canListen: () => r.state.config.voiceDeafened !== true,
        cancelTake() {}, send() {}, now: r.clock.now, makeScope: () => 'chat-token',
      });
      r.state.chatVoice.begin(88);
      r.state.chatVoice.queue(88, 'native PCM reply');
      r.state.chatVoice.setApproval(88, 'chat-approval');
    }
    r.onVoice({ type: 'voice_take_started', take });
    const listening = { type: 'voice_state', state: 'listening', mode: 'handsfree', via, take, playback };
    r.onVoice(listening);
    r.onVoice(listening);
    assert.equal(r.speechActions.filter((event) => event === 'stop').length, 1);
    assert.equal(r.state.speech.stopScope?.playback, playback);
    assert.equal(r.state.speech.stopScope?.take, take);
    assert.equal(r.state.voiceBusy, true);

    if (deafen) r.setDeafened(true);
    else r.onVoice({ type: 'voice_state', state: 'idle', take, cancelled: true });
    r.onVoice({ type: 'voice', text: 'Yes.', take });
    r.onVoice(listening);
    assert.equal(r.state.voiceBusy, false);
    assert.equal(r.state.chatVoice?.snapshot().heard, undefined);
    assert.deepEqual(r.spoken, []);
    assert.deepEqual(r.additions, []);
    assert.deepEqual(r.requests, []);
    assert.equal(r.speechActions.filter((event) => event === 'stop').length, 1);
  }
});

test('idle releases the take and unhushes before arming a waiting voiced ask', () => {
  const { state, voiceState, hushed } = sidecar();
  state.voicePairing = { take: 'fixture' };
  state.addOnTake = true;
  state.askTake = { id: 'finished' };
  const pending = { a: { voiced: true }, took: false };
  state.yesNoOpen.set('pending', pending);
  state.yesNoOpen.set('answered', { a: { voiced: true }, took: true });
  state.yesNoOpen.set('silent', { a: { voiced: false }, took: false });
  const armed = [];
  state.askArm = (id, ask) => {
    assert.equal(state.voicePairing, null);
    assert.equal(state.addOnTake, false);
    assert.equal(state.askTake, null);
    assert.equal(hushed.at(-1), false);
    armed.push([id, ask]);
  };
  voiceState('idle');
  assert.deepEqual(armed, [['pending', pending]]);
});

const tapRetry = "I didn't catch that. Tap and try again.";
const helperRetry = "I didn't hear anything. Try again.";

test('listening stamps the take and refreshes the pending cue through processing and idle', () => {
  const { clock, voiceState, state, refreshed } = sidecar();
  clock.advance(37);
  const startedAt = clock.now();
  voiceState('listening');
  assert.equal(state.takeAt, startedAt);
  assert.equal(state.emptyTake, true);
  assert.deepEqual(refreshed.slice(-2), [['stir', true], ['pendingNow', true]]);
  clock.advance(19);
  voiceState('processing');
  assert.equal(state.takeAt, startedAt);
  assert.deepEqual(refreshed.slice(-2), [['stir', true], ['pendingNow', true]]);
  voiceState('idle');
  assert.equal(state.voiceBusy, false);
  assert.deepEqual(refreshed.slice(-2), [['stir', false], ['pendingNow', false]]);
});

const takePaths = [
  ...['web', 'orb', 'panel', 'asked'].map((wake) => ({ name: `wake from ${wake}`, wake, via: 'wake', explicit: true })),
  ...['orb', 'web'].map((from) => ({ name: `awake tap from ${from}`, from, via: 'orb', explicit: true })),
  ...['clap', 'phrase'].flatMap((wake) => [true, false].map((claim) => ({
    name: `${wake} ${claim ? 'with' : 'without'} an orb tap`, wake, claim,
    via: wake === 'clap' ? 'wake' : 'phrase', mode: wake === 'phrase' ? 'wake' : 'handsfree',
    explicit: claim, provisional: !claim,
  }))),
  { name: 'keys hold', via: 'keys', mode: 'hold' },
  { name: 'keys tap', via: 'keys' },
];

for (const path of takePaths) {
  for (const end of ['silent cancel', 'finished empty', 'words']) {
    test(`${path.name} / ${end}`, () => {
      const { clock, power, route, menuAction, voiceState, silentCancel, finishEmpty, finishWords, said, logged, sent, spoken } = sidecar();
      if (path.wake === 'panel') menuAction('power:wake');
      else if (path.wake) route({ type: 'agent_power', on: true, from: path.wake === 'asked' ? undefined : path.wake });
      else power.talked();
      if (path.from) route({ type: 'orb_listen', from: path.from });
      const listen = path.via === 'wake' ? [{ type: 'listen', via: 'wake', wait: 8 }]
        : path.via === 'orb' ? [{ type: 'listen', via: 'orb' }] : [];
      assert.deepEqual(sent.filter(({ type }) => type === 'listen'), listen);
      voiceState('listening', path.mode);

      clock.advance(1100);
      if (path.claim || (path.explicit && end === 'finished empty')) {
        route({ type: 'orb_listen', from: path.from ?? 'orb' });
        assert.deepEqual(sent.at(-1), { type: 'listen_finish' });
      }
      if (end === 'silent cancel') { clock.advance(6901); silentCancel(); }
      else if (end === 'finished empty') finishEmpty(path.via);
      else finishWords('hello');
      voiceState('idle');

      const empty = end !== 'words';
      const retry = empty && path.explicit ? [tapRetry]
        : end === 'finished empty' && path.via === 'keys' ? [helperRetry] : [];
      assert.deepEqual(said, retry, 'spoken lines');
      assert.deepEqual(spoken, empty ? [] : ['hello']);
      assert.equal(power.asleep, empty && path.provisional === true, 'power state');
      if (empty && path.provisional) assert.deepEqual(logged.at(-1), ['power', { asleep: true, why: 'unconfirmed' }]);
    });
  }
}

test('untapped clap and phrase takes hold confirmation up to the 30-second cap', () => {
  for (const from of ['clap', 'phrase']) {
    const { clock, power, route, voiceState, silentCancel, said, logged } = sidecar();
    route({ type: 'agent_power', on: true, from });
    voiceState('listening', from === 'phrase' ? 'wake' : 'handsfree');
    clock.advance(29_999);
    assert.equal(power.asleep, false);
    clock.advance(1);
    assert.equal(power.asleep, true);
    assert.deepEqual(logged.at(-1), ['power', { asleep: true, why: 'unconfirmed' }]);
    silentCancel();
    assert.deepEqual(said, []);
  }
});

for (const ends of [false, true]) {
  test(`an awake orb take ${ends ? 'restarts idle time when it ends' : 'holds idle sleep for at most three minutes'}`, () => {
    const { clock, power, route, voiceState, finishEmpty, said, sent, logged } = sidecar();
    const idle = powerModule.SLEEP_AFTER_MS;
    power.talked();
    clock.advance(idle - 1000);
    route({ type: 'orb_listen', from: 'orb' });
    assert.deepEqual(sent.at(-1), { type: 'listen', via: 'orb' });
    voiceState('listening');
    clock.advance(2000);
    assert.equal(power.asleep, false, 'still awake at five minutes and one second into the session');
    clock.advance(60_000);
    if (ends) {
      route({ type: 'orb_listen', from: 'orb' });
      assert.deepEqual(sent.at(-1), { type: 'listen_finish' });
      finishEmpty('orb');
    } else {
      voiceState('processing');
      clock.advance(3 * 60_000 - 62_001);
      assert.equal(power.asleep, false, 'still awake one millisecond before the continuous hold expires');
      clock.advance(1);
    }
    clock.advance(idle - 1);
    assert.equal(power.asleep, false, 'has a full five minutes from take end or expiry');
    clock.advance(1);
    assert.deepEqual(logged.at(-1), ['power', { asleep: true, why: 'idle' }]);
    assert.deepEqual(said, ends ? [tapRetry] : []);
  });
}

test('a web wake stays awake when the helper never opens a take', () => {
  const { clock, power, route, state, said } = sidecar();
  route({ type: 'agent_power', on: true, from: 'web' });
  clock.advance(12_000);
  assert.equal(power.asleep, false);
  assert.equal(state.voiceBusy, false);
  assert.deepEqual(said, []);
});

for (const [open, label] of [['yesNoOpen', 'a yes/no ask'], ['pending', 'a local approval'], ['approvalOpen', 'a Hydra approval']]) {
  test(`an empty tap does not speak over ${label}`, () => {
    const { clock, power, route, voiceState, finishEmpty, said, state } = sidecar();
    power.talked();
    route({ type: 'orb_listen', from: 'orb' });
    voiceState('listening');
    if (open === 'approvalOpen') state.approvalOpen = 1;
    else state[open].set('ask', { a: { voiced: true } });
    clock.advance(1100);
    route({ type: 'orb_listen', from: 'orb' });
    finishEmpty('orb');
    assert.equal(power.asleep, false);
    assert.deepEqual(said, [], 'no retry with an open ask');
  });
}

for (const helperWasUp of [true, false]) {
  test(`a ready helper resumes the cut reply after losing a tap take (helper was up: ${helperWasUp})`, () => {
    const { power, route, voiceState, silentCancel, onVoice, said, state, hushed, refreshed } = sidecar({ holdReply: true });
    route({ type: 'orb_listen', from: 'orb' });
    voiceState('listening');
    assert.equal(state.voiceBusy, true);
    assert.equal(state.cutTake, true);
    state.voiceHelperUp = helperWasUp;
    state.askTake = { id: 'ask' };
    state.snap = { waitingVoice: true };
    onVoice({ type: 'voice_ready' });
    assert.equal(state.voiceBusy, false, 'the lost take is no longer busy');
    assert.equal(state.emptyTake, false);
    assert.equal(state.cutTake, false, 'the held reply resumed without waiting for idle');
    assert.equal(state.askTake, null);
    assert.equal(state.snap.waitingVoice, false);
    assert.equal(hushed.at(-1), false);
    assert.deepEqual(refreshed.slice(-2), [['stir', false], ['pendingNow', false]]);
    state.snap = null;
    silentCancel();
    assert.deepEqual(said, []);
    assert.equal(power.asleep, false);
  });
}

test('two desktop orb taps 100 ms apart wake once without an extra listen', () => {
  for (const secondType of ['agent_power', 'orb_listen']) {
    const { clock, power, route, voiceState, said, logged, sent } = sidecar();
    route({ type: 'agent_power', on: true, from: 'orb' });
    clock.advance(100);
    route({ type: secondType, on: true, from: 'orb' });
    voiceState('listening');
    assert.equal(power.asleep, false);
    assert.deepEqual(logged.filter(([kind, meta]) => kind === 'power' && !meta.asleep), [['power', { asleep: false, why: 'orb' }]]);
    const ignore = secondType === 'agent_power' ? { ignored: 'awake', from: 'orb' } : { ignored: 'wake_opening' };
    assert.deepEqual(logged.filter(([kind]) => kind === secondType), [[secondType, ignore]]);
    assert.deepEqual(sent.filter(({ type }) => ['cue', 'listen', 'listen_finish'].includes(type)),
      [{ type: 'cue', name: 'wake' }, { type: 'listen', via: 'wake', wait: 8 }], 'only one cue and listen before the helper opens');
    assert.deepEqual(said, []);
  }
});

for (const from of ['orb', 'web']) {
  test(`the ${from === 'orb' ? 'desktop' : 'web'} orb ignores a tap at 999 ms and finishes at 1000 ms from wake`, () => {
    const { clock, power, route, voiceState, finishEmpty, said, logged, sent, state } = sidecar();
    route(from === 'orb' ? { type: 'agent_power', on: true, from } : { type: 'orb_listen', from });
    clock.advance(50);
    voiceState('listening');
    const beforeTap = sent.length;
    clock.advance(949);
    route({ type: 'orb_listen', from });
    assert.deepEqual(sent.slice(beforeTap), [], 'the second tap sends no listen_finish');
    assert.deepEqual(logged.at(-1), ['orb_listen', { ignored: 'double_tap' }]);
    assert.deepEqual(said, []);
    assert.equal(power.asleep, false);
    assert.equal(state.voiceBusy, true);

    clock.advance(1);
    route({ type: 'orb_listen', from });
    assert.deepEqual(sent.slice(beforeTap), [{ type: 'listen_finish' }]);
    finishEmpty('wake');
    assert.equal(state.voiceBusy, false);
    assert.equal(power.asleep, false);
    assert.deepEqual(said, [tapRetry]);
  });
}

test('a stop tap at 2300 ms finishes a wake take that started listening at 1400 ms', () => {
  const { clock, route, voiceState, sent } = sidecar();
  route({ type: 'agent_power', on: true, from: 'orb' });
  clock.advance(1400);
  voiceState('listening');
  clock.advance(900);
  const beforeTap = sent.length;
  route({ type: 'orb_listen', from: 'orb' });
  assert.deepEqual(sent.slice(beforeTap), [{ type: 'listen_finish' }]);
});

test('an unopened wake ignores a tap at 1499 ms and retries listening at 1500 ms', () => {
  const { clock, route, voiceState, silentCancel, logged, sent, said } = sidecar();
  route({ type: 'agent_power', on: true, from: 'orb' });
  const beforeTap = sent.length;
  const beforeLog = logged.length;
  clock.advance(1499);
  route({ type: 'orb_listen', from: 'orb' });
  const early = sent.slice(beforeTap);
  const earlyLogs = logged.slice(beforeLog);
  clock.advance(1);
  route({ type: 'orb_listen', from: 'orb' });
  assert.deepEqual({ early, earlyLogs, later: sent.slice(beforeTap) }, {
    early: [], earlyLogs: [['orb_listen', { ignored: 'wake_opening' }]], later: [{ type: 'listen', via: 'orb' }],
  });
  voiceState('listening');
  clock.advance(8001);
  silentCancel();
  assert.deepEqual(said, [tapRetry], 'the fresh tap gets feedback even if the queued wake listen opened first');
});

for (const delay of [2500, 9000]) {
  test(`the Mac's quiet wake take gets one retry after opening at ${delay} ms`, () => {
    const { clock, power, route, voiceState, silentCancel, said } = sidecar();
    route({ type: 'agent_power', on: true, from: 'orb' });
    clock.advance(delay);
    voiceState('listening');
    clock.advance(8001);
    silentCancel();
    assert.equal(power.asleep, false);
    assert.deepEqual(said, [tapRetry]);
  });
}

for (const [from, why, delay] of [['orb', 'orb', 1600], ['web', 'clap', 1600], ['web', 'orb', 11_000]]) {
  test(`the ${from} tap at ${delay} ms claims the queued wake take from ${why} and speaks once`, () => {
    const { clock, power, route, voiceState, silentCancel, sent, said } = sidecar();
    route({ type: 'agent_power', on: true, from: why });
    clock.advance(delay);
    const beforeTap = sent.length;
    route({ type: 'orb_listen', from });
    assert.deepEqual(sent.slice(beforeTap), [{ type: 'listen', via: 'orb' }]);
    voiceState('listening'); // The helper opens the queued wake listen and ignores the later orb listen.
    clock.advance(8001);
    silentCancel();
    assert.deepEqual({ asleep: power.asleep, said }, { asleep: false, said: [tapRetry] });
  });
}

test('a wake take opening 12 seconds after the listen still gets one retry', () => {
  const { clock, power, route, voiceState, silentCancel, sent, said } = sidecar({ wakeCueDelay: 250 });
  route({ type: 'agent_power', on: true, from: 'orb' });
  assert.deepEqual(sent.at(-1), { type: 'listen', via: 'wake', wait: 8 });
  assert.equal(clock.now(), 250, 'the cue delayed the listen send');
  clock.advance(12_000);
  voiceState('listening');
  clock.advance(8001);
  silentCancel();
  assert.equal(power.asleep, false);
  assert.deepEqual(said, [tapRetry]);
});

for (const [keys, mode, delay, line] of [['hold', 'hold', 1000, helperRetry], ['tap', 'handsfree', 3000, tapRetry]]) {
  test(`an empty keys ${keys} at ${delay} ms after an unopened wake gets one line`, () => {
    const { clock, power, route, voiceState, finishEmpty, silentCancel, said } = sidecar();
    route({ type: 'agent_power', on: true, from: 'orb' });
    clock.advance(delay);
    voiceState('listening', mode);
    finishEmpty('keys');
    assert.equal(power.asleep, false);
    assert.deepEqual(said, [line]);
    if (mode === 'hold') {
      voiceState('listening');
      clock.advance(8001);
      silentCancel();
      assert.deepEqual(said, [helperRetry, tapRetry], 'the hold left the pending wake intact');
    }
  });
}

test('a new listening restarts the capped hold after a lost idle, including through processing', () => {
  const { clock, power, voiceState, state } = sidecar();
  const minute = 60_000;
  power.talked();
  voiceState('listening');
  // A running turn keeps Hydra awake past the first take's hold and five-minute idle countdown.
  state.busy = true;
  clock.advance(8 * minute);
  state.busy = false;
  clock.advance(2 * minute);
  assert.equal(state.voiceBusy, true, 'the first take never sent idle');
  voiceState('listening');
  clock.advance(2 * minute);
  voiceState('processing');
  clock.advance(2 * minute);
  assert.equal(power.asleep, false, 'still awake four minutes after the new listening');
  clock.advance(4 * minute - 1);
  assert.equal(power.asleep, false, 'the new hold gets its own five-minute idle countdown');
  clock.advance(1);
  assert.equal(power.asleep, true, 'processing keeps the same hold cap');
});

test('a talk wake sends no second listen and arbitrary agent_power reasons stay provisional', () => {
  const { clock, power, route, logged, sent, said } = sidecar();
  power.talked();
  clock.advance(12_000);
  assert.deepEqual(logged.at(-1), ['power', { asleep: false, why: 'talk' }]);
  assert.deepEqual(sent.filter(({ type }) => ['cue', 'listen'].includes(type)), []);
  for (const from of ['orb ', 'custom']) {
    power.sleep();
    route({ type: 'agent_power', on: true, from });
    assert.deepEqual(sent.at(-1), { type: 'listen', via: 'wake', wait: 8 });
    clock.advance(12_000);
    assert.deepEqual(logged.at(-1), ['power', { asleep: true, why: 'unconfirmed' }]);
  }
  assert.deepEqual(said, []);
});

test('a helper restart leaves confirmation of a provisional wake to its timer', () => {
  const { clock, power, route, voiceState, onVoice, logged, said } = sidecar();
  route({ type: 'agent_power', on: true, from: 'clap' });
  voiceState('listening');
  clock.advance(100);
  onVoice({ type: 'voice_ready' });
  assert.equal(power.asleep, false, 'a lost take is not an empty take');
  clock.advance(11_900);
  assert.deepEqual(logged.at(-1), ['power', { asleep: true, why: 'unconfirmed' }]);
  assert.deepEqual(said, []);
});

for (const oldTake of ['open', 'unopened']) {
  test(`idle from an ${oldTake} take after sleep leaves the newer wake pending`, () => {
    const { clock, power, route, voiceState, silentCancel, sent, said } = sidecar();
    route({ type: 'agent_power', on: true, from: 'web' });
    if (oldTake === 'open') voiceState('listening');
    route({ type: 'agent_power', on: false, from: 'web' });
    assert.ok(sent.some(({ type }) => type === 'listen_cancel'));
    route({ type: 'agent_power', on: true, from: 'orb' });
    assert.deepEqual(sent.at(-1), { type: 'listen', via: 'wake', wait: 8 });
    if (oldTake === 'open') silentCancel(); else voiceState('idle'); // Rust omits cancelled.
    assert.deepEqual(said, [], 'ending the old take says nothing');
    voiceState('listening');
    clock.advance(8001);
    silentCancel();
    assert.equal(power.asleep, false);
    assert.deepEqual(said, [tapRetry]);
  });
}

test('a cancelled take cannot end a provisional wake that has yet to open', () => {
  for (const from of ['clap', 'phrase']) {
    const { power, route, voiceState, silentCancel, said, logged } = sidecar();
    route({ type: 'agent_power', on: true, from: 'web' });
    voiceState('listening');
    route({ type: 'agent_power', on: false, from: 'web' });
    route({ type: 'agent_power', on: true, from });
    silentCancel();
    assert.equal(power.asleep, false, 'the old idle leaves the newer wake awake');
    voiceState('listening', from === 'phrase' ? 'wake' : 'handsfree');
    silentCancel();
    assert.deepEqual(logged.at(-1), ['power', { asleep: true, why: 'unconfirmed' }]);
    assert.deepEqual(said, []);
  }
});

for (const event of ['cancel', 'error', 'ready', 'disable', 'sleep']) {
  test(`${event} clears a wake whose take has not opened`, () => {
    const { clock, power, route, voiceState, silentCancel, onVoice, voiceConfig, said, state } = sidecar();
    route({ type: 'agent_power', on: true, from: 'web' });
    clock.advance(100);
    if (event === 'cancel') route({ type: 'listen_cancel' });
    if (event === 'error') onVoice({ type: 'voice_error', code: 'recognition' });
    if (event === 'ready') onVoice({ type: 'voice_ready' });
    if (event === 'disable') {
      state.config.voice = false;
      voiceConfig();
      state.config.voice = true;
      voiceConfig();
    }
    if (event === 'sleep') { power.sleep(); power.talked(); }
    voiceState('listening');
    clock.advance(8001);
    silentCancel();
    assert.deepEqual(said, event === 'error' ? ['Recognition failed'] : [], 'the later ordinary take gives no tap retry');
  });
}

test('an empty tap take gives no retry line over a live turn or a resumed reply', () => {
  for (const options of [{ busy: true }, { holdReply: true }]) {
    const { power, route, voiceState, finishEmpty, said, state } = sidecar(options);
    power.talked();
    route({ type: 'orb_listen', from: 'web' });
    voiceState('listening');
    finishEmpty('orb');
    assert.equal(power.asleep, false);
    assert.equal(state.cutTake, false);
    assert.deepEqual(said, []);
  }
});

test('a cancel or final words clears the wake and a later ordinary take keeps its feedback', () => {
  for (const cancel of [false, true]) {
    const { power, route, voiceState, silentCancel, finishEmpty, finishWords, said, spoken, sent } = sidecar();
    route({ type: 'orb_listen', from: 'web' });
    voiceState('listening');
    if (cancel) {
      route({ type: 'listen_cancel' });
      assert.deepEqual(sent.at(-1), { type: 'listen_cancel' });
      silentCancel();
    } else {
      finishWords('hello');
      assert.deepEqual(spoken, ['hello']);
    }
    assert.equal(power.asleep, false);
    assert.deepEqual(said, []);
    voiceState('listening');
    finishEmpty('keys');
    assert.deepEqual(said, [helperRetry]);
  }
});

test('a failed or restarted helper clears the wake take without a retry line', () => {
  for (const message of [{ type: 'voice_error', code: 'recognition' }, { type: 'voice_ready' }]) {
    const { power, route, onVoice, voiceState, said } = sidecar();
    route({ type: 'orb_listen', from: 'web' });
    voiceState('listening');
    onVoice(message);
    voiceState('idle');
    assert.equal(power.asleep, false);
    assert.deepEqual(said, message.type === 'voice_error' ? ['Recognition failed'] : []);
  }
});

test('the final spoken Stop uses the existing all-turn stop even over native playback', () => {
  const r = sidecar({ busy: true, realSpoken: true, mac: true });
  r.power.wake('phrase');
  const stops = [];
  r.state.onMenu = (id) => stops.push(id);
  r.state.controller = new AbortController();
  r.onVoice({ type: 'voice_take_started', take: 'stop' });
  r.onVoice({ type: 'voice_state', state: 'listening', via: 'barge', take: 'stop' });
  r.onVoice({ type: 'voice_partial', text: 'Stop', take: 'stop' });
  assert.deepEqual(stops, []);
  r.onVoice({ type: 'voice', text: 'Ｓｔｏｐ！', take: 'stop' });
  assert.deepEqual(stops, ['stop']);
  assert.deepEqual(r.additions, []);
  assert.deepEqual(r.requests, []);
});

test('only an active native Mac command may prepare foreground context from partial speech', () => {
  for (const mode of ['command', 'hosted', 'approval', 'ask', 'chat', 'setup', 'deafened', 'windows']) {
    const r = sidecar({ mac: mode !== 'windows' });
    r.power.wake('phrase');
    let reads = 0;
    r.state.whereNow = async () => { reads++; return 'Synthetic window'; };
    r.state.ob = () => {};
    if (mode === 'hosted') r.state.hostedLiveModel = () => true;
    if (mode === 'chat') r.state.chatVoice = { claim: () => true };
    if (mode === 'deafened') r.setDeafened(true);
    const take = { take: 'current', onboarding: mode === 'setup' };
    r.onVoice({ type: 'voice_take_started', ...take, nativeApproval: mode === 'approval' ? 'pending' : null });
    r.onVoice({ type: 'voice_state', ...take, state: 'listening', mode: 'hold', ask: mode === 'ask' });
    r.onVoice({ type: 'voice_partial', ...take, text: 'Move this' });
    assert.equal(reads, mode === 'command' ? 1 : 0, mode);
  }
});

test('a new spoken direction supersedes the active Mac action without requiring a special phrase', () => {
  for (const via of ['wake', 'barge', 'conversation']) {
    const r = sidecar({ busy: true, realSpoken: true, mac: true });
    r.power.wake('phrase');
    r.power.talked();
    r.state.config.autoListen = true;
    r.state.phraseOn = () => true;
    const owner = new AbortController();
    r.state.pendingLocalStop = { active: owner, turns: new Set([owner]) };
    r.state.controller = new AbortController();
    r.state.foldWait = null;
    r.onVoice({ type: 'voice_take_started', take: 'follow-up' });
    r.onVoice({ type: 'voice_state', state: 'listening', via, take: 'follow-up' });
    r.onVoice({ type: 'voice', text: 'Open Documents', take: 'follow-up' });
    assert.equal(owner.signal.aborted, true, via);
    assert.equal(r.state.controller.signal.aborted, true);
    assert.deepEqual(r.additions, []);
    assert.deepEqual(r.requests, ['Open Documents']);
  }
});

test('a hands-free session outlives silence and finished turns until explicit cancellation', () => {
  const r = conversation();
  const turns = () => r.sent.filter(m => m.type === 'voice_turn').map(m => m.on);
  for (const take of ['one', 'two']) {
    r.onVoice({ type: 'voice_take_started', take });
    r.onVoice({ type: 'voice_state', state: 'listening', via: 'conversation', take });
    r.onVoice({ type: 'voice', text: 'Next tab', take });
    r.onVoice({ type: 'voice_state', state: 'idle', take });
    r.clock.advance(360_000);
    assert.deepEqual(turns(), [true]);
    assert.equal(r.power.asleep, false);
  }
  r.route({ type: 'listen_cancel' });
  assert.deepEqual(turns(), [true, false]);
  r.clock.advance(360_000);
  assert.equal(r.power.asleep, true);
});

test('Stop publishes sleep before the call drops, repeats it and rejects late follow-up', () => {
  const r = conversation();
  const changes = [];
  r.state.ui = (m) => changes.push(m);
  r.state.voiceFloor.active = true;
  r.reply(1);
  r.menuAction('stop');
  assert.equal(changes[0]?.kind, 'power');
  assert.equal(changes[0]?.asleep, true);
  assert.equal(r.state.voiceFloor.active, false);
  changes.length = 0;
  r.menuAction('stop');
  assert.ok(changes.some((m) => m.kind === 'power' && m.asleep));
  r.route({ type: 'auto_listen', turn: 1 });
  assert.equal(r.power.asleep, true);
  assert.ok(!r.sent.some((m) => m.type === 'listen'));
  r.onVoice({ type: 'voice_take_reset', reset: r.sent.findLast((m) => m.pairingReset).pairingReset });
  r.route({ type: 'orb_listen', from: 'web' });
  assert.equal(r.power.asleep, false);
});

test('a yes taken back in the same breath never approves a payment or a delete', () => {
  const source = readFileSync(new URL('../../src-tauri/voice/main.swift', import.meta.url), 'utf8');
  assert.match(source, /TurnEnd\.ended\(text: best, now: now, heardAt: heardAt, voiceAt: voiceAt, approving: approvalOpen\)/);
  for (const question of ['Pay $20 to Ana?', 'Delete 3 files?']) {
    for (const [words, answer] of [
      ['Okay. No, wait.', []], ['Yes. No, wait.', []], ['Sure. Actually, no.', []], ['Do it. No, stop.', []], ['Go ahead. Wait, no.', []], ["Yeah, no, don't.", []],
      ['Okay.', ['yes']], ['Go ahead.', ['yes']], ['No.', [null]],
    ]) {
      const r = sidecar({ busy: true, realSpoken: true, mac: true }), answers = [];
      r.power.wake('phrase');
      r.state.yesNoOpen.set('id', { a: { voiced: true, open: true, heardAt: r.clock.now(), question, answer: (value) => answers.push(value) }, to() {} });
      r.state.voiceApproval.update(bindAskForTake(r.state.yesNoOpen, r.clock.now()));
      const nativeApproval = r.sent.findLast((m) => m.nativeApproval)?.nativeApproval;
      assert.ok(nativeApproval, 'the helper is told an approval is open');
      r.onVoice({ type: 'voice_take_started', take: 't', nativeApproval, capturedAt: 777 });
      r.onVoice({ type: 'voice_state', state: 'listening', mode: 'handsfree', via: 'ask', ask: true, take: 't' });
      r.onVoice({ type: 'voice', text: words, take: 't' });
      if (answer.length) assert.deepEqual(answers, answer, words);
      else assert.ok(!answers.includes('yes'), `${words} approved "${question}"`);
    }
  }
});

test("Hydra's own voice over a running turn never joins it as an instruction, and the person's words do", () => {
  const during = (words, { voiced = 'Opening the rent sheet now.', playing = true, question = null } = {}) => {
    const r = sidecar({ busy: true, realSpoken: true, mac: true }), answers = [];
    r.power.wake('phrase');
    r.state.voiceState.send('turn');
    r.state.voicedLines.add(voiced);
    if (playing) r.state.voiceState.send({ type: 'audio', until: r.clock.now() + 3000 });
    if (question) {
      r.state.voicedLines.add(`${question} Say yes or no.`);
      r.state.yesNoOpen.set('id', { a: { voiced: true, open: true, heardAt: r.clock.now(), question, answer: (value) => answers.push(value) }, to() {} });
      r.state.voiceApproval.update(bindAskForTake(r.state.yesNoOpen, r.clock.now()));
    }
    const nativeApproval = r.sent.findLast((m) => m.nativeApproval)?.nativeApproval;
    r.state.takeVia = { via: 'barge', at: r.clock.now() };
    r.onVoice({ type: 'voice_take_started', take: 't', nativeApproval, capturedAt: 777 });
    r.onVoice({ type: 'voice_state', state: 'listening', mode: 'handsfree', via: 'barge', take: 't' });
    r.onVoice({ type: 'voice', text: words, take: 't' });
    r.onVoice({ type: 'voice_state', state: 'idle', take: 't' });
    return { added: r.additions.length + r.requests.length, answers, face: r.state.voiceState.shown, hushed: r.hushed.at(-1) };
  };
  assert.deepEqual(during('the rent sheet now'), { added: 0, answers: [], face: 'speaking', hushed: false });
  assert.equal(during('open the calendar').added, 1);
  assert.equal(during('the rent sheet now', { playing: false }).added, 1, 'nothing was playing, so it was the person');
  assert.equal(during('Can I open Finder', { question: 'Can I open Finder?' }).added, 0);
  assert.deepEqual(during('Say yes or no', { question: 'Can I open Finder?' }).answers, []);
  assert.deepEqual(during('Yes, open Finder', { question: 'Can I open Finder?' }).answers, ['yes']);
  assert.deepEqual(during('No', { question: 'Can I open Finder?' }).answers, [null]);
});

function answering(question, words, { voiced = '', via = 'ask' } = {}) {
  const r = sidecar({ busy: true, realSpoken: true, mac: true }), answers = [], lines = [];
  r.power.wake('phrase');
  r.state.voiceState.send('turn');
  if (voiced) r.state.voicedLines.add(voiced);
  const a = trackAsk({ id: 'a', question, choices: true, voice: { progress: (line, kind) => { lines.push(line); return kind === 'ask' ? `mark-${lines.length}` : true; } },
    resolve: (value) => answers.push(value), now: r.clock.now, setTimer: r.clock.setTimer, clearTimer: r.clock.clearTimer });
  a.played(r.clock.now());
  const w = { a, took: true, to() {} };
  r.state.yesNoOpen.set('a', w);
  r.state.syncVoiceApproval();
  const say = (text, take) => {
    const nativeApproval = r.sent.findLast((m) => 'nativeApproval' in m)?.nativeApproval;
    if (via === 'barge') { r.state.voiceState.send({ type: 'audio', until: r.clock.now() + 3000 }); r.state.takeVia = { via, at: r.clock.now() }; }
    r.onVoice({ type: 'voice_take_started', take, nativeApproval });
    r.onVoice({ type: 'voice_state', state: 'listening', mode: 'handsfree', via, ask: via === 'ask', take });
    r.onVoice({ type: 'voice', text, take });
    r.onVoice({ type: 'voice_state', state: 'idle', take });
  };
  say(words, 't1');
  return { r, a, w, say, answers, lines, added: r.additions, requests: r.requests };
}
const inApp = (label) => `In Safari, every step I'd take:\n1. click "${label}"\n\n"${label}" could delete, send, quit or sign out.`;

test('asking a delete, send, post or payment question back never approves it, and Hydra asks "Yes or no?" once', () => {
  for (const [question, said] of [
    ['Delete 3 files?', ['Delete it?', 'Yes please delete them', 'Delete 3 files', 'Delete files', 'Delete the files', 'You can delete it', 'Delete that one', 'Right, delete files', 'Can you do it', 'Yeah right', 'Okay?', 'Is that okay', 'You sure', 'Okay can I delete it', 'Yes just this one', 'Okay just one', 'Yes delete one', "That's okay", 'Okay um', 'Okay open it', 'ええ']],
    ['Send $50 to Ana?', ['Send it?', 'Send $50', 'Send 50 to Ana', 'Send it to Ana', 'Can I send it', 'Yes just one', 'I am okay', 'Yes open it']],
    [inApp('Send'), ['Send it?', 'Send', 'I send it', 'Click send', 'Every step']],
    [inApp('Post'), ['Post it?']],
    ['Pay $20 to Ana?', ['Pay $20 to Ana', 'Pay Ana']],
    [`${inApp('Buy now')}\n\nPays $49. OK to go on?`, ['Buy now', 'Go on']],
    ['Click "Confirm" in Mail? It could delete, send, quit or sign out. Go ahead?', ['Confirm']],
  ]) for (const words of said) {
    const t = answering(question, words);
    assert.deepEqual([t.answers, t.added, t.requests], [[], [], []], `${question} <- ${words}`);
    assert.equal(t.lines.at(-1), 'Yes or no?', words);
    assert.ok(t.a.open, 'the question stays open');
    assert.equal(t.a.heardAt, null, 'the next take waits until "Yes or no?" has played');
    t.a.played(t.r.clock.now());
    t.r.state.syncVoiceApproval();
    t.say(words, 't2');
    assert.equal(t.lines.filter((line) => line === 'Yes or no?').length, 1, 'asked again once');
    t.say('Yes', 't3');
    assert.deepEqual(t.answers, ['yes'], `${words}, then yes`);
  }
});

test('a real yes or no answers in every language Hydra listens in, and the verb still opens or quits an app', () => {
  const yes = ['Yes', 'Yeah', 'Yep', 'Sure', 'OK', 'Go ahead', 'Do it', 'Confirm', 'Yes, delete it', 'Delete it', 'Sí', 'Sí, por favor', 'Oui', "D'accord", 'Ja', 'Ja, bitte', 'Sì', 'Sim', 'はい', 'お願いします', '네', '네, 해줘', '是的', '好的', 'हाँ', 'ठीक है', 'نعم', 'כן'];
  const no = ['No', 'Nope', "Don't", 'Non', 'Nein', 'Não', 'いいえ', '아니요', '不要', 'नहीं', 'لا', 'לא'];
  for (const words of yes) assert.deepEqual(answering('Delete 3 files?', words).answers, ['yes'], words);
  for (const words of no) assert.deepEqual(answering('Delete 3 files?', words).answers, [null], words);
  for (const words of ['Quit it', 'Quit Pages']) assert.deepEqual(answering('Quit Pages?', words).answers, ['yes'], words);
  assert.deepEqual(answering('Quit Pages? It has unsaved changes.', 'Quit it').answers, []);
  assert.deepEqual(answering('Delete 3 files?', 'What files').added, ['(added while you were working) What files'], 'a real question still reaches the request');
});

test('while Hydra is heard over an open question, its own voice is dropped before anything can be an answer', () => {
  for (const [question, voiced, words] of [
    ['Can I open Finder?', 'Can I open Finder? Say yes or no.', 'Can I open Finder'],
    ['Can I open Finder?', 'Can I open Finder? Say yes or no.', 'open Finder say yes or no'],
    ['Delete 3 files?', 'Can I delete 3 files? Say yes or no.', 'Can I delete 3 files'],
    ['Delete 3 files?', 'Can I delete 3 files? Say yes or no.', 'delete 3 files'],
    ['Delete 3 files?', 'Can I delete 3 files? Say yes or no.', 'yes or no'],
    ['Delete 3 files?', 'Okay, one moment. Opening the rent sheet.', 'okay one moment'],
    ['Delete 3 files?', 'Sure, opening the rent sheet now.', 'sure opening the rent sheet now'],
    ['Delete 3 files?', "Okay, I'm on it.", 'okay'],
    ['Delete 3 files?', 'Go ahead and pick one.', 'go ahead'],
  ]) {
    const t = answering(question, words, { voiced, via: 'barge' });
    assert.deepEqual([t.answers, t.added, t.requests, t.lines.filter((line) => line === 'Yes or no?')], [[], [], [], []], words);
    assert.ok(t.a.open);
  }
  assert.deepEqual(answering('Delete 3 files?', 'Yes', { voiced: 'Can I delete 3 files? Say yes or no.', via: 'barge' }).answers, ['yes']);
});

test("the owner's words over a held reply keep it cut while a question is open, and Hydra's own words let it go on", () => {
  for (const [words, stopped] of [['What files', true], ['Delete them', true], ['Can I delete 3 files', false]]) {
    const r = sidecar({ realSpoken: true, mac: true });
    r.power.wake('phrase');
    r.state.voicedLines.add('Can I delete 3 files? Say yes or no.');
    r.state.yesNoOpen.set('a', { a: trackAsk({ id: 'a', question: 'Delete 3 files?', choices: true, resolve: () => {}, now: r.clock.now, setTimer: r.clock.setTimer, clearTimer: r.clock.clearTimer }), took: true, to() {} });
    r.onVoice({ type: 'voice_take_started', take: 't1' });
    r.onVoice({ type: 'voice_state', state: 'listening', mode: 'handsfree', via: 'ask', take: 't1' });
    r.state.cutTake = true;
    r.speechActions.length = 0;
    r.onVoice({ type: 'voice', text: words, take: 't1' });
    assert.equal(r.speechActions.includes('stop'), stopped, words);
    r.onVoice({ type: 'voice_state', state: 'idle', take: 't1' });
    assert.equal(Number.isFinite(r.state.resumedAt), !stopped, `${words}: the old sentence ${stopped ? 'stays cut' : 'goes on'}`);
  }
});

test('a new voice helper and mute keep the wait for a voice that is still coming', () => {
  for (const [name, end] of [['crash', (r) => r.onVoice({ type: 'voice_ready' })], ['mute', (r) => r.setMuted(true)]]) {
    const r = sidecar(), v = r.state.voiceState;
    v.send('turn'); v.send({ type: 'turn_end', how: 'done', voiced: true });
    assert.equal(v.shown, 'thinking', name);
    end(r);
    assert.equal(v.shown, 'thinking', name);
    v.send('voice_end');
    assert.equal(v.shown, 'idle', name);
  }
});

test('the Mac sleeps while a voice is due: the late voice is stopped, so it never speaks after the wait has ended', () => {
  const r = sidecar(), v = r.state.voiceState;
  v.send('turn'); v.send({ type: 'turn_end', how: 'done', voiced: true });
  r.speechActions.length = 0;
  r.clock.advance(40_000); v.tick();
  assert.deepEqual([v.shown, r.speechActions.filter((x) => x === 'stop').length], ['idle', 1]);
});

const freshLaunch = () => {
  const r = sidecar({ mac: true, realSpoken: true, launched: true });
  Object.assign(r.state.config, { sound: true, autoListen: true, listenEvery: true, wakeWord: true, clapTalk: true });
  r.state.phraseOn = () => true;
  r.state.clapTalkOn = () => true;
  return r;
};
const micOpened = (r) => r.sent.filter((m) => m.type === 'listen' || m.type === 'cue');

test('opening the app with every voice setting on is quiet: asleep, listening only for the name and claps', () => {
  const r = freshLaunch();
  r.voiceConfig();
  const sent = r.sent.findLast((m) => m.type === 'voice_config');
  assert.equal(sent.asleep, true, 'the helper hears claps as a wake, never as a take');
  assert.equal(sent.clap && sent.wake, true);
  r.clock.advance(60 * 60_000);
  assert.equal(r.power.asleep, true);
  assert.deepEqual(micOpened(r), []);
  assert.deepEqual(r.logged.filter(([kind]) => kind === 'power'), []);
});

for (const [name, arrives] of [
  ['the page loads and an old overlay asks for the take after a wake', (r) => r.route({ type: 'auto_listen', turn: 'wake' })],
  ['the page reconnects with the follow-up of a turn from before the quit', (r) => r.route({ type: 'auto_listen', turn: 3 })],
  ['the page ends a chat turn from before the quit', (r) => r.onLocalChat({ id: 7, active: false })],
  ['the voice helper starts', (r) => r.onVoice({ type: 'voice_ready' })],
  ['the voice helper starts again with the last take still open', (r) => { r.onVoice({ type: 'voice_ready' }); r.voiceState('idle'); r.onVoice({ type: 'voice_ready' }); }],
  ['Stop is pressed right after opening', (r) => r.menuAction('stop')],
]) test('after a launch nothing starts to listen when ' + name, () => {
  const r = freshLaunch();
  arrives(r);
  r.clock.advance(30_000);
  assert.equal(r.power.asleep, true);
  assert.deepEqual(micOpened(r), []);
});

test("after a launch each of the owner's own acts still wakes Hydra", () => {
  for (const [from, act] of [
    ['web', (r) => r.route({ type: 'orb_listen', from: 'web' })],
    ['web', (r) => r.route({ type: 'agent_power', on: true, from: 'web' })],
    ['orb', (r) => r.route({ type: 'agent_power', on: true, from: 'orb' })],
    ['clap', (r) => r.route({ type: 'agent_power', on: true, from: 'clap' })],
    ['phrase', (r) => r.route({ type: 'agent_power', on: true, from: 'phrase' })],
    ['panel', (r) => r.menuAction('power:wake')],
    ['talk', (r) => r.onLocalChat({ id: 1, active: true })],
  ]) {
    const r = freshLaunch();
    act(r);
    assert.equal(r.power.asleep, false, from);
    assert.equal(r.logged.find(([kind]) => kind === 'power')?.[1].why, from);
  }
});
