import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { join } from 'node:path';
import { existsSync, readdirSync } from 'node:fs';
import { checkOpen, checkUrl, isPasswordApp, SAFE } from './safety.mjs';
import { launchTargets, resolveLaunch, voiceAction, browserCommand } from './voice-launch.mjs';

const worker = `
import json, sys
from freefall.instant import match
from freefall.audio.utterance import clean_transcript, is_stop
for line in sys.stdin:
    result = None
    try:
        text = clean_transcript(json.loads(line))
        intent = None if is_stop(text) else match(text, platform="macos")
        if intent and intent.kind in ("press", "open", "scroll"):
            result = [intent.kind, intent.text, intent.keys, intent.dy, intent.pages]
    except (ValueError, TypeError):
        pass
    print(json.dumps(result), flush=True)
`;

export function freefallWorker(home, launch = spawn) {
  const python = join(home, 'Library/Application Support/Hydra/Freefall/67d37571/bin/python');
  let child, disabled = false;
  const pending = new Set();
  function close() {
    disabled = true;
    child?.kill();
    for (const resolve of pending) resolve(null);
    pending.clear();
  }
  function start() {
    if (disabled || child) return;
    if (!existsSync(python)) return close();
    try {
      child = launch(python, ['-I', '-B', '-u', '-c', worker], {
        cwd: '/', env: { PATH: '/usr/bin:/bin' }, stdio: ['pipe', 'pipe', 'ignore'],
      });
    } catch { return close(); }
    child.once('error', close);
    child.once('exit', close);
    child.stdin.on('error', close);
    createInterface({ input: child.stdout }).on('line', line => {
      const [resolve] = pending;
      if (!resolve) return close();
      try { resolve(JSON.parse(line)); }
      catch { close(); }
      pending.delete(resolve);
    });
  }
  function recognize(text, signal) {
    start();
    if (disabled || signal.aborted) return null;
    const response = Promise.withResolvers();
    const timeout = setTimeout(close, 1000);
    const abort = () => response.resolve(null);
    signal.addEventListener('abort', abort, { once: true });
    pending.add(response.resolve);
    child.stdin.write(JSON.stringify(text) + '\n');
    return response.promise.finally(() => {
      clearTimeout(timeout);
      signal.removeEventListener('abort', abort);
    });
  }
  return { start, recognize, close };
}

const shortcuts = new Map([
  ['control+tab', 'next tab'], ['control+shift+tab', 'previous tab'],
  ['cmd+t', 'new tab'], ['cmd+[', 'go back'], ['cmd+]', 'go forward'],
  ['cmd+r', 'reload the page'], ['cmd+=', 'zoom in'], ['cmd+-', 'zoom out'],
]);

function instruction(input) {
  if (typeof input !== 'string' || input.length > 512 || /[\x00-\x1f\u2028\u2029]/.test(input)) return '';
  const text = input.trim().replace(/[.!?]+$/, '').replace(/ +/g, ' ');
  const correction = text.match(/^(?:open|go to|navigate to|show|switch to) .+?[, ]+(?:actually|no|i meant|instead)[, ]+(.+)$/i);
  if (!correction) return text;
  const target = correction[1].replace(/ instead$/i, '');
  return /^(?:open|go to|navigate to|show|switch to) /i.test(target) ? target : 'open ' + target;
}

function canonical(words, intent) {
  if (!intent || launchTargets(words) || browserCommand(words)) return words;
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

export function createLiveActions({ recognize, current, signal, home, hands, execute, findApp = installedApp }) {
  let latest = '', revision = 0, pending = Promise.resolve(), closed = false;
  const receipts = [];
  async function apply(input, version) {
    const valid = () => !signal.aborted && current() && revision === version;
    if (!input || !valid()) return;
    const intent = await recognize(input, signal);
    const words = canonical(input, intent);
    if (!valid()) return;
    const targets = launchTargets(words);
    let target = targets?.length === 1 && (await resolveLaunch(targets, hands))?.[0];
    const other = !target && await voiceAction(words, hands, true);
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
    if (!action || action.error || !valid()) return;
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
      const result = await execute(action, words, signal);
      receipt.ok = action.name === 'open' ? result === 'Opened ' + target + '.' :
        action.name === 'hydra_show' ? result === 'Shown.' :
        action.name === 'manage_app' ? /^Done: .+/.test(result) : /^In .+: .+/.test(result);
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
  function feed(text) {
    const input = instruction(text);
    if (closed || latest === input || signal.aborted) return pending;
    latest = input;
    const version = ++revision;
    pending = pending.then(() => apply(input, version)).catch(() => {
      if (receipts.length) receipts.at(-1).ok = false;
    });
    return pending;
  }
  async function finish(text) {
    const input = instruction(text);
    const done = feed(text);
    closed = true;
    await done;
    const last = receipts.at(-1);
    if (!last || !input) return null;
    const targets = launchTargets(input);
    if (last.input !== input && !(targets?.length === 1 && targets[0] === last.action.args.target)) {
      return { previous: last.ok ? JSON.stringify([last.action.name, last.action.args]) : null, opened: last.ok && last.action.name === 'open' ? last.action.args.target : null };
    }
    const target = last.action.args.target;
    const label = last.action.reply ?? (site(target) ? 'Opened the site.' : 'Opened ' + target + '.');
    return { failed: !last.ok, reply: last.ok ? label : 'I couldn’t verify that action. Please try again.' };
  }
  return { feed, finish };
}
