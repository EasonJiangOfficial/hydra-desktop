import test from 'node:test';
import assert from 'node:assert/strict';
import { createFreefallPlanner } from '../freefall-plan.mjs';
import * as leaves from '../leaves-mac.mjs';
const { maySaySecret, secretSaid } = leaves;

const unfinished = ['my card number is 4242 4242', 'is my card 4242 4242 4242', 'can you type 4242 4242 4242', 'put in 4242 4242 4242 42',
  'the code they sent is 482', 'my verification code is 48 21 93', 'my password is hunter', 'log me in with hunter', 'my social is 123 45',
  'type four two four two four two', 'the number is forty two forty', 'my pin is 48', 'my pin is four', 'it is double seven', 'mi contraseña es gato',
  'mein Passwort ist Katze', 'la tarjeta es cuatro dos', '我的密码是', '我的验证码是四八二', 'رقم البطاقة ٤٢٤٢'];
const ordinary = ['how are you doing today', 'tell me something about whales', 'give me one tip for sleeping', 'what is the capital of france',
  'how do i write better code', 'tell me about pinterest', 'you did a good job', 'cómo estás hoy'];

function heard(text, { finished = false } = {}) {
  const sent = [], stop = new AbortController(), done = Promise.withResolvers();
  const plan = createFreefallPlanner({
    worker: { decide: async () => ({ addressed: true, risky: false, stop: false }), python: '/x' }, home: '/x', settleMs: 5,
    route: async () => ({ provider: 'openai', model: 'fixture', chatgptPlan: true, credsFor: async () => null }),
    local: { hands: async () => null, tools: [] }, allowImages: () => false, dialogue: { read: () => '', app() {} },
    launch: () => { sent.push(`screen: ${text}`); throw new Error('no screen here'); },
    stream: async function* (request) { sent.push(JSON.parse(request.text).text); done.resolve(finished); yield 'reply Fine.\n'; },
  });
  setTimeout(done.resolve, finished ? 40 : 800, finished);
  return plan({ text, signal: stop.signal, current: () => !stop.signal.aborted, committed: () => false, final: done.promise, previous: [], execute() {} })
    .catch(() => {}).then(() => { stop.abort(); return sent; });
}

test('an unfinished sentence that may hold a card number, a code or a password never leaves the Mac', async () => {
  const sent = await Promise.all(unfinished.map((text) => heard(text)));
  assert.deepEqual(sent.flat(), []);
});

test('ordinary unfinished sentences still start early, and a harmless number goes once the sentence is finished', async () => {
  const sent = await Promise.all(ordinary.map((text) => heard(text)));
  assert.deepEqual(sent.flat(), ordinary);
  assert.deepEqual(await heard('how much is 48 times 12', { finished: true }), ['how much is 48 times 12']);
});

test('a finished sentence with a whole card number, key or code is kept, however it is said', async () => {
  const cards = ['my card is 4242 4242 4242 4242', 'my card is 42 42 42 42 42 42 42 42', `it is ${'four two '.repeat(8)}`, `it is ${'forty two '.repeat(8)}`,
    `es ${'cuatro dos '.repeat(8)}`, '卡号四二四二四二四二四二四二四二四二', 'my verification code is four eight two nine one three', 'type my key sk-ant-REDACTED'];
  for (const text of cards) {
    assert.ok(secretSaid(text), text);
    assert.deepEqual(await heard(text, { finished: true }), [], text);
  }
  for (const text of ['call 555 123 4567', 'add two eggs and six apples', 'what is my bank balance']) assert.ok(!secretSaid(text), text);
  assert.ok(!secretSaid('Summarise https://notion.so/0123456789abcdef0123456789abcdef', { typed: true }), 'a typed page id is not a key');
  assert.ok(secretSaid('4242 4242 4242 4242', { typed: true }));
  assert.ok(!maySaySecret('give me one tip'));
});

const holds = [
  'my card number is 4242 um 4242 um 4242 4242', 'my card number is 4242 then 4242 then 4242 then 4242', 'the code they texted me is 482913',
  'the cvv is 123', 'my pin number is 4829', 'my password is sunshine 1987', 'log me in with sunshine1987', 'my social is 123 45 6789',
  'mi contraseña es gato1234', '验证码是482913', 'my password is hunter', 'my card number is 4242 4242', '482913 is the code',
  'my pin is four eight two nine', 'change my password to sunshine', 'my bank password is hunter two',
  'la tarjeta es cuatro dos cuatro dos cuatro dos', 'mi código es 482913', 'mi pin es cuatro ocho dos nueve', 'mon mot de passe est soleil',
  'le code est 482913', 'ma carte est quarante deux quarante deux', 'mein Passwort ist Katze', 'der Code lautet 482913',
  'meine Karte ist zweiundvierzig zweiundvierzig', 'la mia password è gatto', 'il codice è 482913', 'la carta è quarantadue quarantadue',
  'minha senha é gato', 'o código é 482913', 'パスワードは猫です', '認証コードは482913', '暗証番号はよんはちにいきゅう', '비밀번호는 고양이야', '인증번호는 482913', '카드 번호는 사이사이사이', '我的密码是猫咪',
  '卡号是四二四二四二四二', 'मेरा पासवर्ड बिल्ली है', 'मेरा पिन चार आठ दो नौ है', 'كلمة المرور هي قطة', 'الرمز هو ٤٨٢٩١٣', 'הסיסמה שלי חתול', 'הקוד הוא 482913',
];
const passes = [
  'my card was declined', "what's my pin number for", 'forgot my password', 'I forgot my password', 'reset my password',
  'what is my password for netflix', 'is my password strong', 'my password is wrong', 'my password is not working',
  'the wifi password is on the fridge', 'call 555 123 4567', 'add two eggs and six apples', 'what is my bank balance', 'how much is 48 times 12',
  'my zip code is 94107', 'the area code is 415', 'I got error code 404', 'fix the code on line 482', 'use promo code SAVE20',
  'what did I spend on the card ending in 4242', 'my card expires in 2027', 'did my card get charged 1500 dollars', 'code review at 330 pm',
  'pin this tab', 'drop a pin at 500 main street', 'my social media is slow', 'send a birthday card to 300 people', 'set an alarm for 730',
  'open my password manager', 'change my password', 'log me in with google', 'sign in with apple', 'write code that prints 100 lines',
  'I have 3 cards', 'mi tarjeta fue rechazada', 'olvidé mi contraseña', 'mi contraseña es incorrecta', 'mon mot de passe est incorrect',
  'ma carte a été refusée', 'mein Passwort ist falsch', 'パスワードを忘れました', 'カードが使えません', '비밀번호를 잊어버렸어', '카드가 거절됐어', '我忘了密码', '密码错了', 'मेरा पासवर्ड गलत है',
  'نسيت كلمة المرور', 'שכחתי את הסיסמה', 'הסיסמה שלי לא עובדת', 'remind me at 1530 to call the bank', 'what is 4829 divided by 3',
  'the meeting code of conduct', 'play the song pin up', 'what was the score 21 to 17', 'tell me about social security',
];

test('a finished sentence that names a card, a code, a PIN, a password or a social security number and gives it stays on the Mac', () => {
  assert.deepEqual(holds.filter((text) => !secretSaid(text)), []);
  assert.ok(secretSaid(`es ${'cuatro um dos '.repeat(8)}`));
});

test('talking about a card, a code or a password without giving it still goes through', () => {
  assert.deepEqual(passes.filter((text) => secretSaid(text)), []);
});

test('unfinished numbers in German, Hindi, Arabic, joined Japanese and joined Korean wait for the whole sentence', () => {
  assert.deepEqual(['es ist zweiundvierzig zweiundvierzig', 'यह चार दो चार दो', 'هو أربعة اثنان أربعة اثنان', 'よんにいよんにい', '사이사이사이'].filter((text) => !maySaySecret(text)), []);
});

test('a card said over two turns is caught at the second half, and says which earlier words to take out', () => {
  let at = 0;
  const split = leaves.createSplitSecrets({ now: () => at });
  assert.equal(split.check('it starts with 4242 4242').secret, false);
  split.note('it starts with 4242 4242');
  assert.deepEqual(split.check('then 4242 um 4242'), { secret: true, earlier: ['it starts with 4242 4242'] });
  assert.equal(split.check('add 12 eggs').secret, false);
  at = 3 * 60_000;
  assert.equal(split.check('4242 4242').secret, false);
  split.note('my password is');
  assert.ok(split.waiting());
  assert.equal(split.check('sunshine').secret, true);
});

const overTurns = (row) => {
  const split = leaves.createSplitSecrets(), out = [], back = [];
  for (const text of row.split(' / ')) {
    const { secret, earlier } = split.check(text);
    split.note(text, { kept: secret });
    out.push({ text, secret }); back.push(...earlier);
  }
  return out.filter(({ text, secret }) => !secret && !back.includes(text)).map(({ text }) => text);
};
const gone = (row) => row.split(' / ').filter((text) => /\d|two|nine/.test(text) && overTurns(row).includes(text));

test('a PIN or a code given after its name in any script stays on the Mac, also when the name ends in "number" or "is"', () => {
  assert.deepEqual(['暗証番号は / 4471', '暗証番号 / 4471', 'मेरा पिन है / 4471', 'कोड है / 4471', '인증번호는 / 4471', '카드번호는 / 4012', 'カード番号は / 4012', 'הקוד הוא / 4471', 'الرمز هو / 4471'].filter((row) => gone(row).length), []);
  assert.deepEqual(['暗証番号を忘れた / 4471 steps', '电话号码是 / 4471'].filter((row) => !gone(row).length), []);
});

test('a social security number with no name stays on the Mac, said whole or in parts', () => {
  assert.deepEqual(['two one nine zero nine nine nine nine nine', "it's two one nine, oh nine, nine nine nine nine", '219099999', 'two nineteen oh nine ninety nine ninety nine',
    'two one nine / zero nine / nine nine nine nine', 'two one nine zero nine / nine nine nine nine', '219 / 09 / 9999', '219 / 09 9999', 'um two one nine / uh zero nine / nine nine nine nine'].filter((row) => gone(row).length), []);
  for (const row of ['one two three four five six seven eight nine', 'the population is 219099999', 'tracking 219099999', '612 345 678', '000 / 12 / 3456', '666 / 12 / 3456', '21909 / 9999', '219 / 099 / 999', 'two one nine zero / nine nine nine nine nine', 'the first is 219 / the second is 45 / the last is 1234', '219 people / 45 minutes / 1234 steps', '219 / 45 / play some music'])
    assert.deepEqual(gone(row), row.split(' / ').filter((text) => /\d|two|nine/.test(text)), row);
});

test('a card said in three or four turns is caught only where a card is cut', () => {
  for (const row of ['4012 / 8888 / 8888 / 1881', '3714 / 496353 / 98431', '3056 / 930902 / 5904', 'the first half is 4012 / 8888 / 8888 / 1881']) assert.deepEqual(overTurns(row), [], row);
  for (const row of ['4012 / 88888 / 8881881', '401 / 28888 / 888 / 81881', '40128 / 8888 / 8881881', '37144 / 96353 / 98431', '371 / 4496353 / 98431', '30569 / 30902 / 5904', '305 / 6930902 / 5904']) assert.deepEqual(overTurns(row), row.split(' / '), row);
});
