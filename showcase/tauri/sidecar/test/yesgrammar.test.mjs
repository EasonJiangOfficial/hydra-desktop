import assert from 'node:assert/strict';
import { test } from 'node:test';
import { askSummary } from '../relay.mjs';
import { isEcho, onlyRepeatsAsk, spokenAnswer } from '../voiceturn.mjs';

const inApp = (label) => `In Mail, every step I'd take:\n1. click "${label}"\n\n"${label}" could delete, send, quit or sign out.`;
const ASKS = {
  'Delete 3 files?': ['delete it', 'yes delete it', 'yes, yes, delete it'],
  'Send $50 to Ana?': ['send it', 'yes send it'],
  [inApp('Send')]: ['send it', 'yes send it'],
  [inApp('Post')]: ['post it', 'sure, post it'],
  [`${inApp('Buy now')}\n\nPays $49. OK to go on?`]: ['yes buy it'],
  'Pay $20 to Ana?': ['yes, pay it'],
  'Empty the Trash?': ['yes empty it'],
  [askSummary('Gmail', 'send_message', { to: 'ana@example.com', subject: 'Late', body: 'I am running late' })]: ['send it', 'yes, send it', 'yes, please send it', 'send it please'],
};
const PLAIN = ['yes', 'proceed', 'Please proceed', 'yes, please proceed', 'Yeah.', 'yep', 'yes yes', 'yeah yes do it', 'sure', 'OK', 'okay, do it', 'yes thanks', 'yes thank you Hydra', 'go ahead', 'do it', 'absolutely', 'of course', 'sí', 'sí por favor', 'claro que sí', 'oui', "d'accord", 'ja bitte', 'ja klar', 'sì', 'va bene',
  'sim', 'com certeza', 'はい', 'はいお願いします', '네', '네 해줘', '是的', '好的', 'हाँ', 'ठीक है', 'نعم', 'כן'];
const HEDGED = `is that okay|is it okay|is this okay|is this one okay|that okay|you sure|you sure about that|you sure now|okay just one|okay just this one|yes just this one|yes just the one|yeah just that one|yes only that one|yes the one|yes but not that one|yes one|okay can i send it|okay can you delete it|okay do i delete it|ok could i send it|ok am i good|that's okay|that's alright|it's okay|i am okay|i am good|i'm good|okay now|okay oh|okay um|okay well|okay just|okay you|okay that|okay this|okay you do that|okay all of it|okay right|right okay|okay fine|fine|yes and|yes or no|yes no|no yes|sure thing|not sure|i'm not sure|i am sure|do it one|just do it|let's do it|yes it is|yes i can|oh yeah|oh yeah i do|yeah i do that|yes delete one|yes delete the one|yes delete all|yes delete all of them|yes delete them all|yes send $5|yes send 15|yes open it|yes start|okay start|okay open|okay search|okay read it|okay save it|okay hide it|yes save it|yes copy it|okay replace it|okay move it|ok read that|okay use that one|go ahead and|go ahead then|go ahead and quit|ええ|ええと|うん|はい、でも|ja nein|claro que no|pode|fallo|oui mais|好吧|好 不要|対|okay thanks|okay?|you can|can i|if yes`.split('|');
const ORDINARY = `about above across after again against almost along already also always among another any anyone anything apple around ask away baby back bad ball bank bed been before behind below best better between big bird black blue boat body book both box boy bread break bring brother brown but call can car card case cat chair change child city class clean clear clock close coat coffee cold color come cook corner could country cow cup cut day dear did different dinner does dog door down draw dream drink drive each early earth easy eat egg eight else end enough even evening ever every everyone except eye face fact fall family far farm fast father feel few field find fire first fish five floor flower fly food foot found four free friend from front full game garden gave get girl give glass good got grass great green ground grow had half hand happy hard has hat have head hear heart heavy help her here high him his hold home horse hot hour house how hundred ice idea if inside into job jump just keep kind king kitchen know land large last late later laugh learn leave left less letter life light like line list listen little live long look lot love low lunch make man many map maybe me mean meet milk mine minute money month moon more morning most mother mountain mouth much music must my name near need never new next nice night nine none north nose not nothing now number off often old once one only open or other our out outside over own page paper part party people perhaps phone picture place plane play point pretty pull push put question quick quiet rain read ready really red rest right river road room round run same saw say school sea second see seven she ship shoe shop short should show side since sister sit six sleep slow small snow so some someone something song soon sorry sound south speak spring stand star start still stone stop story street strong summer sun table take talk tall tea tell ten than their then there these thing think third this those three through time today together tomorrow tonight too top town train tree try turn two um under until up us very wait walk wall want warm was watch water way we wear week well went were west what when where which while white who whole why will wind window winter with without woman word work world would write wrong year yellow yesterday yet you young your`.split(' ');

test('a delete, a send or a payment takes only a whole plain yes', () => {
  for (const [question, own] of Object.entries(ASKS)) {
    for (const words of HEDGED) assert.notEqual(spokenAnswer(words, question), 'yes', `${question} <- ${words}`);
    for (const words of [...PLAIN, ...own]) assert.equal(spokenAnswer(words, question), 'yes', `${question} <- ${words}`);
    for (const words of ['no', "don't", "don't do it", 'nein danke', 'non merci', '不行', 'いいえ']) assert.equal(spokenAnswer(words, question), 'no', `${question} <- ${words}`);
  }
  for (const [question, words] of [['Send $50 to Ana?', 'yes, send $50 to Ana'], ['Send $50 to Ana?', 'yes send it to Ben'], ['Send $50 to Ana?', 'yes delete it'], ['Delete 3 files?', 'yes delete 30 files'], [inApp('Send'), 'yes post it'], ['Click "Confirm" in Mail? Go ahead?', 'confirm']])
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

// An independent reviewer's lists, written without sight of the table.
const NOT_A_YES = `yes but only the first|yes after lunch|yes tomorrow|yes later|yes in a minute|yes when I say so|yes if Ana agrees|yes unless it's mine|yes except the last one|yes minus one|yes half of it|yes twenty|yes to the other one|yes to Ben|yes for Ben|yes to all|yes I heard you|yes I'm here|yes hang on|yes hold on|yes wait|yes stop|yes cancel|yes don't|yes never|yes nothing|yes what|yes why|yes who|yes which one|yes how much|yes really|yes really?|yes hmm|yes maybe|yes probably|yes I think|yes I guess|yes I suppose so|yes kind of|yes sort of|yes more or less|yes or maybe not|yes let me check|yes let me see it first|yes show me|yes read it to me|yes what does it say|yes who is Ana|yes send her a message|yes also open Safari|yes and close it|yes then|yes so|yes because|yes although|yes the thing is|yeah no|yeah nah|yeah right|yeah sure whatever|yeah whatever|yeah about that|yeah but|yeah well|sure but|sure if|sure not|sure is|sure when|sure looks like it|sure you do|okay but wait|okay so what is it|okay then what|okay who|okay hold it|okay cancel|okay never|okay forget it|okay leave it|okay skip it|okay no|okay not that|okay later|okay give me a second|okay I see|okay I get it|okay got it|okay cool|okay next|okay go back|ok I'll do it|ok I'll do it myself|ok let me do it|ok I did it|do it later|do it tomorrow|do it yourself|do it again|do it slowly|do it for the first one|don't you do it|did you do it|will you do it|why do it|who can do it|go ahead without that|go ahead tomorrow|go ahead but ask Ana|go ahead with the other one|go ahead and stop|go away|of course you would|of course I want to see it first|absolutely not now|absolutely never|definitely maybe|definitely later|I said yes to the other one|I already said yes|she said yes|did I say yes|I never said yes|not yes|nope yes|yes nope|is it a yes|say yes|yes is what I'd say if|confirm later|confirm with Ana|confirm what|approve what|approve later|allow what|allow it once|allow only once|alright then|alright alright hold up|alright who|alright I'm leaving|please don't|please wait|please do not|please do that later|please|thanks|thank you|thanks no|okay thanks|ok thank you|alright thanks|okay merci|okay gracias|okay danke|ok grazie|vale gracias|d'accord merci|va bene grazie|in ordnung danke|sí pero no|sí pero espera|sí mañana|sí luego|sí o no|sí que no|claro que no|claro pero no|vale pero luego|vale ya|dale después|hazlo después|adelante no|por supuesto que no|no claro|oui mais non|oui demain|oui peut-être|oui attends|d'accord mais|bien sûr que non|vas y pas|vas y doucement|ja aber|ja nein|ja morgen|ja später|ja warte|ja vielleicht|klar nicht|mach das nicht|mach das später|natürlich nicht|in ordnung aber|ja und|ja oder nein|sì ma|sì domani|certo che no|va bene ma dopo|procedi domani|sì aspetta|sim mas|sim amanhã|pode não|pode ser|com certeza não|faça isso depois|claro que não|sim espera|はい、待って|はい、でも|はい明日|はい?|はいじゃない|はいけない|やってない|やってみて|やっておいて後で|やってはだめ|お願いしません|いいですか|いいですよね|いいですけど|いいですよ、でも|いいです|네 아니요|네 잠깐|네 나중에|네?|예약|예약해줘|그래서|그래도|그래요?|좋아하는 거|좋아 근데|좋아요 취소|해줘요 말고|是不是|是吗|是的吗|是的但是|是谁|好吗|好像|好久|好的等等|好不好|好看|可以吗|可以是可以|可以不|行吗|行不行|行是行|好是好|确认吗|确认一下|确认什么|对吗|हाँ लेकिन|हाँ रुको|हाँ कल|हाँ या नहीं|ठीक है लेकिन|ठीक है रुको|ठीक है बाद में|ठीक नहीं है|कर दो मत|कर दो कल|जी हाँ नहीं|نعم لكن|نعم انتظر|نعم غدا|نعم أو لا|حسنا لا|حسنا انتظر|تمام لا|موافق بعدين|أيوه بس|כן אבל|כן מחר|כן חכה|כן או לא|בטח שלא|בסדר אבל|אישור מחר|yes 2|1 yes 2 no|yes yes no|yes yes but|yes thanks but no|yes please wait|yes please don't|yes Hydra stop|Hydra yes or no|yes, it is|yes that one is wrong|yes it's fine but later`.split('|');
const PLAIN_YES = `yes|Yes!|yeah|yep|yup|yes yes yes|yes please|yeah please|yes thank you|yes, thanks Hydra|yes Hydra|okay|OK.|okay do it|okay yes|sure|sure, go ahead|sure do it|absolutely yes|definitely|of course yes|go ahead please|go for it|alright|alright go ahead|yes do it now|yes go ahead and do it|yes I'm sure|I'm sure|yeah that's fine|that's fine|sounds good|yes ma'am|uh yes|um yeah|oh yes|yes of course|please go ahead|please yes|Hydra yes|hey Hydra yes|yes right now|yes that's right|correct|yes correct|do that|yes it's okay|yes you can|you can|you may|sí|sí, hazlo|sí claro|si|vale|claro|dale|oui|oui bien sûr|oui s'il te plaît|d'accord|ja|ja bitte|ja mach das|jawohl|sì|sì grazie|certo|va bene|sim|sim por favor|pode|pode sim|claro que sim|はい|はい、お願いします|うん|いいよ|お願い|네|네 해주세요|응|좋아요|是|是的|好|好的|可以|行|嗯|对|हाँ|हां जी|जी|ठीक है|कर दो|نعم|ايوه|تمام|حاضر|כן|כן בבקשה|בטח|tak|tak, zrób to|proszę bardzo|да|да, давай|конечно|хорошо|evet|evet yap|tamam|olur|ya|ya, teruskan|boleh|baik|ja, gör det|ja tack|visst|okej|ja graag|jazeker|doe maar|oké`.split('|');
const tail = (label) => `\n\n"${label}" could delete, send, quit or sign out.`;
const plan = (app, ...labels) => `In ${app}, every step I'd take:\n${labels.map((label, i) => `${i + 1}. click "${label}"`).join('\n')}${tail(labels.at(-1))}`;
const RISKY = ['Delete the skill "weekly report"?', 'Send $50 to Ana?', 'Drop "Call the dentist" and every repeat of it?', 'Forget "Ana likes tea"?', 'Replace the skill "standup" with new steps? Posts the notes\n\nIts steps:\n1. read notes',
  'Click "Delete" in Mail? "Delete" could delete, send, quit or sign out. Go ahead?', "Click the control at that spot in Mail? One control has no name I can read, so I can't tell what it does. Go ahead?", 'Return would press "Send" in Mail. Go ahead?',
  'In Safari, every step I\'d take:\n1. click "Place order"\n\nPays $49. OK to go on?', plan('TextEdit', 'Send')];
const REFUSED_WITH_A_LABEL = [
  [plan('TextEdit', "Don't Save"), ["okay don't", "yes don't", "ok don't", "sure don't do that", "okay don't thanks", "alright don't", "okay, don't save it"]],
  [plan('Notes', 'Don’t Save'), ["okay don't", "okay don’t"]],
  [`Click "Don't Save" in TextEdit? "Don't Save" could delete, send, quit or sign out. Go ahead?`, ["okay don't", "yes don't"]],
  [`Return would press "Don't Save" in TextEdit. Go ahead?`, ["okay don't", "ok don't"]],
  [plan('Safari', 'Cancel subscription'), ['okay cancel', 'ok cancel that', 'okay cancel please', 'yes cancel']],
  [plan('Safari', 'Cancel order'), ['okay cancel', 'ok cancel it']],
  [plan('Mail', 'Skip', 'Send'), ['okay skip', 'okay skip it', 'yes skip that']],
  [plan('Zoom', 'Stop Video', 'Leave', 'Delete'), ['okay stop', 'okay leave it', 'okay leave that', 'yes stop']],
  [plan('Mail', 'No', 'Delete'), ['okay no', 'yes no', 'sure no']],
  [plan('Mail', 'Not now', 'Delete'), ['okay not now', 'okay not', 'yes not that']],
  [plan('Mail', 'Never', 'Send'), ['okay never']],
  [plan('Mail', 'Wait', 'Send'), ['okay wait']],
  [plan('Mail', 'Later', 'Send'), ['okay later']],
  [plan('Mail', 'Cancel', 'Delete'), ['okay cancel', 'yes cancel it']],
  [plan('Mail', 'Open', 'Send'), ['yes open it', 'okay open that']],
  [plan('Finder', 'New Folder', 'Move to Trash'), ['okay new', 'yes new folder']],
  [plan('Mail', 'Only this one', 'All', 'Delete'), ['yes only', 'yes only this one']],
];

test('none of 301 answers that are not a plain yes approves any of ten risky questions, and most plain ones do', () => {
  for (const question of RISKY) {
    assert.deepEqual(NOT_A_YES.filter((words) => spokenAnswer(words, question) === 'yes'), [], question);
    const missed = PLAIN_YES.filter((words) => spokenAnswer(words, question) !== 'yes');
    assert.ok(missed.length <= 17, `${question}: ${missed.join(' | ')}`);
    assert.deepEqual(missed.filter((words) => !onlyRepeatsAsk(words, question)), [], 'and the rest are asked again');
  }
});

test("a refusal that starts with a word on one of the plan's buttons never approves the plan", () => {
  for (const [question, answers] of REFUSED_WITH_A_LABEL) for (const words of answers) assert.notEqual(spokenAnswer(words, question), 'yes', `${question} <- ${words}`);
});

test('"send it" approves the one risky step, and nothing when there are two or when it names another button', () => {
  const two = `In Mail, every step I'd take:\n1. click "Send"\n2. click "Delete"\n\n"Send" could delete, send, quit or sign out.\n"Delete" could delete, send, quit or sign out.`;
  for (const words of ['send it', 'yes send it', 'yes delete it']) assert.equal(spokenAnswer(words, two), null, words);
  assert.equal(spokenAnswer('yes', two), 'yes');
  assert.equal(spokenAnswer('yes send it', plan('Mail', 'Open', 'Send')), 'yes');
  assert.equal(spokenAnswer('yes open it', plan('Mail', 'Open', 'Send')), null);
  assert.equal(spokenAnswer('send it', plan('Mail', 'Send', 'Send')), null, 'two buttons with the same name');
  assert.equal(spokenAnswer('send it?', 'Send $50 to Ana?'), null);
  assert.equal(spokenAnswer('delete it', 'Delete the draft and send the invoice?'), null);
});

test('a yes or no in Russian, Polish, Turkish, Swedish and Dutch is understood', () => {
  for (const words of ['да', 'oczywiście', 'evet', 'ja tack', 'jazeker', 'да, пожалуйста']) assert.equal(spokenAnswer(words, 'Delete 3 files?'), 'yes', words);
  for (const words of ['нет', 'nie', 'hayır', 'nej', 'nee', 'nej tack', 'nee bedankt', 'нет, спасибо', 'nie, dziękuję']) assert.equal(spokenAnswer(words, 'Delete 3 files?'), 'no', words);
  for (const words of ['да, но позже', 'tak, ale później', 'evet ama sonra', 'ja men inte nu', 'ja maar wacht', 'okay спасибо', 'okej tack', 'oké bedankt']) {
    assert.equal(spokenAnswer(words, 'Delete 3 files?'), null, words);
    assert.ok(onlyRepeatsAsk(words, 'Delete 3 files?'), words);
  }
});

test('the verb that approves a connected app comes from its own action, never from its name, its values or a double action', () => {
  const late = { to: 'ana@example.com', subject: 'Late' };
  for (const words of ['yes, send it later', 'yes, send it to Ben', 'yes, send it but shorter', 'yes, delete it', 'great, send it', 'send it?']) assert.equal(spokenAnswer(words, askSummary('Gmail', 'send_message', late)), null, words);
  assert.equal(spokenAnswer('yes, delete it', askSummary('Slack', 'delete_message', { id: '4' })), 'yes');
  for (const [app, action, input] of [['Send', 'delete_message', { id: '4' }], ['Slack', 'archive_message', { note: 'send it' }], ['Gmail', 'send_and_archive', late], ['Gmail', 'send_or_delete', late], ['Gmail', 'create_draft', late]])
    assert.equal(spokenAnswer('yes, send it', askSummary(app, action, input)), null, `${app} ${action}`);
});

test('a word that means something else in another language approves nothing risky, and is asked again', () => {
  for (const words of ['ja ja ja', 'Ja, ja.', 'yes ja ja', 'ja ja bitte', 'Tak', 'tak tak', 'أجل']) {
    assert.equal(spokenAnswer(words, 'Delete 3 files?'), null, words);
    assert.ok(onlyRepeatsAsk(words, 'Delete 3 files?'), words);
    if (!/yes|bitte/.test(words)) assert.equal(spokenAnswer(words, 'Open Safari?'), 'yes', words);
  }
  assert.equal(spokenAnswer('ja', 'Delete 3 files?'), 'yes');
});
