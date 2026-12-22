import { asciiDigits, credentialLabel, credentialTurn, preciseTyped, signinPage, typedCredential } from './hardlimits-core.mjs';

export const KEPT_HERE = 'That sounded like a card number, a password or a code, so I kept it on this Mac. Type it in yourself, and I can do the rest.';

const DIGITS = [
  'zero null cero nul nolla sıfır ноль нуль 零 〇 ゼロ 영',
  'one uno eins um één jeden bir один 一 いち 일',
  'two dos zwei deux dois duas due twee dwa iki два две 二 两 兩 に 이',
  'three tres drei trois três tre drie trzy üç три 三 さん 삼',
  'four cuatro vier quatre quatro quattro cztery dört четыре 四 よん 사',
  'five cinco fünf cinq cinque vijf pięć beş пять 五 ご 오',
  'six seis sechs sei zes sześć altı шесть 六 ろく 육',
  'seven siete sieben sept sete sette zeven siedem yedi семь 七 なな 칠',
  'eight ocho acht huit oito otto osiem sekiz восемь 八 はち 팔',
  'nine nueve neun neuf nove negen dziewięć dokuz девять 九 きゅう 구',
];
const NUMBER = new Map(DIGITS.flatMap((row, n) => row.split(' ').map((word) => [word, String(n)])));
'ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen'.split(' ').forEach((word, i) => NUMBER.set(word, String(10 + i)));
const TENS = new Map('twenty thirty forty fifty sixty seventy eighty ninety'.split(' ').map((word, i) => [word, i + 2]));
const TIMES = new Map([['double', 2], ['triple', 3]]);
const HAN_DIGITS = /[零〇一二两兩三四五六七八九]{2,}/g;

const wordsOf = (text) => asciiDigits(text).toLowerCase().replace(HAN_DIGITS, (run) => ` ${[...run].join(' ')} `).match(/[\p{L}\p{M}\p{N}']+/gu) ?? [];

/** The words with numbers said one after another joined: "forty two four two" is "4242". */
export function numbersJoined(text) {
  const words = wordsOf(text), out = [];
  let run = '', times = 1, last = false;
  const close = () => { if (run) out.push(run); run = ''; times = 1; };
  for (let i = 0; i < words.length; i++) {
    const word = words[i];
    if (TIMES.has(word)) { times = TIMES.get(word); continue; }
    let digits = /^\d+$/.test(word) ? word : NUMBER.get(word) ?? (run && /^(?:oh|o)$/.test(word) ? '0' : null);
    if (TENS.has(word)) {
      const unit = NUMBER.get(words[i + 1]);
      digits = `${TENS.get(word)}${unit > 0 && unit.length === 1 ? words[++i] && unit : 0}`;
    }
    if (digits === null) { close(); out.push(word); continue; }
    run += digits.repeat(times);
    times = 1;
  }
  close();
  return out.join(' ');
}

/** Words that hold a card number, a key or a password. They never go to a model that is not on this Mac. */
export function secretSaid(text, { typed = false } = {}) {
  if (typed) return !!preciseTyped(text);
  return !!(typedCredential(text) || typedCredential(numbersJoined(text)));
}

/** An unfinished sentence that may still become one: any number, or a word for a password, a code or a sign-in. */
export function maySaySecret(text) {
  const words = wordsOf(text).filter((word) => !/^(?:me|us|my|the|a|an|this|that|our|your)$/.test(word));
  if (/\d/.test(asciiDigits(text)) || secretSaid(text) || credentialTurn(text) || credentialLabel(text)) return true;
  return words.some((word, i) => {
    if (TENS.has(word) || TIMES.has(word)) return true;
    if (NUMBER.has(word) && (NUMBER.get(word) !== '1' || i === words.length - 1 || NUMBER.has(words[i + 1]))) return true;
    const pair = `${word} ${words[i + 1] ?? ''}`.trim();
    return credentialLabel(word) || credentialLabel(pair) || signinPage(pair);
  });
}
