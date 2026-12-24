import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { homedir } from 'node:os';
import { BLOCK, checkWindow, isPasswordApp } from './safety.mjs';
import { moneySurface, signinPage } from './hardlimits-core.mjs';
import { displayWords } from './otherscreen.mjs';
import { ourId, secretSaid, withoutSecrets } from './leaves-mac.mjs';

export const PRIVATE = '(private window)';
/** Titles and addresses of vaults, sign-in pages and banks never reach a model; the window itself can still be moved or closed. */
export function shownTitle(window, home = homedir()) {
  const verdict = checkWindow(window, home);
  return verdict.level === BLOCK || verdict.vault || verdict.secret || isPasswordApp(window.app) || moneySurface(window) || signinPage([window.title, window.url]) || secretSaid(window.title ?? '') ? PRIVATE : String(window.title ?? '').slice(0, 120);
}
/** The Mac's own words about a window (“its title”), without a title that is private. */
export const withoutTitles = (text, app) => text.replace(/“([^“”]*)”/g, (all, title) => (shownTitle({ app, title }) === PRIVATE ? PRIVATE : all));
const secretAddress = /[?&#][^=]*(?:token|key|code|secret|session|auth|sig)[^=]*=/i;
const address = (url) => {
  const at = URL.parse(url ?? '');
  return !at || !/^https?:$/.test(at.protocol) ? '' : (at.host + (at.pathname === '/' ? '' : at.pathname) + (secretAddress.test(url) ? '' : at.search)).slice(0, 160);
};

const dayText = (date) => `${date.toLocaleDateString('en-US', { weekday: 'long' })} ${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
/** A model on a server may live in another day by now. */
export function todayLine(now = new Date()) {
  const next = new Date(now);
  next.setDate(next.getDate() + 1);
  return `Today is ${dayText(now)}, tomorrow is ${dayText(next)}. Count every date from these.`;
}

const FRESH_MS = 3000;
/** The hands helper's `watch`: one line per change on screen, and one whenever it is asked. */
export function createScreenWatch({ command, launch = spawn, log = () => {}, changed = () => {}, waitMs = 700, now = Date.now }) {
  let child = null, latest = null, asked = 0, at = 0;
  const waiting = new Map();
  function stop() {
    const old = child;
    child = null; latest = null;
    old?.stdin.end();
    for (const done of waiting.values()) done(null);
    waiting.clear();
  }
  function start() {
    if (child || !command) return;
    const mine = child = launch(command, ['watch'], { stdio: ['pipe', 'pipe', 'ignore'] });
    const gone = () => { if (child === mine) { log('watch_ended'); stop(); } };
    mine.once('error', gone);
    mine.once('exit', gone);
    mine.stdin.on('error', gone);
    createInterface({ input: mine.stdout }).on('line', (line) => {
      if (child !== mine) return;
      let screen;
      try { screen = JSON.parse(line); } catch { return; }
      const shows = (o) => JSON.stringify({ ...o, asked: 0, all: 0, input: 0 }), other = shows(screen) !== shows(latest);
      latest = screen;
      if (other) changed();
      at = now();
      waiting.get(screen.asked)?.(screen);
      waiting.delete(screen.asked);
    });
  }
  /** A look taken after this call; the last one known when the helper is slow. */
  function refresh() {
    start();
    if (!child) return Promise.resolve(latest);
    const id = ++asked, look = Promise.withResolvers();
    const timer = setTimeout(() => { waiting.delete(id); look.resolve(null); }, waitMs);
    waiting.set(id, look.resolve);
    child.stdin.write(`${id}\n`);
    return look.promise.then((screen) => screen ?? latest).finally(() => clearTimeout(timer));
  }
  /** What is known now when it was looked at a moment ago (the helper reports every change itself), else a look, never waited for longer than ms. */
  function soon(ms = 150) {
    if (latest && now() - at < FRESH_MS) return Promise.resolve(latest);
    const look = refresh();
    return latest ? Promise.race([look, new Promise((done) => setTimeout(done, ms, latest))]) : look;
  }
  return { start, stop, refresh, soon, get latest() { return latest; } };
}

/** The window numbers are the Mac's own, and the model names a window by them. */
export const ourWindows = (screen) => { for (const w of [...(screen?.windows ?? []), ...(screen?.minimized ?? [])]) ourId(w.id); ourId(screen?.front?.window); return screen; };
/** The names the model has read on the screen: apps, windows and tabs, without the private ones. */
export function screenNames(screen, { home } = {}) {
  const front = screen?.front, all = [...(front ? [front] : []), ...(screen?.windows ?? []), ...(screen?.minimized ?? [])];
  return [...all.flatMap((w) => [w.app, shownTitle(w, home)]), ...(front?.tabs ?? []).map((t) => shownTitle({ app: front.app, title: t.title }, home)), ...(screen?.apps ?? []).map((a) => a.app)].filter((name) => name && name !== PRIVATE);
}

const said = (value) => JSON.stringify(String(value ?? ''));
/** What "it", "the other one" and "back" can mean, as short lines. */
export function screenText(screen, { home } = {}) {
  if (!screen) return 'Screen: not known right now. Use read to look.';
  const { front } = screen, lines = [];
  ourWindows(screen);
  const place = (w) => (screen.displays > 1 && w.screen ? `, display ${w.screen}` : '');
  if (front) {
    const url = shownTitle(front, home) === PRIVATE ? '' : address(front.url);
    lines.push(`In front: ${front.app}${front.window ? `, window ${front.window} ${said(shownTitle(front, home))}` : ', no window'}${url ? `, at ${url}` : ''}${front.fullscreen ? ', full screen' : ''}${place(front)}`);
    if (front.asking) lines.push(`${front.app} is asking: ${said(withoutSecrets(front.asking.text))} Buttons: ${front.asking.buttons.join(', ')}`);
    if (front.tabs?.length) lines.push(`Its tabs: ${front.tabs.map((t, i) => `${i + 1} ${said(shownTitle({ app: front.app, title: t.title }, home).slice(0, 60))}${t.selected ? ' (this one)' : ''}`).join(', ')}`);
  }
  if (screen.displays > 1 && screen.screens?.length) {
    const words = displayWords(screen.screens.map((d) => d.bounds));
    lines.push(`Displays: ${screen.screens.map((d, i) => {
      const top = front?.screen === i + 1 && front.window ? front : screen.windows?.find((w) => w.screen === i + 1);
      return `${[i + 1, words[i], d.builtIn ? 'built-in' : ''].filter(Boolean).join(' ')}, ${top ? `on top there: ${top.window ?? top.id} ${top.app}` : 'nothing open there'}`;
    }).join('; ')}`);
  }
  const others = (screen.windows ?? []).filter((w) => w.id !== front?.window).slice(0, 14);
  if (others.length) lines.push(`Behind it, nearest first: ${others.map((w) => `${w.id} ${w.app} ${said(shownTitle(w, home).slice(0, 60))}${place(w)}`).join('; ')}`);
  if (screen.minimized?.length) lines.push(`Minimized: ${screen.minimized.map((w) => `${w.id} ${w.app} ${said(shownTitle(w, home).slice(0, 60))}`).join('; ')}`);
  const shown = new Set([...(screen.windows ?? []), ...(screen.minimized ?? [])].map((w) => w.app));
  const quiet = (screen.apps ?? []).filter((a) => !shown.has(a.app) || a.hidden).map((a) => `${a.app}${a.hidden ? ' (hidden)' : ''}`);
  if (quiet.length) lines.push(`Open with no window showing: ${quiet.slice(0, 20).join(', ')}`);
  return lines.join('\n');
}

/** The charge read ahead of the question, so asking never waits on pmset. Older than a minute counts as unknown. */
export function createBattery({ read, now = Date.now }) {
  let level = null, at = -Infinity, reading = false;
  return {
    refresh() {
      if (reading) return;
      reading = true;
      read((error, out) => {
        reading = false;
        const percent = error ? NaN : Number(String(out).match(/(\d+)%/)?.[1]);
        level = Number.isInteger(percent) ? { percent, charging: /AC Power/.test(out) } : null;
        at = now();
      });
    },
    now: () => now() - at <= 60_000 ? level : null,
  };
}
