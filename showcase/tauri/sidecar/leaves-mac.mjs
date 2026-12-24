import { createHmac, randomBytes } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { asciiDigits, cardNumber, credentialLabel, credentialTurn, preciseTyped, signinPage, typedCredential } from './hardlimits-core.mjs';
import { onlyAbout, onlyControls } from './plain-words.mjs';
import { TAKEN_OUT, judge, oneTimeIsCode } from './secret-blocks.mjs';

export const KEPT_HERE = 'I kept that on this Mac.', UNSURE_HERE = 'That could be part of a card, so I kept it on this Mac. Say what the number is for, or type it in yourself.',
  SIGN_IN_HERE = "Don't say it out loud. Use your password manager, or type it in yourself.", STOPPED_HERE = 'I stopped that and kept the number on this Mac. Ask me again without it.';

const DIGITS = [
  'zero null cero nul nolla sıfır ноль нуль 零 〇 ゼロ 영 공 zéro शून्य ज़ीरो صفر אפס',
  'one uno eins um एक um uma une un ein eine één jeden bir один 一 いち 일 واحد واحدة אחת אחד',
  'two dos zwei zwo deux dois duas due twee dwa iki два две 二 两 兩 に 이 दो اثنان اثنين إثنان اتنين שתיים שניים שתים',
  'three tres drei trois três tre drie trzy üç три 三 さん 삼 तीन ثلاثة تلاتة ثلاث שלוש שלושה',
  'four cuatro vier quatre quatro quattro cztery dört четыре 四 よん 사 चार أربعة اربعة أربع ארבע ארבעה',
  'five cinco fünf cinq cinque vijf pięć beş пять 五 ご 오 पांच पाँच خمسة خمس חמש חמישה',
  'six seis sechs sei zes sześć altı шесть 六 ろく 육 छह छः छे ستة ست שש שישה',
  'seven siete sieben sept sete sette zeven siedem yedi семь 七 なな 칠 सात سبعة سبع שבע שבעה',
  'eight ocho acht huit oito otto osiem sekiz восемь 八 はち 팔 आठ ثمانية تمانية ثمان שמונה',
  'nine nueve neun neuf nove negen dziewięć dokuz девять 九 きゅう 구 नौ تسعة تسع תשע תשעה',
];
const NUMBER = new Map(DIGITS.flatMap((row, n) => row.split(' ').map((word) => [word.normalize('NFKC'), String(n)])));
for (const teens of ['ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen', 'zehn elf zwölf dreizehn vierzehn fünfzehn sechzehn siebzehn achtzehn neunzehn',
  'diez once doce trece catorce quince dieciséis diecisiete dieciocho diecinueve', 'dix onze douze treize quatorze quinze seize dix-sept dix-huit dix-neuf',
  'dieci undici dodici tredici quattordici quindici sedici diciassette diciotto diciannove', 'dez onze doze treze catorze quinze dezesseis dezessete dezoito dezenove'])
  teens.split(' ').forEach((word, i) => NUMBER.set(word, String(10 + i)));
const TENS = new Map(['twenty thirty forty fifty sixty seventy eighty ninety', 'zwanzig dreißig vierzig fünfzig sechzig siebzig achtzig neunzig',
  'veinte treinta cuarenta cincuenta sesenta setenta ochenta noventa', 'vingt trente quarante cinquante soixante', 'venti trenta quaranta cinquanta sessanta settanta ottanta novanta',
  'vinte trinta quarenta cinquenta sessenta setenta oitenta noventa'].flatMap((row) => row.split(' ').map((word, i) => [word, i + 2])));
TENS.set('dreissig', 3);
for (const [tens, units] of [['zwanzig dreißig dreissig vierzig fünfzig sechzig siebzig achtzig neunzig', 'ein zwei drei vier fünf sechs sieben acht neun']])
  for (const ten of tens.split(' ')) units.split(' ').forEach((unit, i) => NUMBER.set(`${unit}und${ten}`, `${TENS.get(ten)}${i + 1}`));
for (const [ten, value] of [...TENS].filter(([word]) => /^(?:venti|trenta|quaranta|cinquanta|sessanta|settanta|ottanta|novanta)$/.test(word)))
  'uno due tre quattro cinque sei sette otto nove'.split(' ').forEach((unit, i) => NUMBER.set(`${/^[uo]/.test(unit) ? ten.slice(0, -1) : ten}${unit}`.replace(/tre$/, i === 2 ? 'tré' : 'tre'), `${value}${i + 1}`));
'veintiuno veintidós veintitrés veinticuatro veinticinco veintiséis veintisiete veintiocho veintinueve'.split(' ').forEach((word, i) => NUMBER.set(word, `2${i + 1}`));
const TIMES = new Map([['double', 2], ['triple', 3]]);
const HAN_DIGITS = /[零〇一二两兩三四五六七八九]{2,}/g;
const KANA_DIGITS = new Map([['ぜろ', 0], ['れい', 0], ['まる', 0], ['いち', 1], ['にい', 2], ['に', 2], ['さん', 3], ['よん', 4], ['し', 4], ['ごお', 5], ['ご', 5], ['ろく', 6], ['なな', 7], ['しち', 7], ['はち', 8], ['きゅう', 9], ['く', 9]]);
const KANA_RUN = new RegExp(`^(?:${[...KANA_DIGITS.keys()].join('|')}){2,}$`);
const KANA_INSIDE = new RegExp(`(?:${[...KANA_DIGITS.keys()].join('|')}){4,}`, 'g');
const HANGUL_RUN = /^[영공일이삼사오육륙칠팔구]{2,}$/;
const HANGUL = new Map([...'영일이삼사오육칠팔구'].map((digit, n) => [digit, n]).concat([['공', 0], ['륙', 6]]));
const PAUSES = new Set(`um uh umm uhm er erm ah eh hm hmm mm like then dash hyphen space minus comma next thousand hundred
  luego después pues eh este guion puis ensuite euh ben tiret dann äh ähm öh strich poi quindi ehm trattino depois então né hã traço
  えっと ええと えーと あの で と それから のち ハイフン の 음 어 그리고 그다음 다음 다시 대시 嗯 呃 啊 那个 然后 再 杠 और फिर उम अम डैश و ثم يعني اه شرطة ו ואז אה אממ מקף`.split(/\s+/));

const BOTH = new Set('both beide beiden ambos ambas entrambi entrambe obie oba allebei ikisi оба обе 両方 둘 两'.split(' '));
const wordsOf = (text) => asciiDigits(oneTimeIsCode(String(text))).toLowerCase().replace(HAN_DIGITS, (run) => ` ${[...run].join(' ')} `).replace(KANA_INSIDE, ' $& ').match(/[\p{L}\p{M}\p{N}'’]+/gu)?.map((word) => word.replace(/’/g, "'")) ?? [];

/** How many things their sentence names ("both windows", "three tabs"), or 1. A number at the end is a name ("window two"). */
export function manySaid(text) {
  const words = wordsOf(text);
  return Math.max(1, ...words.map((word, i) => (BOTH.has(word) ? 2 : i < words.length - 1 && !/^\d+$/.test(word) ? Math.min(20, Number(NUMBER.get(word) ?? 1)) : 1)));
}

function runOfDigits(word) {
  if (HANGUL_RUN.test(word)) return [...word].map((digit) => HANGUL.get(digit)).join('');
  const kana = word.replace(/[ァ-ヶ]/g, (letter) => String.fromCharCode(letter.charCodeAt(0) - 0x60));
  if (!KANA_RUN.test(kana)) return null;
  return kana.replace(new RegExp([...KANA_DIGITS.keys()].join('|'), 'g'), (digit) => KANA_DIGITS.get(digit));
}

function valueAt(words, i, run) {
  const word = words[i];
  if (/^\d+$/.test(word)) return [word, i];
  if (word === 'quatre' && /^vingts?$/.test(words[i + 1] ?? '')) {
    const after = Number(NUMBER.get(words[i + 2]) ?? 0);
    return after ? [String(80 + after), i + 2] : ['80', i + 1];
  }
  if (TENS.has(word)) {
    const joiner = /^(?:y|e|et)$/.test(words[i + 1] ?? '') ? 2 : 1, unit = NUMBER.get(words[i + joiner]);
    if (word === 'soixante' && unit > 9) return [String(60 + Number(unit)), i + joiner];
    return unit > 0 && unit.length === 1 ? [`${TENS.get(word)}${unit}`, i + joiner] : [`${TENS.get(word)}0`, i];
  }
  const value = NUMBER.get(word) ?? (run && /^(?:oh|o)$/.test(word) ? '0' : null) ?? runOfDigits(word);
  return value === null ? null : [value, i];
}

/** The words with numbers said one after another joined: "forty two um four two" is "4242". `um` is also Portuguese for
 *  one, so umIsOne reads it that way. */
export function numbersJoined(text, { umIsOne = false } = {}) {
  const words = wordsOf(text), out = [];
  const pause = (word) => PAUSES.has(word) && !(umIsOne && word === 'um');
  let run = '', times = 1;
  const close = () => { if (run) out.push(run); run = ''; times = 1; };
  for (let i = 0; i < words.length; i++) {
    const word = words[i];
    if (TIMES.has(word)) { times = TIMES.get(word); continue; }
    if (run && pause(word)) {
      let next = i;
      while (next < words.length && pause(words[next])) next++;
      if (next < words.length && (TIMES.has(words[next]) || valueAt(words, next, run))) { i = next - 1; continue; }
    }
    const value = word === 'um' && !umIsOne ? null : valueAt(words, i, run);
    if (!value) { close(); out.push(word); continue; }
    run += value[0].repeat(times);
    i = value[1];
    times = 1;
  }
  close();
  return out.join(' ');
}
// "the first four 4242", "the last 8 digits are": how many digits follow, not digits themselves.
const HOW_MANY = /\b(first|last|next|final|other|middle) (?:two|three|four|five|six|eight|twelve|\d{1,2})\b(?: (?:digits|numbers))?/gi;
const readings = (text) => [...new Set([text, String(text).replace(HOW_MANY, '$1')].flatMap((said) => [numbersJoined(said), ...(/\bum\b/i.test(said) ? [numbersJoined(said, { umIsOne: true })] : [])]))];

const LABELS = {
  pin: [String.raw`pins?|pin ?codes?|pin numbers?|pass ?codes?|geheimzahl|clave|senha|पिन|(?:ال)?رقم السري|ה?פין`, ['ピン番号', '暗証', '핀 ?번호', '密码', '口令']],
  cvv: [String.raw`cvv2?|cvc2?|csc|(?:digits|numbers?|code)(?: that(?:'s| is))? on the back|back of (?:the|my) card|cryptogramme|prüfnummer`, []],
  card: [String.raw`cards?|card numbers?|amex|visa|mastercard|tarjetas?|carte|karte|kreditkarte|kartennummer|kreditkartennummer|carta|cart[ãa]o|कार्ड|(?:ال)?بطاق(?:ة|ه|تي)|ה?כרטיס`, ['カード', '카드', '卡号', '卡號', '银行卡', '信用卡']],
  social: [String.raw`(?:social security|social|ssn|tax id|taxpayer id|ein)(?: numbers?)?(?:'s)?(?! (?:media|calendar|life|network|networks|app|apps|post|posts|account|accounts|feed|team|event|studies|club|skills|worker|work|security (?!number|is|digits)))|seguridad social|dni|sécurité sociale|sozialversicherungsnummer|codice fiscale|cpf|आधार|ה?תעודת זהות`, ['マイナンバー', '주민', '身份证']],
  account: [String.raw`routing numbers?|account numbers?|cuenta|compte|kontonummer|conto|conta|खाता|(?:ال)?حساب(?:ي)?`, ['口座番号', '계좌']],
};
const labelled = (kinds, flags = 'gu') => new RegExp(`(?<![\\p{L}\\p{M}\\p{N}])(?:${kinds.map((kind) => LABELS[kind][0]).join('|')})(?![\\p{L}\\p{M}\\p{N}])|${kinds.flatMap((kind) => LABELS[kind][1]).join('|') || '(?!)'}`, flags);
const NUMBERED = labelled(Object.keys(LABELS));
const SOCIAL = labelled(['social'], 'u'), PIN = labelled(['pin'], 'u'), CVV = labelled(['cvv'], 'u'), CARD = labelled(['card'], 'u');
const OTHER_CODE = /(?:zip|postal|post|area|country|error|status|exit|promo|discount|coupon|voucher|dress|colou?r|source|http|product|qr|bar|airport|course|morse|response|sample|clean) codes?$|codes?(?= (?:review|editor|base|block|sample|line|lines)\b)|(?:post|report|score|birthday|flash|sim|graphics|index|business|gift|greeting|trading|playing|boarding|key) cards?$|(?:savings|checking|twitter|instagram|github|email|work|school) accounts?$|código postal|codigo postal|code postal|codice postale/u;
const PLAIN_BEFORE = /(?:^| )(?:in|since|until|by|at|on|around|about|before|after|over|under|for|from|line|lines|page|room|version|chapter|episode|step|request|pr|issue|ticket|bug|channel|port|localhost|flight|route|year|en|desde|hasta|im|seit|aus|von|vom|bis|ab|à|depuis|nel|dal|em)$/;
const UNITS = String.raw`dollars?|euros?|bucks|pounds|cents|percent|points|people|users|customers|followers|subscribers|likes|views|times|seconds|milliseconds|minutes?|hours?|days?|weeks?|months?|years?|miles|kilometers|meters|feet|foot|inches|inch|pixels|px|by|x|am|pm|files|lines|rows|items|copies|cities|calories|steps|tokens|pages|words|groups?|parts?|more|requests|tests|usd|eur|gbp|characters|digits?|euro|dólares|minutos|usuarios|prozent|minuten|minutes|円|원|元|块|分|時|年|月|日|行|ピクセル|人|個|个|줄|분|시|년|명|개|원`;
const PLAIN_AFTER = new RegExp(`^ ?(?:${UNITS})(?![a-z])`);
const COPULA = String.raw`(?:is|are|was|were|it's|equals|es|son|est|sont|ist|sind|lautet|è|é|sono|são|to|jest|är|adalah)`;

const EXPIRES = /(?:^| )(?:expir\p{L}*|exp|valid (?:until|through|thru)|good through)(?: [\p{L}']+){0,2} \d+(?: \d+)?/gu;
function namedNumber(words) {
  for (const label of words.matchAll(NUMBERED)) {
    const upTo = words.slice(0, label.index + label[0].length), rest = words.slice(upTo.length);
    if (OTHER_CODE.test(upTo) || /^ (?:review|editor|base|block|sample|line|lines)\b/.test(rest)) continue;
    if (PIN.test(label[0]) && new RegExp(`^(?: number)?(?:'s| ${COPULA}) (?:\\p{L}+ )?\\d+(?! ?(?:${UNITS}))`, 'u').test(rest)) return true;
    const social = SOCIAL.test(label[0]), card = !social && !CVV.test(label[0]) && CARD.test(label[0]), whole = /^(?:cards? numbers?|visa|amex|mastercard)$/.test(label[0]) || /^ numbers?\b/.test(rest);
    for (const value of words.matchAll(/(?<!\d)\d{3,}(?!\d)/g)) {
      const before = words.slice(0, value.index).trimEnd(), after = words.slice(value.index + value[0].length);
      if (PLAIN_AFTER.test(after) || value[0].length <= 4 && PLAIN_BEFORE.test(before) && !(social && /(?:ends?|ending) (?:in|with)$/.test(before)) || social && value[0].length < 4 && !new RegExp(`(?:'s| ${COPULA})$`).test(before)) continue;
      if (value.index < label.index && !/^ ?(?:is|are|was|es|est|ist|è|é|は|が|是|है|هو|הוא|as|for) /.test(after)) continue;
      if (card && value[0].length <= 4 && (value[0].length < 4 || !whole && /(?:ending|ends|last four|last 4|last)(?: (?:in|with|are|is|digits))*$/.test(before))) continue;
      return true;
    }
  }
  return false;
}

const MIXED = String.raw`(?=[\p{L}\d]*\d)(?=[\p{L}\d]*\p{L})[\p{L}\d]{4,}`;
const NOT_A_PASSWORD = `(?:a|an|the (?:same|one|wrong|right|problem|only|issue)|not|no|wrong|right|correct|incorrect|invalid|required|needed|necessary|missing|gone|lost|forgotten|reset|changed|changing|blocked|locked|compromised|leaked|exposed|public|long|short|too|very|so|really|still|already|never|always|being|been|about|expired|expiring|different|hard|easy|strong|weak|safe|secure|good|bad|fine|ok|okay|stored|saved|kept|protected|hidden|showing|visible|on|in|at|under|with|for|from|due|old|new|out|what|that|it|this|there|working|broken|written|taped|supposed|asked|asking|optional|empty|blank|set|up|or|and|if|when|because|case|sensitive|ready|slow|important|stupid|annoying|automatic|generated|encrypted|hashed)`;
const VALUE = String.raw`[\p{L}\p{M}\p{N}]`, EDGE = String.raw`(?<![\p{L}\p{M}\p{N}])`;
const PASS = String.raw`(?:pass ?words?|pass ?codes?|pass ?phrases?|pwd)(?! (?:managers?|polic(?:y|ies)|settings?|fields?|box|page|screen|prompt|hints?|strength|generators?|requirements|rules|reset|resets|protection|prot|less|app|apps|sharing|vault))`;
const NOT_SAID_FIRST = `(?:what|what's|which|where|who|how|this|that|it|its|here|there|he|she|they|not|so|and|or|but|if|when|because|problem|issue|question|one|thing|reason|trouble|wrong|first|second|next|step|only|same|username|email|name|service|site)`;
const PASSWORDS = [
  new RegExp(`${EDGE}${PASS}(?:'s| colon| equals) (?!${NOT_A_PASSWORD}(?: |$))${VALUE}`, 'u'),
  new RegExp(`${EDGE}(?:make|set|change) (?:the|my|our)(?: [\\p{L}']+){0,2}? ${PASS} (?!${NOT_A_PASSWORD}(?: |$)|to(?: |$)|every(?: |$))${VALUE}+$`, 'u'),
  new RegExp(`${EDGE}(?:(?:recovery|backup|seed|mnemonic) (?:codes?|phrases?|words?|keys?)|(?:api|secret|private|access|license) keys?)(?:'s| is| are| was| were) (?!${NOT_A_PASSWORD}(?: |$))${VALUE}`, 'u'),
  /(?<!\p{L})security (?:code|number)(?:'s| is| was)? \d{3}$|(?<![\p{L}\p{N}])\d{3} is (?:the|my) security code$/u, // three figures are the back of a card, never a one-time code
  new RegExp(`${EDGE}pass ?phrases?(?:'s| is| was) (?:[\\p{L}\\p{N}']+ ){2,}[\\p{L}\\p{N}']+$`, 'u'),
  new RegExp(`^(?:.* )?(?!${NOT_SAID_FIRST} )[\\p{L}\\p{N}']+ (?:is|was) (?:my|the|our|his|her|their)(?: (?!new password policy)[\\p{L}\\p{N}']+){0,2} ${PASS}(?: (?:for|to|on|now)(?: .*)?)?$`, 'u'),
  new RegExp(`${EDGE}(?:use|try|put|type|enter|set) (?:[\\p{L}\\p{N}']+ ){1,4}?(?:as|for|in as|in for) (?:my|the|our|a)(?: [\\p{L}']+){0,2} ${PASS}`, 'u'),
  new RegExp(`${EDGE}(?:it's|it is|that's) ${VALUE}+ for (?:my|the|our)(?: [\\p{L}']+){0,2} ${PASS}`, 'u'),
  new RegExp(`^(?=.*${EDGE}(?:${PASS}|log ?in|sign ?in|contraseña|passwort|kennwort|mot de passe|senha)).*(?<!(?:for|to|on|in|into|from|with|at|of|para|für|pour) )${EDGE}${MIXED}(?![\\p{L}\\d])`, 'u'),
  /(?<!\p{L})(?:hasło|пароль|şifrem?|parolam?|lösenord(?:et)?|wachtwoord|kata (?:laluan|sandi)(?: saya)?|adgangskode|passord(?:et)?|salasana|heslo|jelszó|parola mea|mật khẩu)(?: (?:to|jest|это|är|is|adalah|er|on|je|este|là))? (?!(?:nie|не|yanlış|fel|fout|salah|verkeerd|zły|złe|неверный|неправильный|истёк|истек|забыт|устарел|unuttum|glömt|vergeten|wygasło|to|jest|это|är|is|adalah|er|on|je|to|do|для|od|för|för|voor|till|för|untuk|och|en|i|и|dan|için|ve|çok|zbyt|слишком|för|te|terlalu|men|mycket)(?: |$))[\p{L}\p{N}]+$/u,
  new RegExp(`${EDGE}(?:pass ?words?|pass ?codes?|pass ?phrases?|pwd)(?: (?!and |or |but |because )[\\p{L}\\p{N}']+){0,6}? (?:is|was|are|equals)(?: now)? (?!${NOT_A_PASSWORD}(?: |$))${VALUE}`, 'u'),
  new RegExp(`${EDGE}(?:change|set|make|update|reset) (?:[\\p{L}']+ ){0,5}?(?:pass ?word|pass ?code|pass ?phrase|pin) to (?!(?:something|be|a|an|one|get|my old)(?: |$))${VALUE}`, 'u'),
  new RegExp(`${EDGE}(?:pass ?words?|pass ?codes?|contraseña|passwor[td]|kennwort|senha|mot de passe) (?=[\\p{L}\\d]*\\d)[\\p{L}\\d]{4,}`, 'u'),
  /(?<![\p{L}])(?:log|sign) (?:me |us )?(?:in|into|on)(?: to)?(?: [\p{L}\p{N}']+){0,3}? with (?=\p{L}*\d)(?=\d*\p{L})[\p{L}\d]{6,}/u,
  /(?<!\p{L})(?:contraseña|clave)(?: \p{L}+){0,4}? (?:es|era|son) (?!(?:la|el|los|las|correcta|incorrecta|segura|débil|fuerte|la misma|muy|demasiado|no|obligatoria|necesaria|larga|corta|que|de|una?|para)(?: |$))[\p{L}\p{N}]/u,
  /(?<!\p{L})mot de passe(?: \p{L}+){0,4}? (?:est|c'est|était) (?!(?:correct|incorrect|faux|bon|expiré|requis|trop|très|le même|pas|oublié|obligatoire|sûr|faible|fort|sur|dans|un)(?: |$))[\p{L}\p{N}]/u,
  /(?<!\p{L})(?:passwort|kennwort)(?: \p{L}+){0,4}? (?:ist|lautet|war) (?!(?:falsch|richtig|korrekt|abgelaufen|zu|sehr|nicht|das gleiche|dasselbe|sicher|schwach|stark|nötig|erforderlich|weg|auf|im|in|ein)(?: |$))[\p{L}\p{N}]/u,
  /(?<!\p{L})(?:password|parola d'ordine|parola chiave)(?: \p{L}+){0,4}? (?:è|e'|era) (?!(?:corretta|sbagliata|errata|scaduta|troppo|molto|la stessa|sicura|debole|forte|richiesta|necessaria|non|nel|sul|una)(?: |$))[\p{L}\p{N}]/u,
  /(?<!\p{L})senha(?: \p{L}+){0,4}? (?:é|era) (?!(?:correta|incorreta|errada|segura|fraca|forte|muito|a mesma|obrigatória|necessária|não|uma?)(?: |$))[\p{L}\p{N}]/u,
  /(?:パスワード|合言葉)[はがを]? ?(?![はがを])(?!(?:何|なに|なん|どこ|どう|違|間違|正し|忘|変|安全|弱|強|必要|同じ|ない|無|教え|見|リセット|設定|長|短|わか|思い出)|$)[\p{L}\p{N}]+(?:です|だよ|に変えて|にして)?$/u,
  /(?:비밀번호|암호)(?:는|은|가|이) (?!(?:뭐|무엇|어디|틀|맞|잊|까먹|변경|바꿔|바꾸|재설정|안전|약|강|필요|같|없|알려|보여|찾|길|짧))[\p{L}\p{N}]+/u,
  /(?:비밀번호|암호)(?:는|은|가|이|를)? ?(?!는|은|가 ?|를)(?!(?:뭐|무엇|어디|틀|맞|잊|까먹|변경|바꿔|바꾸|재설정|안전|약|강|필요|같|없|알려|보여|찾|길|짧)|$)[\p{L}\p{N}]+/u,
  /(?:密码|密碼|口令)(?:是|为|為|叫|：|:)? ?(?!(?:是|为|為|叫|什么|什麼|多少|哪|错|錯|对|對|忘|不|安全|弱|强|必|需|一样|过期|没|怎么|在|改|重置|管理|太|很|吗|嗎|呢|了)|$)[\p{L}\p{N}]+/u,
  /पासवर्ड (?!(?:क्या|गलत|सही|भूल|कहाँ|कहां|बदल|रीसेट|नहीं|सुरक्षित|बहुत|कैसे|वही|है|दिखा|बता)(?: |$))[\p{L}\p{M}\p{N} ]+ (?:है|हैं)$/u,
  /(?:كلمة (?:المرور|السر|مروري|سري)|الباسورد|باسوردي)(?: الخاصة بي)?(?: (?:هي|هو))? (?!(?:خطأ|صحيحة|خاطئة|غير|ضعيفة|قوية|آمنة|نسيت|ما|ليست|لا|في|على|مطلوبة|منتهية)(?: |$))[\p{L}\p{N}]/u,
  /ה?(?:סיסמה|סיסמא)(?: שלי)?(?: (?:היא|זה))? (?!(?:שגויה|נכונה|לא|חלשה|חזקה|בטוחה|מה|פגה|ארוכה|קצרה|של|שלי|היא|נדרשת)(?: |$))[\p{L}\p{N}]/u,
];
const TAIL = String.raw`(?:'s| (?:is|are|was|it's|es|est|ist|lautet|è|é|please|again|now|here|um|uh))*`;
const FOR = String.raw`(?: (?:for|to|on|of|del|de|du|des|für|vom|von|pour|per|do|da)(?: [\p{L}']+){1,3})?`;
const OPEN_PASSWORD = new RegExp(`(?<!\\p{L})(?:${PASS}|(?:backup|recovery) codes?|contraseña|clave|mot de passe|passwort|kennwort|senha|hasło|пароль|şifrem?|lösenord|wachtwoord)${FOR}${TAIL}$|(?:パスワード|合言葉)(?:は|が)?$|(?:비밀번호|암호)(?:는|은)?$|(?:密码|密碼|口令)是?$|पासवर्ड(?: है)?$|(?:كلمة (?:المرور|السر)|الباسورد)(?: هي)?$|ה?(?:סיסמה|סיסמא)(?: שלי)?(?: היא)?$`, 'u');
const OPEN_NUMBER = new RegExp(`(?:${NUMBERED.source})(?: ?(?:番号|番號|번호|号码|號碼|नंबर))?${FOR}${TAIL}(?: ?(?:は|는|은|是|है|هو|הוא))?$`, 'u');
/** Three figures after it are the back of a card, more are a sign-in code. */
const OPEN_THREE = new RegExp(`(?<!\\p{L})security (?:code|number)${TAIL}$`, 'u');
const REQUEST = /^(?:(?:hydra|hey|okay|ok|please|now|and|then|so|can you|could you|would you|will you|por favor|bitte|puedes|kannst du|peux tu) )*(?:open|close|quit|launch|start|stop|pause|resume|play|skip|show|hide|find|search|look|google|check|read|write|draft|make|create|add|set|remind|schedule|cancel|move|copy|paste|save|send|text|call|email|message|reply|turn|go|switch|scroll|click|press|tap|type|enter|delete|remove|rename|summari[sz]e|translate|explain|tell|give|help|fix|run|build|deploy|update|change|reset|book|order|buy|list|sort|take|put|bring|mute|unmute|what|what's|whats|when|where|who|why|how|which|is|are|do|does|did|can|could|should|will|abre|abrir|cierra|pon|busca|muestra|ouvre|ferme|mets|cherche|montre|öffne|schließ|schließe|spiel|spiele|such|suche|zeig|zeige|apri|chiudi|metti|cerca|mostra|abra|feche|toque|mostre|otwórz|открой|включи|öppna|spela|aç)(?: |$)|^(?:打开|打開|播放|关闭|關閉|搜索|帮我)|(?:開いて|閉じて|再生して|見せて|探して|열어|틀어|닫아|보여)(?:줘|ください)?(?:요)?$/u;
const PLAIN_REPLY = /^(?:(?:yes|yeah|yep|no|nope|ok|okay|sure|thanks|thank you|never ?mind|nothing|forget it|cool|great|good|nice|perfect|right|got it|i see|hello|hi|hey|bye|wait|hold on|hydra|please|sorry|not now|all good|looks good|it works|that's all|that's it|gracias|danke|merci|grazie|obrigado|um|uh|sí|si|oui|ja|nein|non|sim|não) ?)+$/;

/** A sentence that names a card, a PIN, a password or a social security number and then gives it. */
const givesSecret = (words) => namedNumber(words) || PASSWORDS.some((pattern) => pattern.test(words));
/** Three digits, two, then four, said or written apart: a social security number with or without its name. */
const SSN_SHAPE = /(?<![\d.])\d{3}[ -]\d{2}[ -]\d{4}(?![\d.])/;

/** Words that hold a card number, a key or a password. They never go to a model that is not on this Mac. */
export function secretSaid(text, { typed = false } = {}) {
  if (typed) return !!preciseTyped(text);
  if (typedCredential(text) || SSN_SHAPE.test(asciiDigits(text))) return true;
  const all = readings(text);
  return all.some((words) => !!typedCredential(words) || givesSecret(words)) || !!cardIn([read(text)]) || !!socialIn([read(text)]);
}

const PASSWORD_WORD = /(?<!\p{L})(?:pass ?words?|pass ?codes?|pass ?phrases?|pwd|contraseñas?|mots? de passe|\p{L}*passw(?:ort|orte|örter)|\p{L}*kennwort|senhas?|wachtwoord(?:en)?|hasł[oa]|парол(?:ь|я|и|ем)|şifre\p{L}*|parola\p{L}*|lösenord(?:et)?|adgangskoden?|passord(?:et)?|salasana\p{L}*|heslo|jelszó|mật khẩu|kata (?:sandi|laluan)|κωδικ\p{L}+|pw)(?!\p{L})/gu;
const LETS_IN = /(?<!\p{L})(?:(?:log|sign|get|let) (?:(?:me|us) )?(?:in|into|on)(?: to)?|unlock)(?: [\p{L}']+){0,3}? (?:with|using) (.+)$/u;
/** Said aloud, a password word stays with everything around it unless all of that is plain talk about passwords: "I forgot my password". */
function mayGivePassword(text) {
  const words = wordsOf(text).join(' ').replace(NAMES_A_THING, ' '), lets = LETS_IN.exec(words)?.[1];
  if (lets && !/^\d{1,8}$/.test(numbersJoined(lets)) && !plainTalk(lets)) return true;
  const rest = words.replace(PASSWORD_WORD, ' ');
  return rest !== words && !plainTalk(rest) && !asksAbout(words);
}
const plainTalk = (words) => onlyAbout(words.split(' ').filter(Boolean));
/** "password manager", "password reset": the word is part of another thing's name. */
const NAMES_A_THING = /(?<!\p{L})(?:pass ?words?|pass ?codes?) (?:managers?|resets?|protection|policy|policies|settings?|fields?|hints?|strength|lengths?|generators?|requirements|rules|apps?)(?!\p{L})/gu;
const POLITE = /^(?:(?:hydra|hey|okay|ok|please|now|and|then|so|um|uh|can you|could you|would you|will you) )+/;
const TO_SOMEONE = /^(?:tell|text|message|email|ask|remind|send|call|reply to|write to) (?:my |the )?\p{L}+ /u;
const ASKING = /^(?:what|what's|whats|which|who|who's|where|where's|when|why|how|is|are|was|were|did|does|do|has|have|search|google|look up|look for|find|read|show|open|play|launch|summari[sz]e|explain|tell me|remind me|wo|wie|warum|wer|welches|dónde|cómo|qué|cuál|où|comment|quel|pourquoi|dove|come|qual|quale|onde|waar|hoe|gdzie|jakie|где|как|какой)(?: |$)/;
const BY_NAME = /^(?:open|play|launch|find|search|google|show)(?: |$)/, IS = /(?<!\p{L})(?:is|are|was|were|it's|that's|equals)(?!\p{L})/u;
/** A question or a request that names a password and gives none: nothing unknown stands where the password itself would be said. */
function asksAbout(said) {
  const words = said.replace(POLITE, '');
  if (TO_SOMEONE.test(words) && !/^tell me /.test(words)) return plainTalk(words.replace(TO_SOMEONE, '').replace(PASSWORD_WORD, ' '));
  if (!ASKING.test(words)) return false;
  const names = [...words.matchAll(PASSWORD_WORD)];
  if (BY_NAME.test(words) && names.every(([name]) => !/^(?:pass|pw)/.test(name)) && !IS.test(words)) return true;
  return names.every((name) => {
    const before = words.slice(0, name.index).trim(), after = words.slice(name.index + name[0].length).trim(), next = after.split(' ')[0], is = IS.exec(after);
    if (next && !plainTalk(next) || is && !plainTalk(after.slice(is.index).replace(PASSWORD_WORD, ' '))) return false;
    const given = /^(.*?)(?:^| )(?:is|was|as|be|in for) (?:my|the|our|his|her|their|a)(?: [\p{L}']+){0,2}$/u.exec(before)?.[1] ?? /^(?:is|was) (.*) (?:my|the|our|his|her|their)(?: [\p{L}']+)?$/u.exec(before)?.[1];
    return !given || plainTalk(given);
  });
}

/** The numbers in a sentence that could be part of a longer one: not a count ("10 minutes"), not when a card runs out. */
const groupsOf = (words) => [...words.replace(EXPIRES, ' ').matchAll(/(?<!\d)\d+(?!\d)/g)].filter((value) => !PLAIN_AFTER.test(value.input.slice(value.index + value[0].length))).map((value) => value[0]);
// The words around a number while it is being given ("the first half is", "and at the end"). A sentence with any other
// word in it is about an amount, a date or a place, and its numbers are never joined with another sentence's.
const GIVING = new Set([...PAUSES, ...`the a my it it's its is are was has goes so i think got yeah yes okay ok sorry wait hold on let me see now oh well also
  quadruple number numbers digit digits group groups half part bit rest first second third fourth last middle final finally end ending ends start starts begins front back says with in at of for from to more
  and y e et und で と es son est sont ist sind è sono é são el los la las le les der die das mi mon ma mein meine il lo mio mia o os meu minha primero primera primeros última últimos première premiers dernière derniers erste ersten letzte letzten`.split(/\s+/)]);
const read = (text) => {
  const sides = String(text).length > LONG ? [''] : readings(text), words = sides[0], said = words.split(' ');
  return { text, words, sides: sides.map(groupsOf), trailing: /(?<!\d)\d{8,}$/.test(words), short: said.length <= 6 || said.every((word) => word.length === 1),
    giving: CARD.test(words) || words.replace(EXPIRES, ' ').replace(NUMBERED, ' ').split(' ').every((word) => !word || /^\d+$/.test(word) || GIVING.has(word)),
    request: REQUEST.test(words), reply: PLAIN_REPLY.test(words) };
};
const CARD_CUTS = { 14: [4, 10], 15: [4, 10], 16: [4, 8, 12] };
/** Whether the numbers given in neighbouring turns make a card that ends in the last of them: cut where a card is cut, or with eight digits said in one go. */
function cardIn(turns) {
  for (const side of [0, 1, 2, 3]) {
    const groups = turns.flatMap((turn, at) => { const all = turn.sides[side] ?? turn.sides[0]; return (turn.giving ? all : turn.trailing ? all.slice(-1) : []).map((digits) => ({ digits, at })); });
    for (let from = 0; from < groups.length; from++) {
      const cuts = [];
      let joined = '', long = false;
      for (let to = from; to < groups.length && joined.length + groups[to].digits.length <= 19; to++) {
        if (joined) cuts.push(joined.length);
        joined += groups[to].digits;
        long ||= groups[to].digits.length >= 8;
        if (cuts.length && (long || cuts.every((cut) => CARD_CUTS[joined.length]?.includes(cut))) && groups[to].at === turns.length - 1 && cardNumber(joined)) return { from: groups[from].at, to: groups[to].at };
      }
    }
  }
  return null;
}

const SOCIAL_CUTS = [3, 5], SOCIAL_NUMBER = /^(?!000|666|9|123456789)\d{3}(?!00)\d{2}(?!0000)\d{4}$/;
const bare = ({ words }) => words.split(' ').every((word) => /^\d+$/.test(word) || PAUSES.has(word));
/** Nine digits and nothing else, in one turn or cut where a social security number is cut. "612 345 678" is a phone number. */
function socialIn(turns) {
  const here = turns.at(-1);
  if (!here?.giving) return null;
  for (let from = turns.length - 1, digits = ''; from >= 0 && (from === turns.length - 1 || bare(turns[from]) && bare(here)); from--) {
    const said = (turns[from].sides[0] ?? []).join('');
    if (digits && !SOCIAL_CUTS.includes(9 - digits.length)) return null;
    digits = said + digits;
    if (digits.length > 9 || !said) return null;
    const written = asciiDigits(turns.slice(from).map((turn) => turn.text).join(' ')).match(/\d+/g) ?? [];
    if (SOCIAL_NUMBER.test(digits) && /^(?:1*|9|3?2?4?)$/.test(written.map((group) => group.length).join(''))) return { from };
  }
  return null;
}

const JOIN_MS = 2 * 60_000, LONG = 300;
const HANDS_OVER = /^(?:tell|text|send|message|email|reply|write|remind|say)(?: (?!can |could |for |if |about |what |which |send me|give me|get |ask |resend|reset|change|to )[\p{L}']+)*$/u, WITH_IT = /^(?:is|was|it's|it is|that's) \S/;
const ASKS = /忘|잊|(?:^| )(?:forgot|forget|lost|lose|need|want|declined|stolen|looking|can't|cannot|don't|didn't|wrong|problem|about|olvidé|perdí|oublié|perdu|vergessen|verloren)(?: |$)/;
/** "That was my password": the sentence before was the secret. */
const AFTERWARDS = new RegExp(`^(?:and |oh |sorry |so )*(?:that|this|it|which)?(?:'s| is| was) (?:my|the|our|his|her|their)(?: [\\p{L}\\p{N}']+){0,3}? (?:${PASS}|pin(?: ?codes?| numbers?)?|(?:backup|recovery) codes?)$`, 'u');
/** A card or a password said over more than one turn. check() looks at the words with the turns before them;
 *  earlier: the turns already in the conversation that hold part of one. note() adds what was said. */
export function createSplitSecrets({ now = Date.now } = {}) {
  let turns = [];
  const recent = () => (turns = turns.filter((turn) => now() - turn.at < JOIN_MS));
  const opens = ({ words, sides, request }) => (request || asksAbout(words)) && !HANDS_OVER.test(words) || ASKS.test(words) || OTHER_CODE.test(words) ? null : OPEN_PASSWORD.test(words) ? 'password'
    : OPEN_THREE.test(words) ? 'three' : OPEN_NUMBER.test(words) || sides[0].length && words.search(NUMBERED) >= 0 ? 'number' : null;
  const lettered = (turn) => {
    const said = turn.words.split(' ').filter((word) => !GIVING.has(word)), joined = said.join('');
    return said.every((word) => /\d/.test(word) || word.length === 1) && new RegExp(`^${MIXED}$`, 'u').test(joined) && joined.length <= 12;
  };
  return {
    check(text, { typed = false } = {}) {
      const before = recent(), here = read(text), last = before.at(-1), number = here.giving && here.sides[0].length > 0;
      const parts = (at) => before.slice(at).filter((turn) => !turn.kept && (turn.giving || turn.trailing) && turn.sides[0].length).map((turn) => turn.text);
      const card = cardIn([...before, here]);
      if (card && card.from < before.length) return { secret: true, earlier: parts(card.from) };
      const social = number && !typed ? socialIn([...before, here]) : null;
      if (social && social.from < before.length) return { secret: true, earlier: parts(social.from) };
      if (last && number && here.sides[0].join('').length === 4 && /(?<![\d.])\d{3}[ -]\d{2}$/.test(asciiDigits(last.text))) return { secret: true, earlier: last.kept ? [] : [last.text] };
      if (last && !typed && !last.kept && AFTERWARDS.test(here.words)) return { secret: true, earlier: [last.text] };
      if (secretSaid(text, { typed }) || !typed && mayGivePassword(text)) return { secret: true, earlier: [] };
      if (!last || typed) return { secret: false, earlier: [] };
      const more = here.short && (!here.request || WITH_IT.test(here.words) && !plainTalk(here.words)) && !here.reply;
      const secret = last.open === 'password' ? more || number || lettered(here) : last.open === 'three' ? here.sides.some((groups) => groups.join('').length === 3) : last.open ? number
        : last.kept && (number || ` ${here.words}`.search(EXPIRES) >= 0 || last.more && more);
      return { secret, earlier: secret && last.open === 'number' && number ? parts(before.findLastIndex((turn) => turn.words.search(NUMBERED) >= 0)) : [] };
    },
    /** More digits than a code has, and nothing that says what they are: it can be the most of a card. Nobody can tell yet, so it stays. */
    unsure(text) {
      const here = read(text), fours = (turn) => turn.giving && turn.sides[0].join('').length % 4 === 0 && turn.sides[0].every((group) => group.length === 4);
      if (!here.request && here.sides[0].length && fours(here)) { const before = recent().slice(-2); let n = here.sides[0].length; for (const turn of before.reverse()) { if (!turn.sides[0].length || !fours(turn)) break; n += turn.sides[0].length; } if (n > 2) return true; } // three groups of a card, said one by one
      return (here.giving || here.trailing) && !here.request && here.sides.some((groups) => groups.join('').length > 8);
    },
    /** They are about to say a password: "my password is". */
    asksToHear: (text) => { const here = read(text); return opens(here) === 'password'; },
    /** The next words may be the secret itself: wait for the whole sentence before any of it leaves. */
    waiting: () => { const last = recent().at(-1); return !!last && (last.kept || !!last.open && last.open !== 'three'); },
    note(text, { kept = false } = {}) {
      const last = recent().at(-1), here = read(text), still = !here.request && !here.sides[0].length ? last?.open : null;
      turns = [...turns.slice(-11), { ...here, kept, open: opens(here) === 'password' ? 'password' : kept ? null : opens(here) ?? still, more: kept && (PASSWORDS.some((pattern) => pattern.test(here.words)) || mayGivePassword(text)), at: now() }];
    },
    /**
     * Each sentence, once, the moment it is said: its turn can come later, or never, and the next words may still go on in it.
     * `stays` is the line that says why it goes nowhere. A later sentence can still set it, for one that waits for its turn.
     */
    hear(text, { typed = false } = {}) {
      const { secret, earlier } = this.check(text, { typed }), one = { stays: secret ? KEPT_HERE : typed ? null : this.asksToHear(text) ? SIGN_IN_HERE : this.unsure(text) ? UNSURE_HERE : null, earlier };
      for (const turn of turns) if (turn.one && earlier.includes(turn.text)) turn.one.stays = KEPT_HERE;
      this.note(text, { kept: secret || one.stays === UNSURE_HERE });
      turns.at(-1).one = one;
      return one;
    },
    clear() { turns = []; },
  };
}

/** Words that may be kept, or shown to a model again later. */
export const safe = (text) => !!text && text.length <= 512 && !credentialTurn(text) && !secretSaid(text);

/** An unfinished sentence that may still become one: any number, or a word for a password or a sign-in. */
export function maySaySecret(text) {
  const words = wordsOf(text).filter((word) => !/^(?:me|us|my|the|a|an|this|that|our|your)$/.test(word));
  if (/\d/.test(asciiDigits(text)) || secretSaid(text) || credentialTurn(text) || credentialLabel(text)) return true;
  return words.some((word, i) => {
    if (TENS.has(word) || TIMES.has(word) || runOfDigits(word)) return true;
    if (NUMBER.has(word) && (NUMBER.get(word) !== '1' || i === words.length - 1 || NUMBER.has(words[i + 1]))) return true;
    const pair = `${word} ${words[i + 1] ?? ''}`.trim();
    return credentialLabel(word) || credentialLabel(pair) || signinPage(pair);
  });
}

/** Words of a sentence still being said that may already go to a cloud model: a control, and names that are known. Whatever else they say waits. */
export const onlyControlsSaid = (text, names) => mayGoEarly(text) && onlyControls(wordsOf(text), names);
export const mayGoEarly = (text) => !maySaySecret(text) && !secretSaid(text);

/** Asking to tell, send or type something: what comes last can still turn it into a secret. "Tell me about whales" asks Hydra itself, and "my last
 *  email" or "what did Ana say" passes nothing on. */
const PASSES_ON = new RegExp(`(?<=^|[^\\p{L}])(?<!(?:^|[^\\p{L}])(?:a|an|the|my|your|our|his|her|their|this|that|any|no|new|last|first|next|latest|unread|recent|of|by) )(?:${`tell|let|text|send|message|dm|e-?mail|mail|forward|reply|respond|answer|write|type|enter|input|paste|dictate|fill|say|remind|note|jot|rename|name|call|post|comment|tweet|share
  dile|dime|manda|mandale|envia|enviale|escribe|escribele|responde|dis|dites|envoie|envoyez|ecris|ecrivez|reponds|sag|sage|schick|schicke|sende|schreib|schreibe|antworte|scrivi|invia|rispondi|di|diga|envie|escreva|digita|digite`.split(/\s+/).join('|')}|(?:change|set|edit) (?:it|this|that|(?:the|my) [\\p{L} ]+?) (?:to|as|into))(?=$|[^\\p{L}])(?!\\s+(?:me|us) (?:about|what|when|where|who|why|how|if|the|a|an|my|more|which)(?=$|[^\\p{L}]))`, 'gu'), QUESTION = /^(?:what|who|when|where|why|how|which|did|does|do|is|are|was|were|has|have)(?=$|[^\p{L}])/u, NEXT_STEP = /(?:^|[^\p{L}])(?:and|then|to|or|please|you|also|just|now)[ ,]+$/u;
const passesOn = (words) => [...words.matchAll(PASSES_ON)].some((hit) => !QUESTION.test(words) || NEXT_STEP.test(words.slice(0, hit.index)));
/** The last word leaves a place open: "open", "what is my", "play something by". */
const LEFT_OPEN = new RegExp(`(?:^|[^\\p{L}])(?:${`a an the my your our his her their its this these those some any no and or but nor so then because if when while that which who whose than
  to of for from with without in on at by as into onto over under about between near like is are was were be am has have will would can could should do does did it's i'm that's
  called named titled saying says say said tell open go show find search look play read add make start close move use get give put set turn want need
  y o el la los las un una de del en con por para mi tu su que es et ou le les des du au aux dans avec pour par mon ma mes est und oder der die das ein eine mit von zu im fur mein meine ist e il lo gli di con per mio mia os um uma do da no na com meu minha`.split(/\s+/).join('|')})$`, 'u');
const folded = (text) => String(text).normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/[’`]/g, "'").replace(/\s+/g, ' ').trim();
/** Words that wait for the real end of the sentence, also when the voice has just gone quiet. */
export const waitsForEnd = (text) => { const words = folded(text); return !words || !mayGoEarly(text) || passesOn(words) || /[,:;\-–—…]$|\.\.\.$/.test(words) || LEFT_OPEN.test(words.replace(/[^\p{L}\p{N}']+$/u, '')); };

const LONG_RUN = /\d(?:[\s-]*\d){3,}/g;
const PIECE = /(\n|\\n| \| )/;
/** Where one of our own lines names a window. A page can write "window 482913" too, but then not with a title after it. */
const OUR_WINDOW = /\bwindow \d+(?=[ ,:]*["“]|[.,:;]|$)/gi, OUR_ID = /^\s*\[?\d{1,3}\]?\s/;
function eachPiece(text, options) {
  let before = '';
  return String(text).split(PIECE).map((line) => {
    if (PIECE.test(line) || !line.trim()) return line;
    const plain = line.replace(OUR_WINDOW, 'window').replace(OUR_ID, ''), hidden = secretSaid(plain, options) || !!before && plain.length <= 80 && secretSaid(`${before} ${plain}`, options);
    before = hidden ? '' : plain.slice(-80);
    return hidden ? TAKEN_OUT : line;
  }).join('');
}
/**
 * Text without what gives a password, a key or a card number, by what the words say. What was said and written in a chat loses that piece.
 * found: files, web pages, mail and notes the full agent reads. There a block that names a secret and may hold it stays as a whole.
 */
export function withoutSecrets(text, { found = false, from, ...options } = {}) {
  return found && !OPEN_WEB.has(from) ? judge(tidied(text), { ...HOW, shape: (block) => eachPiece(block) }).text : eachPiece(text, options);
}

const ours = new Set(), MOST_OURS = 5000;
/** A number or an id that Hydra itself gave to something: a window, a task. It is needed to name that thing again, and it is no secret. */
export function ourId(id) {
  if (id == null) return;
  if (!ours.delete(String(id))) justRead.clear();
  ours.add(String(id));
  if (ours.size > MOST_OURS) ours.delete(ours.values().next().value);
}

const UUIDS = /(?<![\p{L}\p{N}-])[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}(?![\p{L}\p{N}-])/giu;
const WINDOWS = /(?<=\bwindow(?:"?:)? ?)\d+(?![\p{N}\p{L}-])|(?<=^|[;:] )\d+(?= [^\n;"]{1,60} ")/gmu;
/** Hydra's own numbers and ids in a text, put out of the way of the rules for everyone else's. */
const oursIn = (text, put) => text.replace(UUIDS, (id) => (ours.has(id) || ours.has(id.toLowerCase()) ? put(id) : id)).replace(WINDOWS, (id) => (ours.has(id) ? put(id) : id));
const LONG_TOKEN = /[^\s|]{14}/u, SEED_WORDS = /(?:(?<![a-z])[a-z]{3,8}[ ,]+){11}/, DIGIT_SIGNS = /[零〇一二两兩三四五六七八九]{3}|[영공일이삼사오육륙칠팔구]{4}|[ぁ-ゖァ-ヶ]{6}/u;
/** Quick, for a whole screen: a card number or a key has one of these. */
const mayBeLoud = (piece) => (piece.match(/\p{N}/gu)?.length ?? 0) >= 4 || LONG_TOKEN.test(piece) || DIGIT_SIGNS.test(piece) || SEED_WORDS.test(piece)
  || piece.toLowerCase().split(/[^\p{L}\p{M}]+/u).filter((word) => NUMBER.has(word) || TENS.has(word) || TIMES.has(word)).length >= 3;
const HOW = {
  ours: oursIn,
  says: (piece) => readings(piece).some(givesSecret),
  loud: (piece) => { const plain = piece.replace(OUR_ID, ''); return mayBeLoud(plain) && secretSaid(plain) && !readings(plain).some(givesSecret); },
};
const tidied = (text) => String(text ?? '').normalize('NFC').replace(/[\p{Cf}\uFDD0\uFDD1]/gu, '');
/** What the screen shows and what a tool found, for a cloud model: { text, kept }. kept: the kind of secret that made a whole block of it stay here, or null (secret-blocks.mjs). */
export function mayLeave(text) {
  const words = tidied(text);
  let found = justRead.get(words);
  if (!found) { found = judge(words, HOW); if (justRead.size >= 4) justRead.delete(justRead.keys().next().value); justRead.set(words, found); }
  return found;
}
/** The last few, because the same words pass more than one door on their way out. */
const justRead = new Map();
/** What anyone can read on the web is no secret of theirs. */
const OPEN_WEB = new Set(['search_web', 'web_search', 'web_fetch']);
/** from: the tool that found it. */
export const forCloud = (text, from) => (OPEN_WEB.has(from) ? String(text ?? '') : mayLeave(text).text);
/** The first text costs about 100 ms, once, while its patterns are made: read at the start, so that nobody waits for it in a sentence. */
export const readFirst = () => { mayLeave('Notes — Home\n3 button "Buy 2 paint"\n4 textfield "Name" = "Ana"\nText on screen: Password reset is at 10:30 | Order 1234 for $5 | Uber 7741 and a1B2c3d4'); };

const mapText = (message, clean) => typeof message.content === 'string' ? { ...message, content: clean(message.content) }
  : Array.isArray(message.content) ? { ...message, content: message.content.map((part) => typeof part.text === 'string' ? { ...part, text: clean(part.text) } : part) } : message;
/** Messages with these earlier words taken out, and any answer that says their digits back. */
export function withoutSaid(messages, said) {
  if (!said.length) return messages;
  const runs = [...new Set(said.flatMap((text) => [...(asciiDigits(text).match(LONG_RUN) ?? []).map((run) => run.replace(/\D/g, '')), ...readings(text).flatMap(groupsOf)]))].filter((run) => run.length >= 4);
  const patterns = runs.map((run) => new RegExp(`(?<!\\d)${[...run].join('[\\s-]*')}(?!\\d)`, 'g'));
  const clean = (text) => patterns.reduce((out, pattern) => out.replace(pattern, TAKEN_OUT), said.reduce((out, words) => out.split(words).join(TAKEN_OUT), text));
  return messages.map((message) => mapText(message, clean));
}

const KEEP_MARKS = 300;
/** What was taken out of the conversation. The words stay in memory only. The file holds a short keyed mark for each line
 *  (its length and 20 bits), enough to know the line again when the server sends the chat back, and too little to read
 *  or guess the digits from. The server's history carries no message ids to remember instead. */
export function createTakenOut(file = null) {
  let said = [], saved = { key: '', marks: [] };
  try { const read = JSON.parse(readFileSync(file, 'utf8')); if (typeof read.key === 'string' && Array.isArray(read.marks)) saved = read; } catch {}
  const mark = (line) => `${line.trim().length}:${createHmac('sha256', saved.key).update(line.trim()).digest('hex').slice(0, 5)}`;
  const known = (line) => !!line.trim() && saved.marks.includes(mark(line));
  return {
    add(texts) {
      if (!texts.length) return;
      said = [...said, ...texts];
      saved.key ||= randomBytes(16).toString('hex');
      saved.marks = [...new Set([...saved.marks, ...texts.flatMap((text) => text.split('\n')).filter((line) => line.trim()).map(mark)])].slice(-KEEP_MARKS);
      if (file) try { writeFileSync(file, JSON.stringify(saved), { mode: 0o600 }); } catch {}
    },
    clean(messages) {
      let after = false;
      const marked = !saved.marks.length ? messages : messages.map((message) => {
        if (message.role !== 'user') return after ? mapText(message, (text) => text.replace(LONG_RUN, TAKEN_OUT)) : message;
        after = false;
        return mapText(message, (text) => text.split('\n').map((line) => { if (!known(line)) return line; after = true; return TAKEN_OUT; }).join('\n'));
      });
      return withoutSaid(marked, said);
    },
  };
}
