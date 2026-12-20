import { randomUUID } from 'node:crypto';
import { inBrowser } from './hardlimits-core.mjs';

const applications = ['Finder', 'Safari', 'Google Chrome', 'Firefox', 'Aside', 'Notes', 'Calendar', 'Reminders', 'Music', 'Calculator', 'Mail', 'Maps', 'Photos', 'Messages', 'FaceTime', 'Preview', 'browser'];
const names = new Map(applications.map(name => [name.toLowerCase(), name]));
names.set('chrome', 'Google Chrome');
names.set('web browser', 'browser');

export function launchTargets(text) {
  if (typeof text !== 'string' || /[\r\n]/.test(text)) return null;
  const command = text.trim().toLowerCase().match(/^(?:(?:can|could|would) you )?(?:please )?(?:open|launch) (.+?)[.?!]?$/);
  if (!command) return null;
  const parts = command[1].split(/ and (?:then )?(?:(?:open|launch) )?/);
  const targets = parts.map(part => names.get(part.replace(/^(?:my|the) /, '')));
  return targets.length <= 2 && targets.every(Boolean) && new Set(targets).size === targets.length ? targets : null;
}

export async function resolveLaunch(targets, hands) {
  if (!targets?.includes('browser')) return targets;
  const browser = await hands('default-browser').catch(() => null);
  if (!browser?.ok || typeof browser.app !== 'string' || !inBrowser(browser.app)) return null;
  return [...new Set(targets.map(name => name === 'browser' ? browser.app : name))];
}

export async function* launchEvents(targets, open, signal) {
  const opened = [];
  for (const target of targets) {
    signal.throwIfAborted();
    const toolCallId = randomUUID(), args = { target };
    yield { type: 'tool_call_start', toolCallId, name: 'open', args };
    signal.throwIfAborted();
    const start = Date.now();
    let ok = false;
    try {
      const result = await open(args, { signal });
      ok = result === `Opened ${target}.`;
    } catch {
      signal.throwIfAborted();
    }
    signal.throwIfAborted();
    const line = ok ? `Opened ${target}.` : `I couldn’t confirm that ${target} opened.`;
    yield { type: 'tool_call_end', toolCallId, name: 'open', isError: !ok, result: line, durationMs: Date.now() - start };
    if (!ok) {
      yield { type: 'text_delta', text: opened.length ? `Opened ${opened[0]}. ${line}` : line };
      return;
    }
    opened.push(target);
  }
  yield { type: 'text_delta', text: `Opened ${opened.join(' and ')}.` };
}
