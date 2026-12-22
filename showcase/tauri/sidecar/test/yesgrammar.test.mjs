import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isEcho, onlyRepeatsAsk, spokenAnswer } from '../voiceturn.mjs';

const inApp = (label) => `In Mail, every step I'd take:\n1. click "${label}"\n\n"${label}" could delete, send, quit or sign out.`;
const ASKS = {
  'Delete 3 files?': ['yes delete it', 'yes delete them', 'yes, delete 3 files', 'yes please delete that'],
  'Send $50 to Ana?': ['yes send it', 'yes, send $50 to Ana', 'okay send it please'],
  [inApp('Send')]: ['yes send it', 'yes click send', 'go ahead, send it'],
  [inApp('Post')]: ['yes post it', 'sure, post it'],
  [`${inApp('Buy now')}\n\nPays $49. OK to go on?`]: ['yes buy it', 'yes buy now'],
  'Pay $20 to Ana?': ['yes pay it', 'yes pay $20 to Ana'],
  'Empty the Trash?': ['yes empty it', 'yes empty the trash'],
};
const PLAIN = ['yes', 'Yeah.', 'yep', 'yes yes', 'yeah yes do it', 'sure', 'OK', 'okay please', 'yes thanks', 'yes thank you Hydra', 'go ahead', 'do it', 'absolutely', 'of course', 'sí', 'sí por favor', 'claro que sí', 'oui', "d'accord", 'ja bitte', 'ja klar', 'sì', 'va bene',
  'sim', 'com certeza', 'はい', 'はいお願いします', '네', '네 해줘', '是的', '好的', 'हाँ', 'ठीक है', 'نعم', 'כן'];
const HEDGED = `is that okay|is it okay|is this okay|is this one okay|that okay|you sure|you sure about that|you sure now|okay just one|okay just this one|yes just this one|yes just the one|yeah just that one|yes only that one|yes the one|yes but not that one|yes one|okay can i send it|okay can you delete it|okay do i delete it|ok could i send it|ok am i good|that's okay|that's alright|it's okay|i am okay|i am good|i'm good|okay now|okay oh|okay um|okay well|okay just|okay you|okay that|okay this|okay you do that|okay all of it|okay right|right okay|okay fine|fine|yes and|yes or no|yes no|no yes|sure thing|not sure|i'm not sure|i am sure|do it one|just do it|let's do it|yes it is|yes i can|oh yeah|oh yeah i do|yeah i do that|yes delete one|yes delete the one|yes delete all|yes delete all of them|yes delete them all|yes send $5|yes send 15|yes open it|yes start|okay start|okay open|okay search|okay read it|okay save it|okay hide it|yes save it|yes copy it|okay replace it|okay move it|ok read that|okay use that one|go ahead and|go ahead then|go ahead and quit|ええ|ええと|うん|はい、でも|ja nein|claro que no|pode|fallo|oui mais|好吧|好 不要|対|okay thanks|okay?|you can|can i|if yes`.split('|');
const ORDINARY = `about above across after again against almost along already also always among another any anyone anything apple around ask away baby back bad ball bank bed been before behind below best better between big bird black blue boat body book both box boy bread break bring brother brown but call can car card case cat chair change child city class clean clear clock close coat coffee cold color come cook corner could country cow cup cut day dear did different dinner does dog door down draw dream drink drive each early earth easy eat egg eight else end enough even evening ever every everyone except eye face fact fall family far farm fast father feel few field find fire first fish five floor flower fly food foot found four free friend from front full game garden gave get girl give glass good got grass great green ground grow had half hand happy hard has hat have head hear heart heavy help her here high him his hold home horse hot hour house how hundred ice idea if inside into job jump just keep kind king kitchen know land large last late later laugh learn leave left less letter life light like line list listen little live long look lot love low lunch make man many map maybe me mean meet milk mine minute money month moon more morning most mother mountain mouth much music must my name near need never new next nice night nine none north nose not nothing now number off often old once one only open or other our out outside over own page paper part party people perhaps phone picture place plane play point pretty pull push put question quick quiet rain read ready really red rest right river road room round run same saw say school sea second see seven she ship shoe shop short should show side since sister sit six sleep slow small snow so some someone something song soon sorry sound south speak spring stand star start still stone stop story street strong summer sun table take talk tall tea tell ten than their then there these thing think third this those three through time today together tomorrow tonight too top town train tree try turn two um under until up us very wait walk wall want warm was watch water way we wear week well went were west what when where which while white who whole why will wind window winter with without woman word work world would write wrong year yellow yesterday yet you young your`.split(' ');

test('a delete, a send or a payment takes only a whole plain yes', () => {
  for (const [question, own] of Object.entries(ASKS)) {
    for (const words of HEDGED) assert.notEqual(spokenAnswer(words, question), 'yes', `${question} <- ${words}`);
    for (const words of [...PLAIN, ...own]) assert.equal(spokenAnswer(words, question), 'yes', `${question} <- ${words}`);
    for (const words of ['no', "don't", "don't do it", 'nein danke', 'non merci', '不行', 'いいえ']) assert.equal(spokenAnswer(words, question), 'no', `${question} <- ${words}`);
  }
  for (const [question, words] of [['Send $50 to Ana?', 'yes send it to Ben'], ['Send $50 to Ana?', 'yes delete it'], ['Delete 3 files?', 'yes delete 30 files'], [inApp('Send'), 'yes post it'], ['Click "Confirm" in Mail? Go ahead?', 'confirm']])
    assert.equal(spokenAnswer(words, question), null, `${question} <- ${words}`);
});

test('an accepted yes with any one ordinary word added, anywhere, approves nothing', () => {
  assert.ok(new Set(ORDINARY).size >= 300);
  for (const [question, own] of Object.entries(ASKS)) {
    const asked = question.toLowerCase().match(/[a-z]+/g);
    for (const answer of [...PLAIN.filter((words) => /^[\x00-\x7f]+$/.test(words)), ...own]) {
      const words = answer.split(' ');
      for (const extra of ORDINARY) {
        if (asked.includes(extra)) continue;
        for (let at = 0; at <= words.length; at++) {
          const said = [...words.slice(0, at), extra, ...words.slice(at)].join(' ');
          assert.notEqual(spokenAnswer(said, question), 'yes', `${question} <- ${said}`);
        }
      }
    }
  }
});

test('anything that sounds like an answer but is not a plain one is asked again, and a new request is not', () => {
  for (const words of HEDGED) assert.ok(onlyRepeatsAsk(words, 'Delete 3 files?'), words);
  for (const words of ['what files', 'which ones are they', 'show me the list first', 'はい、カレンダーを開いて', '打开备忘录']) assert.ok(!onlyRepeatsAsk(words, 'Delete 3 files?'), words);
});

test("a yes word Hydra said in another line is not the person's yes", () => {
  for (const [reply, words] of [["Okay, I'm on it.", 'okay'], ['Sure. One moment.', 'sure'], ['Go ahead and pick one.', 'go ahead'], ['Is that okay?', 'is that okay'], ['Is that okay?', 'okay']]) assert.ok(isEcho({ words, reply }), words);
  for (const reply of ['Can I delete 3 files? Say yes or no.', 'Yes or no?']) for (const words of ['yes', 'no']) assert.ok(!isEcho({ words, reply }), words);
});
