import { createHmac, randomBytes } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { asciiDigits, cardNumber, credentialLabel, credentialTurn, preciseTyped, signinPage, typedCredential } from './hardlimits-core.mjs';
import { onlyAbout, onlyControls } from './plain-words.mjs';

export const KEPT_HERE = 'I kept that on this Mac.', UNSURE_HERE = 'That could be part of a card or a code, so I kept it on this Mac. Say what the number is for, or type it in yourself.',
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

const wordsOf = (text) => asciiDigits(text).toLowerCase().replace(HAN_DIGITS, (run) => ` ${[...run].join(' ')} `).replace(KANA_INSIDE, ' $& ').match(/[\p{L}\p{M}\p{N}'’]+/gu)?.map((word) => word.replace(/’/g, "'")) ?? [];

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
  pin: [String.raw`pins?|pin ?codes?|pin numbers?|pass ?codes?|geheimzahl`, ['ピン番号', '暗証', '핀 ?번호']],
  cvv: [String.raw`cvv2?|cvc2?|csc|security (?:code|number)|(?:digits|numbers?|code)(?: that(?:'s| is))? on the back|back of (?:the|my) card|cryptogramme|prüfnummer|sicherheitscode`, ['安全码', '安全碼']],
  card: [String.raw`cards?|card numbers?|amex|visa|mastercard|tarjetas?|carte|karte|kreditkarte|kartennummer|kreditkartennummer|carta|cart[ãa]o|कार्ड|(?:ال)?بطاق(?:ة|ه|تي)|ה?כרטיס`, ['カード', '카드', '卡号', '卡號', '银行卡', '信用卡']],
  social: [String.raw`(?:social security|social|ssn|tax id|taxpayer id|ein)(?: numbers?)?(?:'s)?(?! (?:media|calendar|life|network|networks|app|apps|post|posts|account|accounts|feed|team|event|studies|club|skills|worker|work|security (?!number|is|digits)))|seguridad social|dni|sécurité sociale|sozialversicherungsnummer|codice fiscale|cpf|आधार|ה?תעודת זהות`, ['マイナンバー', '주민', '身份证']],
  account: [String.raw`routing numbers?|account numbers?|cuenta|compte|kontonummer|conto|conta|खाता|(?:ال)?حساب(?:ي)?`, ['口座番号', '계좌']],
  code: [String.raw`codes?|otp|2fa|authenticator(?: app)?|(?:six|four|6|4) digit number|one time pass ?(?:word|code)|c[óo]digos?|clave|bestätigungscode|codice|senha|कोड|ओटीपी|पिन|(?:ال)?(?:رمز|كود|رقم السري)(?:ي)?|ה?(?:קוד|פין)`, ['コード', '認証番号', '코드', '인증', '验证码', '驗證碼', '校验码', '密码', '口令']],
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

const NATO = 'alpha alfa bravo charlie delta echo foxtrot golf hotel india juliet juliett kilo lima mike november oscar papa quebec romeo sierra tango uniform victor whiskey xray yankee zulu'.split(' ');
const MIXED = String.raw`(?=[\p{L}\d]*\d)(?=[\p{L}\d]*\p{L})[\p{L}\d]{4,}`;
/** Letters and digits, or spelling words, right after "code": "the code is A7K9Q2", "code alpha 7 kilo 9". */
function letteredCode(words) {
  for (const label of words.matchAll(/(?<!\p{L})(?:codes?|pass ?codes?|otp|c[óo]digo|codice|コード|코드|验证码|驗證碼)(?!\p{L})/gu)) {
    const upTo = words.slice(0, label.index + label[0].length), rest = words.slice(upTo.length);
    if (OTHER_CODE.test(upTo)) continue;
    if (new RegExp(`^(?:'s|は|는|은|是)?(?: (?:${COPULA}|i got|they sent)){0,2} ?${MIXED}(?![\\p{L}\\d])`, 'u').test(rest)) return true;
    const said = rest.trim().split(' ').filter((word) => !new RegExp(`^${COPULA}$`).test(word));
    if (said.length > 1 && said.slice(0, 2).every((word) => NATO.includes(word) || /^\d+$/.test(word) || /^[a-z]$/.test(word)) && said.slice(0, 2).some((word) => !/^\d+$/.test(word)) && said.some((word) => /^\d+$/.test(word) || NATO.includes(word))) return true;
  }
  return false;
}

// Six digits written or said in one unbroken run, with nothing that says what they count, are what a one-time code looks like.
const COUNTED_BEFORE = /(?:^| )(?:order|orders|tracking|invoice|ticket|issue|case|population|serial|model|part|zip|postal|zipcode|flight|request|page|line|port|version|build|id|sku|item|room|total|sum|price|po|folder|colou?r|employee|about|around|over|under|nearly|almost|roughly|plus|minus|times|by|made|sold|earned|spent|cost|costs|paid|budget)(?: (?:number|of|is|was|are|code|id|to))*$/;
const DATE_RUN = /^(?:0\d|1[0-2])(?:[0-2]\d|3[01])[23]\d$/;
function loneCode(text) {
  const words = wordsOf(text), digit = (i) => { const value = NUMBER.get(words[i] === 'oh' ? 'zero' : words[i]) ?? words[i] ?? ''; return /^\d$/.test(value) ? value : null; };
  return words.some((word, i) => {
    let end = i, run = /^\d{6}$/.test(word) ? word : '';
    if (!run && digit(i - 1) === null) { while (digit(end) !== null) run += digit(end++); end -= 1; }
    const before = words.slice(0, i).join(' '), after = words.slice(end + 1).join(' ');
    return run.length === 6 && !/000$/.test(run) && !DATE_RUN.test(run) && !/\d$/.test(before) && !/^(?:\d|times|plus|minus|divided)/.test(after) && !COUNTED_BEFORE.test(before) && !PLAIN_AFTER.test(after);
  });
}
const UNLOCKS = /(?<!\p{L})(?:unlock|log in|sign in|get in)(?: [\p{L}']+){0,3} (?:with|using) \d{4,8}(?!\d)/u;

const NOT_A_PASSWORD = `(?:a|an|the (?:same|one|wrong|right|problem|only|issue)|not|no|wrong|right|correct|incorrect|invalid|required|needed|necessary|missing|gone|lost|forgotten|reset|changed|changing|blocked|locked|compromised|leaked|exposed|public|long|short|too|very|so|really|still|already|never|always|being|been|about|expired|expiring|different|hard|easy|strong|weak|safe|secure|good|bad|fine|ok|okay|stored|saved|kept|protected|hidden|showing|visible|on|in|at|under|with|for|from|due|old|new|out|what|that|it|this|there|working|broken|written|taped|supposed|asked|asking|optional|empty|blank|set|up|or|and|if|when|because|case|sensitive|ready|slow|important|stupid|annoying|automatic|generated|encrypted|hashed)`;
const VALUE = String.raw`[\p{L}\p{M}\p{N}]`, EDGE = String.raw`(?<![\p{L}\p{M}\p{N}])`;
const PASS = String.raw`(?:pass ?words?|pass ?codes?|pass ?phrases?|pwd)(?! (?:managers?|polic(?:y|ies)|settings?|fields?|box|page|screen|prompt|hints?|strength|generators?|requirements|rules|reset|resets|protection|prot|less|app|apps|sharing|vault))`;
const NOT_SAID_FIRST = `(?:what|what's|which|where|who|how|this|that|it|its|here|there|he|she|they|not|so|and|or|but|if|when|because|problem|issue|question|one|thing|reason|trouble|wrong|first|second|next|step|only|same|username|email|name|service|site)`;
const PASSWORDS = [
  new RegExp(`${EDGE}${PASS}(?:'s| colon| equals) (?!${NOT_A_PASSWORD}(?: |$))${VALUE}`, 'u'),
  new RegExp(`${EDGE}(?:make|set|change) (?:the|my|our)(?: [\\p{L}']+){0,2}? ${PASS} (?!${NOT_A_PASSWORD}(?: |$)|to(?: |$)|every(?: |$))${VALUE}+$`, 'u'),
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
  /(?:비밀번호|암호)(?:는|은|가|이|를)? ?(?!는|은|가 ?|를)(?!(?:뭐|무엇|어디|틀|맞|잊|까먹|변경|바꿔|바꾸|재설정|안전|약|강|필요|같|없|알려|보여|찾|길|짧)|$)[\p{L}\p{N}]+/u,
  /(?:密码|密碼|口令)(?:是|为|為|叫|：|:)? ?(?!(?:是|为|為|叫|什么|什麼|多少|哪|错|錯|对|對|忘|不|安全|弱|强|必|需|一样|过期|没|怎么|在|改|重置|管理|太|很|吗|嗎|呢|了)|$)[\p{L}\p{N}]+/u,
  /पासवर्ड (?!(?:क्या|गलत|सही|भूल|कहाँ|कहां|बदल|रीसेट|नहीं|सुरक्षित|बहुत|कैसे|वही|है|दिखा|बता)(?: |$))[\p{L}\p{M}\p{N} ]+ (?:है|हैं)$/u,
  /(?:كلمة (?:المرور|السر|مروري|سري)|الباسورد|باسوردي)(?: الخاصة بي)?(?: (?:هي|هو))? (?!(?:خطأ|صحيحة|خاطئة|غير|ضعيفة|قوية|آمنة|نسيت|ما|ليست|لا|في|على|مطلوبة|منتهية)(?: |$))[\p{L}\p{N}]/u,
  /ה?(?:סיסמה|סיסמא)(?: שלי)?(?: (?:היא|זה))? (?!(?:שגויה|נכונה|לא|חלשה|חזקה|בטוחה|מה|פגה|ארוכה|קצרה|של|שלי|היא|נדרשת)(?: |$))[\p{L}\p{N}]/u,
];
const TAIL = String.raw`(?:'s| (?:is|are|was|it's|es|est|ist|lautet|è|é|please|again|now|here|um|uh))*`;
const FOR = String.raw`(?: (?:for|to|on|of|del|de|du|des|für|vom|von|pour|per|do|da)(?: [\p{L}']+){1,3})?`;
const OPEN_PASSWORD = new RegExp(`(?<!\\p{L})(?:${PASS}|contraseña|clave|mot de passe|passwort|kennwort|senha|hasło|пароль|şifrem?|lösenord|wachtwoord)${FOR}${TAIL}$|(?:パスワード|合言葉)(?:は|が)?$|(?:비밀번호|암호)(?:는|은)?$|(?:密码|密碼|口令)是?$|पासवर्ड(?: है)?$|(?:كلمة (?:المرور|السر)|الباسورد)(?: هي)?$|ה?(?:סיסמה|סיסמא)(?: שלי)?(?: היא)?$`, 'u');
const OPEN_NUMBER = new RegExp(`(?:${NUMBERED.source})(?: ?(?:番号|番號|번호|号码|號碼|नंबर))?${FOR}${TAIL}(?: ?(?:は|는|은|是|है|هو|הוא))?$`, 'u');
const REQUEST = /^(?:(?:hydra|hey|okay|ok|please|now|and|then|so|can you|could you|would you|will you|por favor|bitte|puedes|kannst du|peux tu) )*(?:open|close|quit|launch|start|stop|pause|resume|play|skip|show|hide|find|search|look|google|check|read|write|draft|make|create|add|set|remind|schedule|cancel|move|copy|paste|save|send|text|call|email|message|reply|turn|go|switch|scroll|click|press|tap|type|enter|delete|remove|rename|summari[sz]e|translate|explain|tell|give|help|fix|run|build|deploy|update|change|reset|book|order|buy|list|sort|take|put|bring|mute|unmute|what|what's|whats|when|where|who|why|how|which|is|are|do|does|did|can|could|should|will|abre|abrir|cierra|pon|busca|muestra|ouvre|ferme|mets|cherche|montre|öffne|schließ|schließe|spiel|spiele|such|suche|zeig|zeige|apri|chiudi|metti|cerca|mostra|abra|feche|toque|mostre|otwórz|открой|включи|öppna|spela|aç)(?: |$)|^(?:打开|打開|播放|关闭|關閉|搜索|帮我)|(?:開いて|閉じて|再生して|見せて|探して|열어|틀어|닫아|보여)(?:줘|ください)?(?:요)?$/u;
const PLAIN_REPLY = /^(?:(?:yes|yeah|yep|no|nope|ok|okay|sure|thanks|thank you|never ?mind|nothing|forget it|cool|great|good|nice|perfect|right|got it|i see|hello|hi|hey|bye|wait|hold on|hydra|please|sorry|not now|all good|looks good|it works|that's all|that's it|gracias|danke|merci|grazie|obrigado|um|uh|sí|si|oui|ja|nein|non|sim|não) ?)+$/;

/** A sentence that names a card, a code, a PIN, a password or a social security number and then gives it. */
const givesSecret = (words) => namedNumber(words) || letteredCode(words) || UNLOCKS.test(words) || PASSWORDS.some((pattern) => pattern.test(words));
/** Three digits, two, then four, said or written apart: a social security number with or without its name. */
const SSN_SHAPE = /(?<![\d.])\d{3}[ -]\d{2}[ -]\d{4}(?![\d.])/;
const everyDigit = (words) => /^\d+$/.test(words);

/** Words that hold a card number, a key or a password. They never go to a model that is not on this Mac. */
export function secretSaid(text, { typed = false, lone = true } = {}) {
  if (typed) return !!preciseTyped(text);
  if (typedCredential(text) || SSN_SHAPE.test(asciiDigits(text))) return true;
  const all = readings(text);
  if (/(?:^| )(?:double|triple) /i.test(` ${text}`) && all.some((words) => everyDigit(words) && words.length >= 4)) return true;
  return lone && loneCode(text) || all.some((words) => !!typedCredential(words) || givesSecret(words)) || !!cardIn([read(text)]) || !!socialIn([read(text)]);
}

const PASSWORD_WORD = /(?<!\p{L})(?:pass ?words?|pass ?codes?|pass ?phrases?|pwd|contraseñas?|mots? de passe|\p{L}*passw(?:ort|orte|örter)|\p{L}*kennwort|senhas?|wachtwoord(?:en)?|hasł[oa]|парол(?:ь|я|и|ем)|şifre\p{L}*|parola\p{L}*|lösenord(?:et)?|adgangskoden?|passord(?:et)?|salasana\p{L}*|heslo|jelszó|mật khẩu|kata (?:sandi|laluan)|κωδικ\p{L}+)(?!\p{L})/gu;
const LETS_IN = /(?<!\p{L})(?:log|sign|get|let) (?:(?:me|us) )?(?:in|into|on)(?: to)?(?: [\p{L}']+){0,3}? (?:with|using) (.+)$/u;
/** Said aloud, a password word stays with everything around it unless all of that is plain talk about passwords: "I forgot my password". */
function mayGivePassword(text) {
  const words = wordsOf(text).join(' '), rest = words.replace(PASSWORD_WORD, ' '), lets = LETS_IN.exec(words)?.[1];
  return rest !== words && !onlyAbout(rest.split(' ').filter(Boolean)) || !!lets && !onlyAbout(lets.split(' '));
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
/** Whether the numbers given in neighbouring turns make a card: cut where a card is cut, or with eight digits said in one go. */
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
        if (cuts.length && (long || cuts.every((cut) => CARD_CUTS[joined.length]?.includes(cut))) && cardNumber(joined)) return { from: groups[from].at, to: groups[to].at };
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
const ASKS = /(?:^| )(?:forgot|forget|lost|lose|need|want|declined|stolen|looking|can't|cannot|don't|didn't|wrong|problem|about|olvidé|perdí|oublié|perdu|vergessen|verloren)(?: |$)/;
/** "That was my password": the sentence before was the secret. */
const AFTERWARDS = new RegExp(`^(?:and |oh |sorry |so )*(?:that|this|it|which)?(?:'s| is| was) (?:my|the|our|his|her|their)(?: [\\p{L}\\p{N}']+){0,3}? (?:${PASS}|pin(?: ?codes?| numbers?)?|(?:security |login |access |door )?codes?)$`, 'u');
/** A card, a code or a password said over more than one turn. check() looks at the words with the turns before them;
 *  earlier: the turns already in the conversation that hold part of one. note() adds what was said. */
export function createSplitSecrets({ now = Date.now } = {}) {
  let turns = [];
  const recent = () => (turns = turns.filter((turn) => now() - turn.at < JOIN_MS));
  const opens = ({ words, sides, request }) => request || ASKS.test(words) || OTHER_CODE.test(words) ? null : OPEN_PASSWORD.test(words) ? 'password'
    : OPEN_NUMBER.test(words) || sides[0].length && words.search(NUMBERED) >= 0 ? 'number' : null;
  const lettered = (turn) => {
    const said = turn.words.split(' ').filter((word) => !GIVING.has(word)), joined = said.join('');
    return said.every((word) => /\d/.test(word) || word.length === 1) && new RegExp(`^${MIXED}$`, 'u').test(joined) && joined.length <= 12 || said.filter((word) => NATO.includes(word)).length > 1;
  };
  return {
    check(text, { typed = false } = {}) {
      const before = recent(), here = read(text), last = before.at(-1), number = here.giving && here.sides[0].length > 0;
      const parts = (at) => before.slice(at).filter((turn) => !turn.kept && (turn.giving || turn.trailing) && turn.sides[0].length).map((turn) => turn.text);
      const card = cardIn([...before, here]);
      if (card && card.to === before.length && card.from < before.length) return { secret: true, earlier: parts(card.from) };
      const social = number && !typed ? socialIn([...before, here]) : null;
      if (social && social.from < before.length) return { secret: true, earlier: parts(social.from) };
      if (last && number && here.sides[0].join('').length === 4 && /(?<![\d.])\d{3}[ -]\d{2}$/.test(asciiDigits(last.text))) return { secret: true, earlier: last.kept ? [] : [last.text] };
      if (secretSaid(text, { typed }) || !typed && mayGivePassword(text)) return { secret: true, earlier: [] };
      if (!last || typed) return { secret: false, earlier: [] };
      if (!last.kept && AFTERWARDS.test(here.words)) return { secret: true, earlier: [last.text] };
      const more = here.short && !here.request && !here.reply;
      const secret = last.open === 'password' ? more || number || lettered(here) : last.open ? number || lettered(here)
        : last.kept && (number || ` ${here.words}`.search(EXPIRES) >= 0 || last.more && more);
      return { secret, earlier: secret && last.open === 'number' && number ? parts(before.findLastIndex((turn) => turn.words.search(NUMBERED) >= 0)) : [] };
    },
    /** Four digits or more and nothing that says what they are: it can be one half of a card, a code or a PIN. Nobody can tell yet, so it stays. */
    unsure(text) { const here = read(text); return (here.giving || here.trailing) && !here.request && here.sides.some((groups) => groups.join('').length >= 4); },
    /** They are about to say a password: "my password is". */
    asksToHear: (text) => { const here = read(text); return opens(here) === 'password'; },
    /** The next words may be the secret itself: wait for the whole sentence before any of it leaves. */
    waiting: () => { const last = recent().at(-1); return !!last && (last.kept || !!last.open); },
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

/** An unfinished sentence that may still become one: any number, or a word for a password, a code or a sign-in. */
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

const TAKEN_OUT = '[kept on this Mac]';
const LONG_RUN = /\d(?:[\s-]*\d){3,}/g;
const PIECE = /(\n|\\n| \| )/;
/** Where one of our own lines names a window. A page can write "window 482913" too, but then not with a title after it. */
const OUR_WINDOW = /\bwindow \d+(?=[ ,:]*["“]|[.,:;]|$)/gi, OUR_ID = /^\s*\[?\d{1,3}\]?\s/;
/** Text without the lines that hold a code, a password, a key or a card number, by what the words say. For files, web pages and mail the full agent reads. */
export function withoutSecrets(text, options) {
  let before = '';
  return String(text).split(PIECE).map((line) => {
    if (PIECE.test(line) || !line.trim()) return line;
    const plain = line.replace(OUR_WINDOW, 'window').replace(OUR_ID, ''), hidden = secretSaid(plain, options) || !!before && plain.length <= 80 && secretSaid(`${before} ${plain}`, options);
    before = hidden ? '' : plain.slice(-80);
    return hidden ? TAKEN_OUT : line;
  }).join('');
}

const ours = new Set(), MOST_OURS = 5000;
/** A number or an id that Hydra itself gave to something: a window, a task. It is needed to name that thing again, and it is no secret. */
export function ourId(id) {
  if (id == null) return;
  ours.delete(String(id)); ours.add(String(id));
  if (ours.size > MOST_OURS) ours.delete(ours.values().next().value);
}

const KEY_BLOCK = /-*[ \t]*BEGIN [A-Z0-9 ]*PRIVATE KEY(?:[^]*?END [A-Z0-9 ]*PRIVATE KEY(?: BLOCK)?-*|[^]*$)/g;
const UUIDS = /(?<![\p{L}\p{N}-])[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}(?![\p{L}\p{N}-])/giu;
const WINDOWS = /(?<=\bwindow(?:"?:)? ?)\d+(?![\p{N}\p{L}-])|(?<=^|[;:] )\d+(?= [^\n;"]{1,60} ")/gmu;
const MONTH = '(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\\.?', YEAR = '(?:19|20)\\d\\d', NOT_IN = '(?<![\\p{L}\\p{N}_-])(?<!\\p{N}\\s)', ENDS = '(?![\\p{L}\\p{N}_-])(?!\\s\\p{N})';
const MONEY = '\\d{1,3}(?:[,.]\\d{3})+(?:[.,]\\d\\d)?|\\d{1,7}(?:[.,]\\d\\d)?', CURRENCY = 'USD|EUR|GBP|CAD|AUD|CHF|JPY';
const CLEAR = [
  new RegExp(`(?<![\\p{L}\\p{N}_-])${YEAR}-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\\d|3[01])(?:T(?:[01]\\d|2[0-3]):[0-5]\\d(?::[0-5]\\d(?:\\.\\d{1,6})?)?(?:Z|[+-]\\d\\d:\\d\\d)?)?(?![\\p{L}\\p{N}_-])`, 'gu'),
  new RegExp(`(?<![\\p{L}\\p{N}])${MONTH} (?:[12]?\\d|3[01])(?:st|nd|rd|th)?,? ${YEAR}(?![\\p{L}\\p{N}_-])`, 'giu'),
  /(?<![\p{L}\p{N}:.-])(?:[01]?\d|2[0-3]):[0-5]\d(?::[0-5]\d)?(?![\p{N}:-])/gu,
  new RegExp(`(?<![\\p{L}\\p{N}])(?:[$€£¥₹]|(?:${CURRENCY})) ?(?:${MONEY})(?![\\p{N}\\p{L}])(?![\\s\\p{Pd}]\\p{N})`, 'gu'),
  new RegExp(`${NOT_IN}(?:${MONEY}) ?(?:[€£¥₹]|(?:${CURRENCY}|dollars?|euros?)(?!\\p{L}))(?![\\s\\p{Pd}]?\\p{N})`, 'gu'),
];
const CLEAR_YEAR = new RegExp(`${NOT_IN}${YEAR}${ENDS}`, 'gu');

const SAYS = '(?:[:=：]|is(?!\\p{L})|are(?!\\p{L})|ist(?!\\p{L})|lautet(?!\\p{L}))';
/** The names a secret goes by. What comes after one stays on the Mac, whatever it looks like. */
const SECRET_NAME = new RegExp([
  String.raw`pass[ -]?(?:words?|codes?|phrases?)|passwd|pwd|contrase(?:ñ|n)as?|mots? de passe|passw(?:orte?|örter)|kennw(?:ort|örter)|wachtwoord(?:en)?|lösenord|mật khẩu|парол\p{L}+|şifre\p{L}*|パスワード|暗証番号|合言葉|비밀번호|암호|密码|密碼|口令|पासवर्ड|كلمة (?:المرور|السر)|الباسورد|סיסמ[הא]|รหัสผ่าน|κωδικ\p{L}+`,
  String.raw`(?<!\p{L})(?:clave|senhas?|hasł[oa]|parola\p{L}*|adgangskoden?|passord|salasana|heslo|jelszó|kata (?:sandi|laluan)|sandi|cv[vc]2?|csc|otp|ssn|mnemonic|пин(?:-?код)?|geheimzahl)(?!\p{L})`,
  String.raw`(?<!\p{L})pins?(?!\p{L})(?=[ -]?(?:codes?|numbers?|nummer|n[úu]mero)?["”']?\s*(?:${SAYS}|\d|$))`,
  String.raw`(?:api|secret|private|access|setup|licen[sc]e|product|encryption|recovery|security|master|signing|ssh|activation|session|auth|shared|wep|wpa)[ _-]?(?:keys?|tokens?)(?!\p{L})`,
  String.raw`(?:seed|recovery|secret|backup|mnemonic)[ -](?:phrases?|words)(?!\p{L})`,
  String.raw`(?:backup|recovery|security|verification|access|log-?in|sign-?in|one-?time|door|gate|entry|unlock|confirmation|auth\p{L}*|2fa|sms|reset|bestätigungs|sicherheits)[ -]?codes?(?!\p{L})`,
  String.raw`(?<!\p{L})(?:keys?|secrets?|tokens?|ключ|klucz|clé|schlüssel|llave|chiave|chave|anahtar|sleutel|nyckel|khóa)(?!\p{L})(?=["”']?\s*${SAYS})|(?:密钥|密鑰|秘钥|秘密鍵|キー|키)(?=\s*${SAYS})|(?<=secret)(?==)`,
  String.raw`(?<!\p{L})(?<!(?:zip|postal|error|status|exit|promo|source|area|country|qr) )(?:codes?|код\p{L}*|kod\p{L}*|c[óo]digo|codice|kode|mã|コード|코드|验证码|驗證碼|رمز|קוד)(?!\p{L})(?=["”']?\s*${SAYS})`,
].join('|'), 'giu');
/** A word for a code anywhere in the line: then a year or a time in it is not clear any more. */
const CODE_NEAR = /code|\bpins?\b|\botp\b|код|kod|código|codice|kode|mã|コード|코드|码|碼|कोड|رمز|كود|קוד|passw|пин/iu;
/** Words that stand around a sign-in field and are no value. */
const PLAIN = new Set(`show hide copy copied reveal cancel ok log in sign up out forgot forgotten reset change your the a an my new old confirm confirmation current required optional remember me continue next back submit save saved edit done or and with is not incorrect wrong field button textfield securetextfield text link checkbox image
  group static focused selected manager managers settings must be at least characters create enter again username email user name account help need use google apple passkey options more on off to for this site verify send resend`.split(/\s+/));
const plainOnly = (text) => !/\p{N}/u.test(text.replace(OUR_ID, '')) && (text.replace(OUR_ID, '').toLowerCase().match(/\p{L}+/gu) ?? []).every((word) => PLAIN.has(word));
const LETTER = String.raw`[[\p{L}\p{M}\p{N}]--[\p{sc=Han}\p{sc=Hiragana}\p{sc=Katakana}\p{sc=Hangul}\p{sc=Thai}]]`;
const TOKEN = new RegExp(`${LETTER}(?:${LETTER}|[_\\-](?=${LETTER}))*`, 'gv');
const DIGIT_RUN = /\p{N}(?:[\s\p{Pd}·•‧]{0,3}\p{N}){3,}|(?<!\p{N})\p{N}(?:[^\p{L}\p{N}\n]{1,3}\p{N}(?!\p{N})){3,}/gu;
const DIGIT_LINES = /(?<![^\n|])[ \t]*(\p{N}{1,3})[ \t]*(?:(?:\n| ?\| )[ \t]*\p{N}{1,3}[ \t]*(?=\n| ?\| |$))+/gu;
/** A string nobody writes by hand: letters and digits mixed, or a long run of letters in no order a word has. */
function looksMade(token) {
  const bare = token.replace(/[_-]/g, ''), digits = bare.match(/\p{N}/gu)?.length ?? 0, letters = bare.length - digits;
  if (!digits) return bare.length >= 16 && bare === bare.toUpperCase() && bare !== bare.toLowerCase() && bare === token || bare.length >= 24 && (bare.match(/\p{Ll}\p{Lu}/gu)?.length ?? 0) >= 4;
  if (!letters) return false;
  if (/\p{N}{4}/u.test(token) || /\p{N}(?:[_-]?\p{N}){3}/u.test(token)) return true;
  const turns = bare.match(/\p{N}(?=\P{N})|\P{N}(?=\p{N})/gu)?.length ?? 0;
  return bare.length >= 6 && (turns >= 3 || digits >= 3) || bare.length >= 9 && digits >= 2 && bare === token || bare.length >= 24 && turns >= 2;
}

const HOLD = '\uFDD0', CLEANED = /[\p{Cf}\uFDD0\uFDD1]/gu;
/**
 * What the screen shows and what a tool found, for a cloud model. It is closed: a number of four digits or more, a string of letters and digits,
 * and whatever follows the name of a secret stay here in every language, without anyone having to understand the sentence. Only what is plainly a
 * date, a time, a year or a price goes, and the numbers Hydra itself gave to its windows and tasks (ourId).
 */
export function forCloud(text) {
  const held = [], hold = (value) => `${HOLD}${String.fromCodePoint(0xF0000 + held.push(value) - 1)}\uFDD1`;
  const put = /\uFDD0(.)\uFDD1/gu, back = (value) => value.replace(put, (_, at) => held[at.codePointAt(0) - 0xF0000]);
  let next = 0, table = false, before = '', near = false;
  const words = String(text ?? '').replace(CLEANED, '').replace(KEY_BLOCK, TAKEN_OUT)
    .replace(UUIDS, (id) => (ours.has(id) || ours.has(id.toLowerCase()) ? hold(id) : id)).replace(WINDOWS, (id) => (ours.has(id) ? hold(id) : id))
    .replace(DIGIT_LINES, (run) => { const groups = run.match(/\p{N}+/gu); return groups.join('').length >= 4 && groups.every((group) => group.length === groups[0].length) ? run.replace(/\p{N}+/gu, TAKEN_OUT) : run; });
  return back(words.split(PIECE).map((piece) => {
    if (piece === '\n' || piece === '\\n' || piece === ' | ') return piece;
    if (!piece.trim()) { next = 0; table = false; return piece; }
    const end = piece.search(/["”]\s*[,}\]]/), own = end < 0 ? piece : piece.slice(0, end), rest = end < 0 ? '' : piece.slice(end);
    if (next && !plainOnly(own)) { if (!table) next--; before = ''; near = true; if (!rest) return TAKEN_OUT; piece = TAKEN_OUT + rest; }
    const plain = piece.replace(put, '').replace(OUR_WINDOW, 'window').replace(OUR_ID, '');
    if (secretSaid(plain) || before && plain.length <= 80 && secretSaid(`${before} ${plain}`)) { before = ''; near = true; return TAKEN_OUT; }
    before = plain.slice(-80);
    let out = '', from = 0, named = false;
    for (const name of piece.matchAll(SECRET_NAME)) {
      if (name.index < from) continue;
      named = true;
      const at = name.index + name[0].length, after = piece.slice(at), skip = /^["”'\s]*(?:(?:[:=：|>→\p{Pd}]|(?:is|are|was|ist|lautet|es|est|to|jest|for|của|là)(?!\p{L})|[はがはを는은是为為])["“”'\s]*)*/u.exec(after)[0].length, value = after.slice(skip);
      if (!value.trim()) { next = /s$/i.test(name[0]) && !/pass$/i.test(name[0]) ? 30 : 2; table = false; continue; }
      if (/^[,}\];?!.)]/.test(value)) continue;
      const stop = value.search(/["”]\s*(?:[,}\]]|$)/), given = stop < 0 ? value : value.slice(0, stop);
      if (plainOnly(given)) { if (stop < 0 && !/\?\s*$/.test(given)) next = 2; continue; }
      out += piece.slice(from, at + skip) + TAKEN_OUT;
      from = at + skip + given.length;
    }
    out += piece.slice(from);
    const code = named || CODE_NEAR.test(piece), doubt = code || near;
    near = code && piece.length <= 80;
    if (!doubt) { for (const clear of CLEAR) out = out.replace(clear, hold); if ((out.match(/\p{L}/gu)?.length ?? 0) >= 3) out = out.replace(CLEAR_YEAR, hold); }
    else out = out.replace(CLEAR[0], hold).replace(CLEAR[2], hold);
    return out.replace(TOKEN, (token) => (looksMade(token) ? TAKEN_OUT : token)).replace(DIGIT_RUN, TAKEN_OUT);
  }).join(''));
}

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
