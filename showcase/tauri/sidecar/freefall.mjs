import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { join } from 'node:path';
import { existsSync, readdirSync } from 'node:fs';
import { checkOpen, checkUrl, isPasswordApp, SAFE } from './safety.mjs';
import { inBrowser } from './hardlimits-core.mjs';
import { commandWords, launchTargets, resolveLaunch, voiceAction, browserCommand, hydraDestination } from './voice-launch.mjs';

const worker = `
import asyncio, json, sys
from freefall.decide.local import LocalDecider
from freefall.decide.base import addressed_to_agent, risk
decider = LocalDecider()
loop = asyncio.new_event_loop()
from freefall.instant import match
from freefall.audio.utterance import clean_transcript, is_stop
for line in sys.stdin:
    result = None
    try:
        data = json.loads(line)
        if isinstance(data, dict):
            text = clean_transcript(data["decide"])
            addressed, risk_level = loop.run_until_complete(decider.decide([addressed_to_agent(), risk()], text=text))
            print(json.dumps(dict(addressed=addressed.probability > 0.5, risky=risk_level.score >= 4, stop=is_stop(text))), flush=True)
            continue
        text = clean_transcript(data)
        intent = None if is_stop(text) else match(text, platform="macos")
        if intent and intent.kind in ("press", "open", "scroll"):
            result = [intent.kind, intent.text, intent.keys, intent.dy, intent.pages]
    except (ValueError, TypeError):
        pass
    print(json.dumps(result), flush=True)
`;

const ANSWER_MS = 1000;
const COLD_ANSWER_MS = 3000;
const START_MS = 20_000;

export function freefallWorker(home, launch = spawn) {
  const python = join(home, 'Library/Application Support/Hydra/Freefall/67d37571/bin/python');
  let child, startedAt = 0, ready = false, disabled = false;
  const pending = new Set();
  function retire(proc) {
    if (!proc || proc !== child) return;
    child = null;
    proc.kill();
    for (const resolve of pending) resolve(null);
    pending.clear();
  }
  function close() {
    disabled = true;
    retire(child);
  }
  function start() {
    if (disabled || child) return;
    if (!existsSync(python)) return close();
    try {
      child = launch(python, ['-I', '-B', '-u', '-c', worker], {
        cwd: '/', env: { PATH: '/usr/bin:/bin' }, stdio: ['pipe', 'pipe', 'ignore'],
      });
    } catch { return; }
    const proc = child;
    ready = false;
    startedAt = Date.now();
    const failed = () => retire(proc);
    proc.once('error', failed);
    proc.once('exit', failed);
    proc.stdin.on('error', failed);
    createInterface({ input: proc.stdout }).on('line', line => {
      if (proc !== child) return;
      const [resolve] = pending;
      if (!resolve) return failed();
      ready = true;
      try { resolve(JSON.parse(line)); }
      catch { return failed(); }
      pending.delete(resolve);
    });
  }
  function recognize(text, signal) {
    start();
    if (!child || signal.aborted) return null;
    const response = Promise.withResolvers();
    const proc = child;
    const timeout = setTimeout(() => {
      if (ready || Date.now() - startedAt > START_MS) retire(proc);
      else response.resolve(null);
    }, ready ? ANSWER_MS : COLD_ANSWER_MS);
    const abort = () => response.resolve(null);
    signal.addEventListener('abort', abort, { once: true });
    pending.add(response.resolve);
    child.stdin.write(JSON.stringify(text) + '\n');
    return response.promise.finally(() => {
      clearTimeout(timeout);
      signal.removeEventListener('abort', abort);
    });
  }
  const decide = (text, signal) => recognize({ decide: text }, signal);
  return { start, recognize, close, decide, python };
}

const shortcuts = new Map([
  ['control+tab', 'next tab'], ['control+shift+tab', 'previous tab'],
  ['cmd+t', 'new tab'], ['cmd+[', 'go back'], ['cmd+]', 'go forward'],
  ['cmd+r', 'reload the page'], ['cmd+=', 'zoom in'], ['cmd+-', 'zoom out'],
]);

function instruction(input, app) {
  if (typeof input !== 'string' || input.length > 512 || /[\x00-\x1f\u2028\u2029]/.test(input)) return '';
  const text = input.trim().replace(/[.!?]+$/, '').replace(/ +/g, ' ');
  if (app && !inBrowser(app) && !isPasswordApp(app) && /^[\p{L}\p{N}][\p{L}\p{N} +&.-]*$/u.test(app) &&
      text.toLowerCase() === 'close' + app.toLowerCase()) return 'close ' + app;
  const revised = text.match(/^(?:actually|instead|no|i meant|scratch that)[, ]+((?:open|launch|show|switch to|go to|navigate to|focus|select|click|scroll|bring up) .+)$/i);
  if (revised) return revised[1].replace(/ instead$/i,'');
  const correction = text.match(/^(?:open|go to|navigate to|show|switch to) .+?[, ]+(?:actually|no|i meant|instead)[, ]+(.+)$/i);
  if (!correction) return text;
  const target = correction[1].replace(/ instead$/i, '');
  return /^(?:open|go to|navigate to|show|switch to) /i.test(target) ? target : 'open ' + target;
}

function canonical(words, intent) {
  if (!intent || hydraDestination(words) || launchTargets(words) || browserCommand(words)) return words;
  const [kind, name, keys, dy, pages] = intent;
  if (kind === 'open') return 'open ' + name.replace(/^https:\/\//, '').replace(/\/$/, '');
  if (kind === 'press' && !/^press\b/i.test(words)) return shortcuts.get(keys.join('+')) ?? words;
  if (kind === 'scroll' && !pages && Math.abs(dy) === 360) return dy > 0 ? 'scroll down' : 'scroll up';
  return words;
}

const site = target => /^https:\/\/[a-z0-9.-]+\/$/.test(target) && checkUrl(target).level === SAFE;

function installedApp(name) {
  if (!/^[\p{L}\p{N}][\p{L}\p{N} +&.-]{0,59}$/u.test(name) || isPasswordApp(name)) return;
  for (const dir of ['/Applications', '/System/Applications', '/System/Applications/Utilities']) {
    if (!existsSync(dir)) continue;
    const app = readdirSync(dir, { withFileTypes: true }).find(file =>
      file.isDirectory() && file.name.toLowerCase() === name.toLowerCase() + '.app');
    if (app) return app.name.slice(0, -4);
  }
}

export function confirmed(action, result) {
  if (action.name === 'open') return result === 'Opened ' + action.args.target + '.';
  if (action.name === 'hydra_show') return result === 'Shown.';
  if (action.name === 'manage_app') return /^Done: .+/.test(result);
  return action.name === 'act_in_app' && /^In .+: .+/.test(result);
}

export function createLiveActions({ recognize, current, signal, home, hands, execute, plan, dialogue, onPending, findApp = installedApp }) {
  let latest = '', revision = 0, pending = Promise.resolve(), closed = false;
  const receipts = [];
  let task, blocked, dispatching, inFlight;
  function announce() {
    if (!inFlight || inFlight.input !== latest || signal.aborted || !current()) return;
    const receipt = inFlight;
    const {name,args} = receipt.action;
    onPending?.(name === 'manage_app' && args.do === 'close' ? 'close' : name, () => inFlight === receipt && receipt.input === latest);
  }
  async function executePlan(action, words, bound) {
    if (bound.aborted || !current()) return;
    const key = JSON.stringify([action.name, action.args]);
    const last = receipts.at(-1);
    if (last?.key === key && last.input !== words) return last.result;
    const receipt = { input: words, words, key, action, ok:false };
    receipts.push(receipt);
    dispatching = Promise.resolve(execute(action, words, bound));
    try {
      receipt.result = await dispatching;
      receipt.ok = confirmed(action, receipt.result);
      return receipt.result;
    } finally { dispatching = null; }
  }
  const cancelled = { cancelled: true };
  function startPlan(text, within) {
    const controller = new AbortController();
    const life = AbortSignal.any([signal, controller.signal]);
    const final = Promise.withResolvers();
    const stopped = Promise.withResolvers();
    const committed = () => closed && !life.aborted;
    const stop = () => { stopped.resolve(cancelled); final.resolve(false); };
    life.addEventListener('abort', stop, { once: true });
    const previous = receipts.filter(r => r.ok).map(r => r.action);
    const job = { controller, final };
    task = job;
    if (closed) final.resolve(true);
    const work = async () => plan({ text, signal: life, final: final.promise, committed, previous, within,
      current: () => !life.aborted && current(), execute: executePlan });
    job.result = Promise.race([work(), stopped.promise]).catch(() => null)
      .finally(() => life.removeEventListener('abort', stop));
  }
  async function apply(input, version) {
    const valid = () => !signal.aborted && current() && revision === version;
    if (dispatching) await dispatching.catch(() => null);
    if (!input || !valid()) return;
    const rawTargets = launchTargets(input);
    const app = dialogue?.app?.();
    const destination = commandWords(input)?.match(/^(?:go to|navigate to|take me to|switch to) (.+)$/)?.[1];
    if (plan && app && destination && !findApp(destination) && !rawTargets && !browserCommand(input) && !hydraDestination(input) &&
        !/\b(?:browser|website|https?|www)\b|\.[a-z]{2,}\b/.test(destination)) {
      startPlan(input, app);
      return;
    }
    const intent = rawTargets || commandWords(input)?.startsWith('close ') || browserCommand(input) || hydraDestination(input) ? null : await recognize(input, signal);
    const words = canonical(input, intent);
    if (!valid()) return;
    const targets = launchTargets(words);
    if (targets?.length > 1) {
      const launches = await resolveLaunch(targets,hands);
      if (!launches || launches.some(t => isPasswordApp(t) || checkOpen(t,home).level !== SAFE)) return;
      for (const target of launches) {
        if (!valid()) return;
        const prior = receipts.find(r => r.action.name === 'open' && r.action.args.target === target);
        if (prior) { prior.input = input; continue; }
        await executePlan({name:'open',args:{target}},input,signal);
        if (!receipts.at(-1)?.ok) return;
      }
      return;
    }
    let target = targets?.length === 1 && (await resolveLaunch(targets, hands))?.[0];
    const other = !target && await voiceAction(words, hands, true, signal);
    if (!target && !other && intent?.[0] === 'open') {
      const name = intent[1];
      const url = URL.parse(name);
      if (url && site(url.href) && url.hostname.includes('.')) target = url.href;
      else if (!url) target = findApp(name);
    }
    if (!target && !other) {
      const app = input.match(/^(?:open|launch|switch to|bring up|show) (?:the )?(.+?)(?: app)?$/i);
      if (app) target = findApp(app[1]);
    }
    if (target && (isPasswordApp(target) || checkOpen(target, home).level !== SAFE)) return;
    const action = target ? { name: 'open', args: { target } } : other;
    if (!valid()) return;
    if (action?.error) blocked = action.error;
    if (!action || action.error) {
      if (plan && !action?.error && !browserCommand(input)) startPlan(input);
      return;
    }
    if (action.name === 'act_in_app') {
      const [step] = action.args.steps;
      if (step.do === 'key' && !action.browserGuard) return;
    }
    const key = JSON.stringify([action.name, action.args]);
    const last = receipts.at(-1);
    if (last?.key === key) { last.input = input; return; }
    const previous = last?.action.args.target;
    const replace = last?.ok && last.action.name === 'open' && site(previous) && target && site(target);
    const refocus = last?.ok && last.action.name === 'open' && target && !site(previous);
    if (last && !replace && !refocus && !(last.action.name === 'hydra_show' && action.name === 'hydra_show')) return;
    const receipt = { input, words, key, action, ok: false };
    if (replace) {
      const front = await hands('locate', 'front');
      if (!valid()) return;
      receipts.push(receipt);
      if (!front?.browserGuard || front.browserGuard !== last.guard || front.window?.id !== last.window ||
          front.window?.app !== last.app || front.window?.url !== previous) return;
      const { id: window, app } = front.window;
      receipt.ok = (await hands('replace-site', JSON.stringify({ window, app, previous, next: target, browserGuard: front.browserGuard }), signal, words))?.ok === true;
    } else {
      receipts.push(receipt);
      const work = execute(action, words, signal);
      inFlight = receipt;
      if (closed) announce();
      let result;
      try { result = await work; }
      finally { inFlight = null; }
      receipt.result = result;
      receipt.ok = confirmed(action, result);
      if (receipt.ok && action.args.steps?.[0]?.key === 'cmd+w' && result.endsWith(': closed tab.')) {
        action.reply = 'Closed the tab.';
      }
    }
    if (receipt.ok && target && site(target) && !signal.aborted) {
      const front = await hands('locate', 'front').catch(() => null);
      if (front?.browserGuard && front.window?.url === target) {
        receipt.guard = front.browserGuard;
        receipt.window = front.window.id;
        receipt.app = front.window.app;
      }
    }
  }
  const spoken = value => value.replace(/[.,!?;:…]+(?=\s|$)/g, '');
  const unchanged = input => latest === input || !!task && spoken(latest) === spoken(input);
  function feed(text) {
    const input = instruction(text, dialogue?.app?.());
    if (closed || unchanged(input) || signal.aborted) return pending;
    task?.controller.abort();
    task = null;
    blocked = null;
    latest = input;
    const version = ++revision;
    pending = pending.then(() => apply(input, version)).catch(() => {
      if (receipts.length) receipts.at(-1).ok = false;
    });
    return pending;
  }
  async function finish(text) {
    const said = instruction(text, dialogue?.app?.());
    const input = unchanged(said) ? latest : said;
    const done = feed(text);
    closed = true;
    announce();
    task?.final.resolve(true);
    await done;
    if (task) {
      const result = await task.result;
      if (result) return result;
    }
    if (plan && signal.aborted) return cancelled;
    const last = receipts.at(-1);
    if (!last && blocked) return {failed:true,reply:blocked};
    if (!last || !input) return null;
    const targets = launchTargets(input);
    if (last.input !== input && !(targets?.length === 1 && targets[0] === last.action.args.target)) {
      return { previous: last.ok ? JSON.stringify([last.action.name, last.action.args]) : null, opened: last.ok && last.action.name === 'open' ? last.action.args.target : null };
    }
    if (targets?.length === 2 && receipts.length === 2 && receipts.every(r=>r.ok && r.action.name === 'open')) {
      const labels = receipts.map(r => site(r.action.args.target) ? 'the site' : r.action.args.target);
      return {failed:false,reply:'Opened ' + labels.join(' and ') + '.'};
    }
    const target = last.action.args.target;
    const destination = last.action.name === 'open' ? target : last.action.args.app;
    const app = last.ok && destination && !URL.canParse(destination) && !inBrowser(destination) ? destination : null;
    const label = last.action.reply ?? (last.action.name !== 'open' ? 'Done.' : site(target) ? 'Opened the site.' : 'Opened ' + target + '.');
    const revised = /^(?:actually|instead|no|i meant|scratch that)[, ]/i.test(text) || receipts.length > 1;
    const reply = revised && app ? 'Switched to ' + app + ' instead.' : label;
    return { ...(app && {app}), failed: !last.ok, reply: last.ok ? reply : 'I couldn’t verify that action. Please try again.' };
  }
  return { feed, finish };
}
