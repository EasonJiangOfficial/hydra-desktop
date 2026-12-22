import { commandWords } from './voice-launch.mjs';

const WORDS = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve', 'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen'];
const TENS = ['twenty', 'thirty', 'forty', 'fifty', 'sixty', 'seventy', 'eighty', 'ninety'];
const DAY = 86_400_000;

function number(text) {
  const clean = text.trim().replace(/,(?=\d{3}\b)/g, '').replace(/^a hundred$/, '100');
  if (/^-?\d+(?:\.\d+)?$/.test(clean)) return Number(clean);
  if (WORDS.includes(clean)) return WORDS.indexOf(clean);
  const [tens, unit] = clean.split(/[ -]/);
  if (!TENS.includes(tens) || (unit && !(WORDS.indexOf(unit) > 0 && WORDS.indexOf(unit) < 10)) || clean.split(/[ -]/).length > 2) return null;
  return (TENS.indexOf(tens) + 2) * 10 + (unit ? WORDS.indexOf(unit) : 0);
}

function sum(words) {
  const share = words.match(/^(.+?) ?(?:%|percent) of (.+)$/);
  const [a, op, b] = share ? [share[1], '%', share[2]]
    : (words.match(/^(.+?) (plus|minus|times|multiplied by|x|divided by|over|[+*/×÷-]) (.+)$/) ?? []).slice(1);
  if (!op) return null;
  const left = number(a), right = number(b);
  if (left === null || right === null) return null;
  const value = op === '%' ? left * right / 100 : ['plus', '+'].includes(op) ? left + right : ['minus', '-'].includes(op) ? left - right
    : ['times', 'multiplied by', 'x', '*', '×'].includes(op) ? left * right : right === 0 ? null : left / right;
  if (value === null) return 'You can’t divide by zero.';
  const shown = Math.round(value * 1e4) / 1e4;
  return `${Number(value.toPrecision(12)) === shown ? '' : 'About '}${shown.toLocaleString('en-US', { maximumFractionDigits: 4 })}.`;
}

/** Answers that need no model: the clock, the date, simple sums and counts Hydra already holds. Null for anything else. */
export function quickAnswer(text, { now = new Date(), battery, held = {} } = {}) {
  const words = commandWords(text)?.replace(/[’]/g, "'").replace(/^(?:so|and|hey),? /, '');
  if (!words) return null;
  const clock = () => now.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
  const day = (offset) => new Date(now.getTime() + offset * DAY).toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' });
  if (/^(?:what(?:'s| is) the time|what time is it|tell me the time|do you know what time it is)(?: now)?$/.test(words)) return `It’s ${clock()}.`;
  const date = words.match(/^(?:what(?:'s| is)(?: the)? (?:date|day)(?: is it)?(?: (today|tomorrow))?|what day is (?:it|today)(?: today)?|what(?:'s| is) (today|tomorrow)(?:'s date)?)$/);
  if (date) {
    const next = (date[1] ?? date[2]) === 'tomorrow';
    return `${next ? 'Tomorrow is' : 'It’s'} ${day(next ? 1 : 0)}.`;
  }
  if (/^(?:what(?:'s| is) (?:my|the) battery(?: at| level| percentage)?|how much battery (?:do i have|is) left|how(?:'s| is) my battery)$/.test(words)) {
    const level = battery?.();
    return level ? `${level.percent} percent${level.charging ? ', and charging' : ''}.` : null;
  }
  if (/^(?:are you (?:still )?there|(?:can you )?hear me|you there|hello)$/.test(words)) return 'I’m here.';
  if (/^(?:thanks|thank you|thank you very much|thanks a lot|cheers)$/.test(words)) return 'Any time.';
  const count = words.match(/^how many (things|tasks|items|reminders|agents|notifications) (?:do i have|are there|are on my list|are running|are left)(?: (?:on my list|today|left|running|right now|now))?$/);
  if (count) {
    const value = held[{ things: 'list', tasks: 'list', items: 'list' }[count[1]] ?? count[1]]?.();
    return Number.isSafeInteger(value) ? `${value === 0 ? 'None' : value}${value === 1 ? `, just one` : ''}.`.replace('1, just one', 'Just one') : null;
  }
  const maths = words.match(/^(?:what(?:'s| is)|how much is|calculate) (.+)$/);
  return maths ? sum(maths[1]) : null;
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
