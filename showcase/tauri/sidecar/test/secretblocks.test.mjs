import './ownhome.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createSplitSecrets, forCloud, mayLeave, secretSaid, withoutSecrets } from '../leaves-mac.mjs';
import { TAKEN_OUT } from '../secret-blocks.mjs';
import { CODES, CODES_SAID, ALONE, BIG_PAGES, KINDS, LEAKING_PAGES, LEAKS, NAMED, NORMAL, NORMAL_PAGES, SAID_IN_TWO, SAID_NORMAL, SAID_SECRET, UNNAMED_NORMAL, UNNAMED_SECRETS, UNSEEN_NORMAL, UNSEEN_SECRETS, madeUp, LOGIN_LISTS, PLAIN_LISTS } from './secrets.fixture.mjs';

const has = (text, part) => (typeof part === 'string' ? text.includes(part) : part.test(text));
const wrong = (list, bad) => list.filter(bad).map((row) => JSON.stringify(row).slice(0, 200));

test('every text that leaked in the review stays on this Mac', () => {
  assert.ok(LEAKS.length >= 142 && LEAKING_PAGES.length >= 64);
  assert.deepEqual(wrong(LEAKS, ([text, parts]) => !CODES.has(text) && parts.some((part) => has(forCloud(text), part))), []);
  assert.deepEqual(wrong(LEAKING_PAGES, ([, text, part]) => !CODES.has(text) && has(forCloud(text), part)), []);
});

test('ordinary texts and screens leave word for word, with their phone numbers, addresses, rooms, orders and dates', () => {
  assert.ok(NORMAL.length + NORMAL_PAGES.length >= 60);
  assert.deepEqual(wrong(NORMAL, (text) => forCloud(text) !== text), []);
  assert.deepEqual(wrong(NORMAL_PAGES, ([, text]) => forCloud(text) !== text), []);
});

test('a text whose only secret was a code leaves, with the code in it', () => {
  assert.ok(CODES.size >= 100);
  assert.deepEqual([...LEAKS, ...UNSEEN_SECRETS, ...LEAKING_PAGES.map(([, text, part]) => [text, [part]])].filter(([text]) => CODES.has(text)).filter(([text, parts]) => !parts.some((part) => has(forCloud(text), part)) || mayLeave(text).kept && !/[Pp]assword/.test(text)).map(([text]) => text), []);
  assert.deepEqual([...CODES_SAID].filter((text) => createSplitSecrets().hear(text).stays), []);
});

test('texts written after the filter stay or leave as they should, chats and login pairs among them', () => {
  assert.ok(UNSEEN_SECRETS.length >= 84 && UNSEEN_NORMAL.length >= 81);
  assert.deepEqual(wrong(UNSEEN_SECRETS, ([text, parts]) => !CODES.has(text) && parts.some((part) => has(forCloud(text), part))), []);
  assert.deepEqual(wrong(UNSEEN_NORMAL, (text) => forCloud(text) !== text), []);
});

test('a secret said aloud stays here, also over two sentences, and asking about one is an ordinary request', () => {
  assert.ok(SAID_NORMAL.length >= 40);
  assert.deepEqual(wrong(SAID_SECRET, (text) => !CODES_SAID.has(text) && !createSplitSecrets().hear(text).stays), []);
  assert.deepEqual(wrong(SAID_IN_TWO, ([first, second]) => { const split = createSplitSecrets(); split.hear(first); return !split.hear(second).stays; }), []);
  assert.deepEqual(wrong(SAID_NORMAL, (text) => createSplitSecrets().hear(text).stays), []);
});

test('1,500 made-up strings of each of eleven kinds never leave when something calls them a password, and a code leaves when it is called a code', () => {
  const leaked = [], codes = ['X is your code', 'code is below | X'], short = Object.keys(KINDS).filter((kind) => /^(?:\d digits|6 |ABC|8 |4-4)/.test(kind));
  assert.equal(short.length, 7);
  for (const kind of short) for (const way of codes) { const held = [...madeUp(kind, 400)].filter((code) => !forCloud(NAMED[way](code)).includes(code)); assert.ok(held.length <= 8, `${kind}, ${way}: ${held.length} of 400 held, such as ${held[0]}`); }
  let tried = 0;
  for (const kind of Object.keys(KINDS)) for (const [way, put] of Object.entries(NAMED).filter(([way]) => !codes.includes(way))) for (const code of madeUp(kind, 1500)) { tried++; if (forCloud(put(code)).includes(code)) leaked.push([kind, way, code]); }
  assert.equal(tried, 1500 * 11 * 5);
  assert.deepEqual(leaked.slice(0, 5), [], `${leaked.length} of ${tried}`);
});

test('a longer string that nobody writes by hand is taken out also when nothing names it, and what looks like a code stays in', () => {
  for (const kind of Object.keys(KINDS)) {
    const plain = /^\d digits|^6 |^ABC/.test(kind), codes = [...madeUp(kind, 400)], left = codes.filter((code) => forCloud(ALONE(code)).includes(code));
    assert.ok(plain ? left.length === codes.length : left.length / codes.length <= 0.05, `${kind}: ${left.length} of ${codes.length}, such as ${left[0]}`);
  }
});

test('a block is held whole: the title counts, the line above counts, a table counts, and so does the next row that is a block of its own', () => {
  assert.equal(forCloud('Buy paint\nWifi password\nsilver fox\nCall mom'), TAKEN_OUT);
  const notes = [{ id: 'a', title: 'Home', text: 'The door is blue.' }, { id: 'b', title: 'Router', text: 'password: silver fox' }];
  const sent = JSON.parse(forCloud(JSON.stringify({ notes })));
  assert.deepEqual(sent.notes, [notes[0], { id: 'b', kept: TAKEN_OUT }]);
  assert.equal(mayLeave(JSON.stringify({ notes })).kept, 'password');
  const table = [['Name', 'Password'], ['Ana', 'silver fox'], ['Bob', 'gold']].map((row) => row.join(' | ')).join('\n');
  assert.equal(forCloud(table), TAKEN_OUT);
});

test('in a chat the answer behind a question for a password stays with it, and later messages leave again', () => {
  const chat = (...texts) => JSON.stringify({ messages: texts.map((text, i) => ({ from: i % 2 ? 'Ana' : 'me', text })) });
  for (const [ask, answer] of [['hey whats the hulu password', 'purplecat']]) {
    const sent = JSON.parse(forCloud(chat(ask, answer, 'see you at seven in the park', 'the train is late today')));
    assert.deepEqual(sent.messages[1], { kept: TAKEN_OUT });
    assert.deepEqual(sent.messages.slice(2).map((m) => m.text), ['see you at seven in the park', 'the train is late today']);
  }
});

test('an amount or a count in a table of data leaves, and so does a number that is called a code', () => {
  const deal = JSON.stringify({ deals: [{ brand: 'Fish Audio', amount: 2500, videos: 10, views: 48213, due: '2027-01-15' }] });
  assert.equal(forCloud(deal), deal);
  assert.match(forCloud(JSON.stringify({ rows: [{ name: 'Door', code: 2500 }] })), /2500/);
});

test("what a web search found is anyone's, and leaves as it is", () => {
  const found = 'The default password is admin. Set password: admin123 on the router page.';
  assert.equal(forCloud(found, 'web_search'), found);
  assert.equal(forCloud(found, 'read_screen'), TAKEN_OUT);
});

test('the app reads a first text at the start, so the first screen in a sentence does not wait for the patterns', () => {
  assert.match(readFileSync(new URL('../sidekick.mjs', import.meta.url), 'utf8'), /if \(MAC\) setImmediate\(readFirst\);/);
  const first = (warm) => Number(execFileSync(process.execPath, ['--input-type=module', '-e', `const { forCloud, readFirst } = await import(${JSON.stringify(new URL('../leaves-mac.mjs', import.meta.url).href)}); const { BIG_PAGES } = await import(${JSON.stringify(new URL('./secrets.fixture.mjs', import.meta.url).href)}); const page = BIG_PAGES()[0][1]; ${warm ? 'readFirst();' : ''} const from = process.cpuUsage(); forCloud(page); const { user } = process.cpuUsage(from); console.log(user / 1000);`], { encoding: 'utf8' }));
  const cold = first(false), warm = first(true);
  assert.ok(warm < cold / 2, `${warm} ms after it, ${cold} ms without`);
});

test('a full screen of text is read in a few milliseconds', () => {
  const used = [], pages = BIG_PAGES().map(([, page]) => page);
  assert.ok(pages.some((page) => page.length > 10_000));
  for (const page of pages) for (let round = 0; round < 12; round++) { const text = `${page} ${round}`, from = process.cpuUsage(); forCloud(text); const { user, system } = process.cpuUsage(from); if (round > 3) used.push((user + system) / 1000); }
  used.sort((a, b) => a - b);
  assert.ok(used[used.length >> 1] < 15, `median ${used[used.length >> 1]} ms of this Mac's own time`);
});

test('a login or a wallet that nothing calls one is known by how people write it down, and ordinary notes beside it leave', () => {
  assert.deepEqual(wrong(UNNAMED_SECRETS, ([text, part]) => has(forCloud(text), part)), []);
  assert.deepEqual(wrong(UNNAMED_NORMAL, (text) => forCloud(text) !== text), []);
});

test('a list of logins stays by its shape, for the voice and for the full agent, and other tables go', () => {
  const ways = [(text) => forCloud(text), (text) => withoutSecrets(text, { found: true })];
  assert.deepEqual(LOGIN_LISTS.filter(([text, word]) => ways.some((way) => way(text).includes(word))).map(([text]) => text), []);
  assert.deepEqual(PLAIN_LISTS.filter((text) => ways.some((way) => way(text) !== text)), []);
});

test('saved codes stay in one sentence too, and when only some of them are marked used', () => {
  const digits = ['8273 1928', '1123 5813', '3344 1029'], shapes = [digits, digits.map((code) => code.replace(' ', '')), ['482913', '771204', '905518'], ['ab12-cd34', 'ef56-gh78', 'kq91-zz27'], ['jbtkq-wmzrx', 'plvdh-qqtsn', 'xkcfg-ywbrt']];
  const pages = shapes.flatMap((codes) => [`My codes are ${codes.join(' and ')}`, `my codes are ${codes.join(' and ')} and\u2026`, `Codes\n${codes[0]}   ${codes[1]}\n${codes[2]}`].map((text) => [text, codes]));
  pages.push(...shapes.slice(0, 4).map((codes) => [`Backup\n${codes[0]} used\n${codes[1]}\n${codes[2]}`, codes]), ...shapes.slice(0, 4).map((codes) => [`Backup\n${codes[0]}\n${codes[1]} (used)\n${codes[2]} (used)`, codes]));
  assert.deepEqual(pages.filter(([text, codes]) => codes.some((code) => forCloud(text).includes(code))).map(([text]) => text), []);
  const plain = ['Your code is 482913 and it runs out in 10 minutes', 'my code is 482913 and my room is 1204', 'the QR code and the follow-up and the check-in', 'Orders\n100234 shipped\n100235 packed\n100236 shipped', 'Zip code 60614 and 60657'];
  assert.deepEqual(plain.filter((text) => forCloud(text) !== text), []);
});

test("a wallet's words stay in capitals and over several lines, on a page and out loud", () => {
  const words = 'legal winner thank year wave sausage worth useful legal winner thank yellow'.split(' '), all = words.join(' ');
  const ways = [all.toUpperCase(), `${words.slice(0, 6).join(' ')}\n${words.slice(6).join(' ')}`, words.join('\n'), words.map((word, i) => `${i + 1}. ${word}`).join('\n'), `Text on screen: Wallet | ${words.map((word, i) => `${i + 1}. ${word}`).join(' | ')}`, `okay it is ${all.toUpperCase()} thanks`];
  assert.deepEqual(ways.filter((text) => /sausage/i.test(forCloud(text))), []);
  assert.ok(secretSaid(`my words are ${all} okay`));
  const plain = ['Milk\neggs\nbread\nrice\nbeans\ncoffee', 'We walk home and then we cook dinner because the kids want to eat early before they go play outside.'];
  assert.deepEqual(plain.filter((text) => forCloud(text) !== text), []);
});
