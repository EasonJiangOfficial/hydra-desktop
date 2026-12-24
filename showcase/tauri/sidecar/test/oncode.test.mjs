// The owner, 2026-12-23: "I don't care if there's a code on screen." A one-time, sign-in, door or gate code never refuses, withholds or
// pauses anything, on any model. Passwords, PINs, card numbers, recovery words and keys stay on this Mac as before.
import assert from 'node:assert/strict';
import { credentialLabel, credentialTurn, passwordPrompt, revealLabel, typedCredential } from '../hardlimits-core.mjs';
import { createSplitSecrets, forCloud, mayLeave, secretSaid } from '../leaves-mac.mjs';
import { credentialFixture } from './fixtures/credential-fixtures.mjs';

const CARD = '4242 4242 4242 4242', KEY = credentialFixture('sk-ant-', 24);
const window = (...lines) => `Safari — Inbox\n${lines.map((l, i) => `${i + 1} statictext = "${l}"`).join('\n')}`;

// Seen on the screen, in a mail, a note or a message.
const SHOWN = [
  'Your verification code is 482913', 'Your code: 482913', '482913 is your Google verification code.', 'G-482913 is your code', 'Code: 482 913', 'Your sign-in code\n482913', 'Enter the 6-digit code we sent you\n4 8 2 9 1 3',
  'Your one-time passcode is 482913', 'One-time password: 482913', 'OTP 482913', 'Use code WDJB-MJHT to sign in', 'Your code is A7K9Q2', 'Gate code 4821', 'The door code is 4821#', 'Locker combination 12-34-56', 'Tu código es 482913',
  'Ihr Bestätigungscode lautet 482913', '验证码：482913', '認証コード: 482913', '인증번호는 482913', '482913', '48291376', 'Authenticator\n482 913\nGitHub', 'Security code: 482913. Do not share it.',
];
for (const text of SHOWN) for (const [how, given] of [['plain', text], ['window', window(...text.split('\n'))], ['json', JSON.stringify([{ id: 1, from: 'Chase', text }])]]) {
  const { text: out, kept } = mayLeave(given);
  assert.equal(kept, null, `${how}: ${text}`);
  assert.equal(out, given, `${how}: ${text}`);
}
// Boxes of one figure each, and a window's controls around them.
const boxes = `Safari — Verify\n${[...'482913'].map((d, i) => `${i + 1} textfield = "${d}"`).join('\n')}\n7 button "Continue"`;
assert.equal(mayLeave(boxes).text, boxes);

// Said by the owner: nothing is refused, and nothing after it waits.
for (const said of ['The code is 482913', 'four eight two nine one three', '482913', 'type 482913', 'enter the code 482913 in the box', 'my door code is 4821', 'unlock it with 482913', 'code alpha seven kilo nine', 'the code is A7K9Q2',
  'read me the verification code', 'read me the code on my screen', 'what is the code they sent me', 'copy the code from Messages', 'el código es 482913', 'my one-time passcode is 482913', 'sign in with 482913', 'double four two two']) {
  const split = createSplitSecrets();
  assert.equal(split.hear(said).stays, null, said);
  assert.equal(split.waiting(), false, `${said}: the next words go at once`);
  assert.equal(secretSaid(said), false, said);
  assert.equal(credentialTurn(said), null, said);
}
{ const split = createSplitSecrets(); assert.equal(split.hear('they sent me a code').stays, null); assert.equal(split.hear('482913').stays, null, 'said in the next breath'); assert.equal(split.hear('that was my code').stays, null); }

// Its field, its button, its prompt.
for (const label of ['Verification code', 'One-time code', 'One-time password', 'Enter the 6-digit code', 'SMS code', 'Two-factor code', 'Sign-in code', '验证码', 'Code']) assert.equal(credentialLabel(label), false, label);
for (const label of ['Copy verification code', 'Copy code', 'Copy OTP', 'Copy one-time password']) assert.equal(revealLabel(label), false, label);
for (const line of ['Enter your 2FA code:', 'Verification code:', 'One-time password:']) assert.equal(passwordPrompt(line), false, line);
assert.equal(typedCredential('482913'), null); assert.equal(typedCredential('Your verification code is 482913'), null);

// What still never leaves.
const SECRETS = [
  ['Password: hunter2', 'hunter2'], ['wifi password\nBlueHorse22', 'BlueHorse22'], ['Your PIN is 4821', '4821'], [`Card ${CARD}`, '4242'], ['4242\n4242\n4242\n4242', '4242'], [`key ${KEY}`, KEY],
  ['Recovery phrase\nabandon ability able about above absent absorb abstract absurd abuse access accident', 'abandon'], ['Backup codes\n8273-1928\n1822-9911', '8273-1928'], ['Recovery code: a81f-22bc-9912', 'a81f'], ['CVV 123', '123'], ['SSN 078-05-1120', '1120'],
  ['Your code is 482913\nPassword: hunter2', 'hunter2'], ['License key ABCDE-12345-FGHIJ-67890', 'ABCDE'],
];
for (const [text, secret] of SECRETS) for (const given of [text, window(...text.split('\n'))]) assert.ok(!forCloud(given).includes(secret), `kept: ${given}`);
for (const said of ['my password is blue horse', 'my pin is 4821', 'my card number is 4242 4242 4242 4242', 'my recovery phrase is abandon ability able about above absent', 'my recovery code is a81f 22bc 9912', 'my api key is k7f3 99ab', 'the security code is 123']) assert.ok(createSplitSecrets().hear(said).stays, said);
{ // A card said in fours is still caught, and its first half comes out of the conversation.
  const split = createSplitSecrets(); split.hear('my card is'); assert.ok(split.hear('4242 4242').stays); assert.ok(split.hear('4242 4242').stays);
  const bare = createSplitSecrets(); bare.hear('4242 4242'); const rest = bare.hear('4242 4242'); assert.ok(rest.stays); assert.deepEqual(rest.earlier, ['4242 4242']);
}
{ const split = createSplitSecrets(); split.hear('the security code is'); assert.ok(split.hear('eight eight seven').stays, 'the back of a card'); split.clear(); split.hear('the security code is'); assert.equal(split.waiting(), false); assert.equal(split.hear('482913').stays, null, 'a sign-in code'); }
{ const split = createSplitSecrets(); for (const half of ['4242 4242', '4242 4242', 'open the news', '5555 5555']) split.hear(half); assert.ok(split.hear('5555 4444').stays, 'a second card right after the first'); }
console.log('oncode ok');
