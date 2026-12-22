import { asciiDigits, cardNumber, credentialLabel, credentialTurn, preciseTyped, signinPage, typedCredential } from './hardlimits-core.mjs';

export const KEPT_HERE = 'I kept that on this Mac.';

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
const PAUSES = new Set(`um uh umm uhm er erm ah eh hm hmm mm like then and dash hyphen space minus comma next
  y e luego después pues eh este guion et puis ensuite euh ben tiret und dann äh ähm öh strich poi quindi ehm trattino depois então né hã traço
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
const readings = (text) => [numbersJoined(text), ...(/\bum\b/i.test(text) ? [numbersJoined(text, { umIsOne: true })] : [])];

const either = (...parts) => parts.join('|');
const NUMBERED = new RegExp(`(?<![\\p{L}\\p{M}\\p{N}])(?:${either(
  String.raw`(?:pins?|pin ?codes?|pass ?codes?|cvv2?|cvc2?|csc|cards?|codes?|ssn|otp|2fa|routing numbers?|account numbers?|social security(?: number)?|social(?: number)?(?= (?:is|number)\b)|security number)`,
  String.raw`(?:tarjeta|tarjetas|código|codigo|clave|cuenta|seguridad social|dni)`, String.raw`(?:carte|compte|cryptogramme|sécurité sociale)`,
  String.raw`(?:karte|kreditkarte|kartennummer|kreditkartennummer|geheimzahl|prüfnummer|sicherheitscode|bestätigungscode|kontonummer|sozialversicherungsnummer)`,
  String.raw`(?:carta|codice|codice fiscale|conto)`, String.raw`(?:cartão|cartao|código|senha|cpf|conta)`,
  String.raw`(?:पिन|कोड|ओटीपी|कार्ड|आधार|खाता)`, String.raw`(?:ال)?(?:رمز|كود|بطاقة|بطاقتي|بطاقه|رقم السري|حساب)(?:ي)?`, String.raw`ה?(?:קוד|פין|כרטיס|תעודת זהות)`)})(?![\\p{L}\\p{M}\\p{N}])|${either(
  'カード', 'コード', '暗証', '認証番号', 'マイナンバー', '口座番号', '카드', '코드', '인증', '주민', '핀 ?번호', '계좌', '验证码', '驗證碼', '校验码', '安全码', '卡号', '卡號', '银行卡', '信用卡', '身份证', '密码', '口令')}`, 'gu');
const OTHER_CODE = /(?:zip|postal|post|area|country|error|status|exit|promo|discount|coupon|voucher|dress|colou?r|source|http|product|qr|bar|airport|course|morse|response|sample|clean) codes?$|codes?(?= (?:review|editor|base|block|sample|line|lines)\b)|(?:post|report|score|birthday|flash|sim|graphics|index|business|gift|greeting|trading|playing|boarding|key) cards?$|código postal|codigo postal|code postal|codice postale/u;
const PLAIN_BEFORE = /(?:^| )(?:in|since|until|by|at|on|around|about|before|after|over|under|line|lines|page|room|version|chapter|episode|step|en|desde|im|seit|à|nel|em)$/;
const PLAIN_AFTER = /^ ?(?:dollars?|euros?|bucks|pounds|cents|percent|points|people|times|minutes?|hours?|days?|weeks?|months?|years?|miles|am|pm|files|lines|usd|eur|gbp|characters|digits?|euro|dólares|prozent|円|원|元|块)/;

function namedNumber(words) {
  for (const label of words.matchAll(NUMBERED)) {
    const upTo = words.slice(0, label.index + label[0].length);
    if (OTHER_CODE.test(upTo) || /^ (?:review|editor|base|block|sample|line|lines)\b/.test(words.slice(upTo.length))) continue;
    const card = /card|tarjeta|carte|karte|carta|cart[ãa]o|कार्ड|بطاق|כרטיס|カード|카드|卡/u.test(label[0]);
    for (const value of words.matchAll(/(?<!\d)\d{3,}(?!\d)/g)) {
      const before = words.slice(0, value.index).trimEnd(), after = words.slice(value.index + value[0].length);
      if (PLAIN_AFTER.test(after) || value[0].length <= 4 && PLAIN_BEFORE.test(before)) continue;
      if (value.index < label.index && !/^ ?(?:is|are|was|es|est|ist|è|é|は|が|是|है|هو|הוא) /.test(after)) continue;
      if (card && value[0].length <= 4 && (value[0].length < 4 || /(?:ending|ends|last four|last 4)(?: (?:in|with|are|is|digits))*$/.test(before))) continue;
      return true;
    }
  }
  return false;
}

const NOT_A_PASSWORD = `(?:a|an|the (?:same|one|wrong|right|problem|only|issue)|not|no|wrong|right|correct|incorrect|invalid|required|needed|necessary|missing|gone|lost|forgotten|reset|changed|changing|blocked|locked|compromised|leaked|exposed|public|long|short|too|very|so|really|still|already|never|always|being|been|about|expired|expiring|different|hard|easy|strong|weak|safe|secure|good|bad|fine|ok|okay|stored|saved|kept|protected|hidden|showing|visible|on|in|at|under|with|for|from|due|old|new|out|what|that|it|this|there|working|broken|written|taped|supposed|asked|asking|optional|empty|blank|set|up|or|and|if|when|because)`;
const VALUE = String.raw`[\p{L}\p{M}\p{N}]`, EDGE = String.raw`(?<![\p{L}\p{M}\p{N}])`;
const PASSWORDS = [
  new RegExp(`${EDGE}(?:pass ?words?|pass ?codes?|pass ?phrases?|pwd)(?: (?!and |or |but |because )[\\p{L}\\p{N}']+){0,6}? (?:is|was|are|equals)(?: now)? (?!${NOT_A_PASSWORD}(?: |$))${VALUE}`, 'u'),
  new RegExp(`${EDGE}(?:change|set|make|update|reset) (?:[\\p{L}']+ ){0,5}?(?:pass ?word|pass ?code|pass ?phrase|pin) to (?!(?:something|be|a|an|one|get|my old)(?: |$))${VALUE}`, 'u'),
  new RegExp(`${EDGE}(?:pass ?words?|pass ?codes?|contraseña|passwor[td]|kennwort|senha|mot de passe) (?=[\\p{L}\\d]*\\d)[\\p{L}\\d]{4,}`, 'u'),
  /(?<![\p{L}])(?:log|sign) (?:me |us )?(?:in|into|on)(?: to)?(?: [\p{L}\p{N}']+){0,3}? with (?=\p{L}*\d)(?=\d*\p{L})[\p{L}\d]{6,}/u,
  /(?<!\p{L})(?:contraseña|clave)(?: \p{L}+){0,4}? (?:es|era|son) (?!(?:correcta|incorrecta|segura|débil|fuerte|la misma|muy|demasiado|no|obligatoria|necesaria|larga|corta|que|de|una?|para)(?: |$))[\p{L}\p{N}]/u,
  /(?<!\p{L})mot de passe(?: \p{L}+){0,4}? (?:est|c'est|était) (?!(?:correct|incorrect|faux|bon|expiré|requis|trop|très|le même|pas|oublié|obligatoire|sûr|faible|fort|sur|dans|un)(?: |$))[\p{L}\p{N}]/u,
  /(?<!\p{L})(?:passwort|kennwort)(?: \p{L}+){0,4}? (?:ist|lautet|war) (?!(?:falsch|richtig|korrekt|abgelaufen|zu|sehr|nicht|das gleiche|dasselbe|sicher|schwach|stark|nötig|erforderlich|weg|auf|im|in|ein)(?: |$))[\p{L}\p{N}]/u,
  /(?<!\p{L})(?:password|parola d'ordine|parola chiave)(?: \p{L}+){0,4}? (?:è|e'|era) (?!(?:corretta|sbagliata|errata|scaduta|troppo|molto|la stessa|sicura|debole|forte|richiesta|necessaria|non|nel|sul|una)(?: |$))[\p{L}\p{N}]/u,
  /(?<!\p{L})senha(?: \p{L}+){0,4}? (?:é|era) (?!(?:correta|incorreta|errada|segura|fraca|forte|muito|a mesma|obrigatória|necessária|não|uma?)(?: |$))[\p{L}\p{N}]/u,
  /(?:パスワード|合言葉)[はがを]? ?(?![はがを])(?!(?:何|なに|なん|どこ|どう|違|間違|正し|忘|変|安全|弱|強|必要|同じ|ない|無|教え|見|リセット|設定|長|短|わか|思い出)|$)[\p{L}\p{N}]+(?:です|だよ|に変えて|にして)?$/u,
  /(?:비밀번호|암호)(?:는|은|가|이|를)? ?(?!는|은|가 ?|를)(?!(?:뭐|무엇|어디|틀|맞|잊|까먹|변경|바꿔|바꾸|재설정|안전|약|강|필요|같|없|알려|보여|찾|길|짧)|$)[\p{L}\p{N}]+/u,
  /(?:密码|密碼|口令)(?:是|为|為|叫|：|:)? ?(?!(?:什么|什麼|多少|哪|错|錯|对|對|忘|不|安全|弱|强|必|需|一样|过期|没|怎么|在|改|重置|管理|太|很|吗|嗎|呢|了)|$)[\p{L}\p{N}]+/u,
  /पासवर्ड (?!(?:क्या|गलत|सही|भूल|कहाँ|कहां|बदल|रीसेट|नहीं|सुरक्षित|बहुत|कैसे|वही|है|दिखा|बता)(?: |$))[\p{L}\p{M}\p{N} ]+ (?:है|हैं)$/u,
  /(?:كلمة (?:المرور|السر|مروري|سري)|الباسورد|باسوردي)(?: الخاصة بي)?(?: (?:هي|هو))? (?!(?:خطأ|صحيحة|خاطئة|غير|ضعيفة|قوية|آمنة|نسيت|ما|ليست|لا|في|على|مطلوبة|منتهية)(?: |$))[\p{L}\p{N}]/u,
  /ה?(?:סיסמה|סיסמא)(?: שלי)?(?: (?:היא|זה))? (?!(?:שגויה|נכונה|לא|חלשה|חזקה|בטוחה|מה|פגה|ארוכה|קצרה|של|שלי|היא|נדרשת)(?: |$))[\p{L}\p{N}]/u,
];
const LABEL_LEFT_OPEN = /(?:pass ?word|pass ?code|pass ?phrase|pin|pin number|code|cvv|cvc|card number|card|social|social security number|ssn|contraseña|clave|código|tarjeta|mot de passe|code|carte|passwort|kennwort|karte|kartennummer|codice|senha|cartão)(?: (?:is|it's|es|est|ist|lautet|è|é))$|(?:パスワード|カード番号|コード|暗証番号)は$|(?:비밀번호|카드 번호|코드|인증번호)(?:는|은)$|(?:密码|验证码|卡号)是$/u;

/** A sentence that names a card, a code, a PIN, a password or a social security number and then gives it. */
const givesSecret = (words) => namedNumber(words) || PASSWORDS.some((pattern) => pattern.test(words));

/** Words that hold a card number, a key or a password. They never go to a model that is not on this Mac. */
export function secretSaid(text, { typed = false } = {}) {
  if (typed) return !!preciseTyped(text);
  return !!typedCredential(text) || readings(text).some((words) => !!typedCredential(words) || givesSecret(words));
}

const JOIN_MS = 2 * 60_000;
/** A card, a code or a password said over more than one turn. check() looks at the words with the turns before them;
 *  earlier: the turns already in the conversation that hold part of a card. note() adds what was said. */
export function createSplitSecrets({ now = Date.now } = {}) {
  let turns = [];
  const parts = (text) => readings(text).at(0).split(' ');
  const digits = (text) => parts(text).filter((word) => /^\d+$/.test(word));
  const bare = (text) => parts(text).every((word) => /^\d+$/.test(word) || PAUSES.has(word));
  return {
    check(text, { typed = false } = {}) {
      turns = turns.filter((turn) => now() - turn.at < JOIN_MS);
      const last = turns.at(-1), here = digits(text);
      let secret = secretSaid(text, { typed }), joined = here[0] ?? '', earlier = [];
      for (let i = turns.length - 1; joined && i >= 0; i--) {
        const before = digits(turns[i].text);
        if (!before.length) continue;
        joined = before.at(-1) + joined;
        if (joined.length > 19) break;
        if (cardNumber(joined)) { secret = true; earlier = turns.slice(i).filter((turn) => !turn.kept && digits(turn.text).length).map((turn) => turn.text); break; }
      }
      if (last && (last.kept && here.length && bare(text) || !typed && LABEL_LEFT_OPEN.test(parts(last.text).join(' ')))) secret = true;
      return { secret, earlier };
    },
    /** The next words may be the secret itself: wait for the whole sentence before any of it leaves. */
    waiting: () => { const last = turns.at(-1); return !!last && now() - last.at < JOIN_MS && (last.kept || LABEL_LEFT_OPEN.test(parts(last.text).join(' '))); },
    note(text, { kept = false } = {}) { turns = [...turns.slice(-5), { text, kept, at: now() }]; },
    clear() { turns = []; },
  };
}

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

const TAKEN_OUT = '[kept on this Mac]';
/** Messages with these earlier words taken out, and any answer that says their digits back. */
export function withoutSaid(messages, said) {
  if (!said.length) return messages;
  const runs = said.flatMap((text) => asciiDigits(text).match(/\d(?:[\s-]*\d)+/g) ?? []).map((run) => run.replace(/\D/g, '')).filter((run) => run.length >= 4);
  const patterns = runs.map((run) => new RegExp(`(?<!\\d)${[...run].join('[\\s-]*')}(?!\\d)`, 'g'));
  const clean = (text) => patterns.reduce((out, pattern) => out.replace(pattern, TAKEN_OUT), said.reduce((out, words) => out.split(words).join(TAKEN_OUT), text));
  return messages.map((message) => typeof message.content === 'string' ? { ...message, content: clean(message.content) }
    : Array.isArray(message.content) ? { ...message, content: message.content.map((part) => typeof part.text === 'string' ? { ...part, text: clean(part.text) } : part) } : message);
}
