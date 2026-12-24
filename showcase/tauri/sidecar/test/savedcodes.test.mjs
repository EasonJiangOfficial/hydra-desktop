// The codes somebody saved for the day they lose their phone stay on this Mac whatever stands over them. One code alone goes: the owner's decision of 2026-12-23.
import './ownhome.mjs';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { forCloud, mayLeave, secretSaid } from '../leaves-mac.mjs';

const PAIRS = ['8273 1928', '1123 5813', '3344 1029', '7719 0043'];
const FORMS = [PAIRS, PAIRS.map((code) => code.replace(' ', '')), ['482913', '118274', '559102', '730481'], ['ab12-cd34', 'ef56-gh78', 'kq91-zz27', '4mm0-xw15'], ['a1b2c-3d4e5', '9f8e7-d6c5b', '00aa1-1bb22', 'k2l3m-n4o5p']];
const LAID_OUT = {
  lines: (over, codes) => `${over}\n${codes.join('\n')}`,
  'a window': (over, codes) => `Safari — Page\nText on screen: ${over} | ${codes.join(' | ')}`,
  numbered: (over, codes) => `${over}\n${codes.map((code, i) => `${i + 1}. ${code}`).join('\n')}`,
  'in a sentence': (over, codes) => `${over}: ${codes.join(', ')}`,
  'two columns': (over, codes) => `${over}\n${codes[0]}    ${codes[1]}\n${codes[2]}    ${codes[3]}`,
  'a button beside each': (over, codes) => `${over}\n${codes.map((code) => `${code}\nCopy`).join('\n')}`,
  controls: (over, codes) => `Safari — ${over}\n${codes.map((code, i) => `${i + 1} text "${code}"`).join('\n')}`,
  'a list of data': (over, codes) => JSON.stringify({ title: over, codes }),
  'rows of data': (over, codes) => JSON.stringify([{ title: over }, ...codes.map((code) => ({ code }))]),
  'a note': (over, codes) => JSON.stringify({ text: `${over}\n${codes.join('\n')}` }),
};
for (const [how, lay] of Object.entries(LAID_OUT)) test(`several codes of one form stay, in ${how}, under any heading in any language`, () => {
  for (const over of ['Save these codes in case you lose your phone', 'Each can be used once', 'Keep safe', 'Codes de secours', 'Códigos de respaldo', 'Ersatzcodes', '备用验证码', '予備', 'رموز احتياطية', 'बैकअप कोड', 'Резервные коды'])
    for (const codes of FORMS) { const text = lay(over, codes), { text: out, kept } = mayLeave(text); assert.deepEqual([codes.filter((code) => out.includes(code)), kept !== null], [[], true], text); }
});
test('two are enough when they are called codes', () => {
  assert.doesNotMatch(forCloud('Codes de secours\n8273 1928\n1123 5813'), /8273|5813/);
  assert.doesNotMatch(forCloud('Save these codes\nab12-cd34\nef56-gh78'), /ab12|gh78/);
});
test('numbers sent as numbers', () => assert.doesNotMatch(forCloud(JSON.stringify({ codes: [82731928, 11235813, 33441029] })), /82731928|11235813|33441029/));
test('one code goes, and so do several that each belong to something', () => {
  for (const text of ['482913', '482 913', 'Your verification code is 482913', 'GitHub\n482 913\nSlack\n118 274\nAWS\n559 102', 'Google\nana@example.com\n482 913\nGoogle\nbo@example.com\n118 274\nGoogle\ncy@example.com\n559 102',
    'The code is 4821\nThe gate code is 7731', 'Order: 48291376\nInvoice: 11235813\nClient: 33441029']) assert.equal(forCloud(text), text);
});
test('lists of other numbers go as before', () => {
  for (const text of ['Ana\n9123 4567\nBob\n8123 4567\nCy\n9222 1111', '2026-12-24\n2026-12-25\n2026-12-26', 'Days\n20261224\n20261225\n20261226', '$1,299.00\n$850.00\n$20.00', '(312) 555-0134\n(312) 555-0177\n(773) 555-0100', 'Order 118274\nOrder 118275\nOrder 118276',
    'Orders\n118274\n118275\n118276', 'Views\n118274\n98213\n1204551\n5310', 'Seasons\n2023-2024\n2024-2025\n2025-2026', 'Population\n120 000\n135 000\n140 000', 'Q1 2026\nQ2 2026\nQ3 2026', 'UA1492\nAA2210\nDL4411', '10:30\n11:45\n12:15',
    JSON.stringify([{ id: 82731928, title: 'Milk' }, { id: 11235813, title: 'Eggs' }, { id: 33441029, title: 'Bread' }]), JSON.stringify({ views: 118274, likes: 320331, comments: 482913 })]) assert.equal(forCloud(text), text);
});
test('a code behind the words of a wallet, and a word given as a one-time password, change nothing', () => {
  const words = 'legal winner thank year wave sausage worth useful legal winner thank yellow';
  for (const text of [`${words} code 482913`, `${words} 482913`, `${words}\ncode 482913`]) assert.doesNotMatch(forCloud(text), /sausage/, text);
  assert.doesNotMatch(forCloud('One-time password: tigerlily'), /tigerlily/);
  for (const text of ['One-time password: 482913', 'Your one-time password is valid for 10 minutes']) assert.equal(forCloud(text), text);
});
test('the words of a wallet stay with a sentence around them', () => {
  const words = 'legal winner thank year wave sausage worth useful legal winner thank yellow';
  for (const text of [`${words} is my seed phrase`, `Legal${words.slice(5)} es mi frase`, `Write this down, ${words}, and keep it safe`, `My wallet: "${words}" okay?`, `Hi Ana\n${words}\nSee you`]) {
    assert.ok(secretSaid(text), text); assert.doesNotMatch(forCloud(text), /sausage/, text);
  }
  for (const text of ['Find the best travel hotel near the beach and book a table for dinner', 'Legal winner thank year wave sausage']) assert.equal(forCloud(text), text);
});
