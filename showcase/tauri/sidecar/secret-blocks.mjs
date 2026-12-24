import { BIP39, asciiDigits, cardNumber } from './hardlimits-core.mjs';

/**
 * What a screen, a note or a tool found, decided one whole block at a time: a note, a message, a mail, a table, the text of a window. A block that
 * names a secret and holds anything that could be its value stays on this Mac as a whole. Nothing is cut before that decision. Only a block that
 * names nothing is read for the shapes of card numbers and keys, and loses just those. A one-time, sign-in, door or gate code is no secret
 * (owner, 2026-12-23): it goes with the words around it. Several of one form together are the codes somebody saved for later, and those stay.
 */
export const TAKEN_OUT = '[kept on this Mac]';

/** "One-time password" is the name of a code, unless a word is given for it. */
export const oneTimeIsCode = (text) => text.replace(/(?<!\p{L})(?:one[- ]time|single[- ]use) (?:pass ?(?:words?|codes?|phrases?)|pins?)(?!\p{L})|(?<!\p{L})(?:einmal-?(?:passw[oö]rt\p{L}*|kennwort)|contraseñas? de (?:un solo uso|uso único)|mots? de passe à usage unique|senhas? de uso único)(?!\p{L})|动态密码|動態密碼|一次性密[码碼]|ワンタイムパスワード|일회용 ?비밀번호/giu,
  (name, at, whole) => (typeof at === 'number' && /^["”']?\s*[:=：]\s*\p{L}{4,}\s*(?:$|[\n.,|])/u.test(whole.slice(at + name.length)) ? name : 'one-time code'));

const START = String.raw`(?<![\p{L}\p{M}])`, END = String.raw`(?![\p{L}\p{M}])`;
const GIVES = String.raw`["”']?\s*(?:[:=：→]|(?:is|are|was|ist|lautet|es|est|è|é|to|jest|er|är|là)${END})`;
const PASS = String.raw`(?:pass[ -]?(?:words?|codes?|phrases?)|passwd|pwd|${START}pw${END}|${START}pass(?=["”']?\s*[:=])|contrase(?:ñ|n)as?|mots? de passe|passw(?:orte?|örter)|kennw(?:ort|örter)|wachtwoord(?:en)?|lösenord(?:et)?|kodeord\p{L}*|mật khẩu|парол\p{L}+|şifre\p{L}*|パスワード|暗証番号|合言葉|비밀번호|암호|密码|密碼|口令|पासवर्ड|كلمة (?:المرور|السر)|الباسورد|סיסמ[הא]|รหัสผ่าน|κωδικ\p{L}+|${START}(?:clave|senhas?|hasł[oa]|parola\p{L}*|adgangskoden?|passord(?:et)?|salasana|heslo|jelszó|kata (?:sandi|laluan)|sandi)${END})`;
/** The names a secret goes by, with the word Hydra uses for it. */
const NAMES = [
  ['password', String.raw`${START}(?:passw0rds?|p ?/ ?w(?=\s*:))${END}|curl${END}[^\n|]*\s-u\s*[^\s:]+:\S|mysql\p{L}*${END}[^\n|]*\s-p[^\s-]\S{2,}`],
  ['password', PASS],
  ['password', String.raw`${START}credentials?(?=["”']?\s*[:=])|${START}(?:log-?in|user(?:name)?|account)\s*[:=]\s*[^\s|]+\s*(?:[/,;]\s*|\s+pass${END})[^\s|]|[^\s@|]+@[^\s@|]+\s*/\s*[^\s|]|(?<![^\n|"])\p{L}+ / (?=\S*\p{N})(?=\S*\p{L})\S{6,}`],
  ['password', String.raw`${START}(?:log-?in|sign-?in|credentials?|creds) (?:is|are|was)${END}(?! (?:required|needed|not|broken|down|slow|disabled|enabled|open|closed|optional|free|failing|failed|successful|back|working|now)${END})|${START}(?<!(?:boarding|bus|ski|day|season|hall|train|travel|free|game|battle|park|city|rail|mountain|backstage|press) )pass (?:is|was)${END}(?! (?:valid|ready|required|free|good|expired|available|on)${END})|(?<![^\n|"])(?:(?!(?:boarding|bus|ski|day|season|hall|train|travel|free|game|battle|park|city|rail|mountain|backstage|press)${END})[\p{L}'’-]+ ){1,3}pass(?![^\n|"])|${START}(?:unlock|wi-?fi|router|log-?in)\s*=|(?<![^\n|"])pass (?!(?:rates?|through|along|over|fail(?:ed)?|time|marks?|count|type|holder|book|only|this|that)${END})\S{4,}(?![^\n|"])`],
  ['password', String.raw`${START}(?:security|secret) (?:question|answer)s?${END}|(?-i:(?<![^\n|"])(?:secret|seed) [^\p{Lu}\s]\S{3,}(?![^\n|"]))|${START}seed\s*[:=]|[\p{L}\p{N}]_(?:pass|pwd|pw|password|secret|token|key)${END}|${START}(?:root|admin|user|guest)\s*/\s*\S{4,}`],
  ['password', String.raw`${START}(?:wi-?fi|wlan)\s*[:=]\s*[^\s|/,]+\s*[/,]\s*[^\s|]{6,}|${START}(?:wi-?fi|wlan) log-?in${END}[^|]*\s/\s`],
  ['PIN', String.raw`(?-i:${START}PINs?${END})|${START}pins?${END}(?=[ -]?(?:codes?|numbers?|nummer|n[úu]mero)?(?:${GIVES}|["”']?\s*\p{N}))|${START}(?:bank|card|sim|door|phone|atm|gate|alarm|safe|my|your) pins?${END}|${START}(?:пин(?:-?код)?|geheimzahl)${END}`],
  ['key', String.raw`${START}(?:api|secret|private|access|setup|licen[sc]e|product|encryption|recovery|security|master|signing|ssh|activation|session|auth|shared|wep|wpa2?|bearer)[ _-]?(?:keys?|tokens?)${END}|${START}(?:seed|recovery|secret|backup|mnemonic)[ -](?:phrases?|words)${END}|${START}client secret${END}`],
  ['key', String.raw`${START}(?:my|your|new) (?:[\p{L}]+ )?(?:keys?|tokens?|secrets?)${END}|${START}(?:keys?|secrets?|tokens?|ключ|klucz|clé|schlüssel|llave|chiave|chave|anahtar|sleutel|nyckel|khóa)${END}(?=["”']?\s*[:=：])(?!\s*:\s*[A-G][#♭b]?\s*(?:major|minor))|(?:密钥|密鑰|秘钥|秘密鍵|キー|키)(?=\s*[:=：])`],
  ['key', String.raw`${START}mnemonic${END}|${START}(?:backup|recovery)[ -]?codes?${END}`],
  ['number', String.raw`${START}(?:cv[vc]2?|csc)${END}|${START}security (?:code|number)(?: is|'s)?["”']?[\s:]*\p{N}{3}(?![\s-]?\p{N})|(?<![\p{N}][\s-]?)\p{N}{3} is (?:the|my|your) security code${END}`],
  ['number', String.raw`${START}(?:valid (?:thru|through)|good thru|exp(?:iry|ires?)?(?: date)?)["”']?[\s:|]*\p{N}{1,2} ?/ ?\p{N}{2,4}(?!\p{N})|${START}(?:ssn|iban|social security(?: number)?|sort code|routing(?: number)?|(?:account|passport)(?: (?:number|no\.?))?)["”']?[\s:#|=]*[A-Z]{0,2}\p{N}[\p{N}\s-]{3,}`],
].map(([what, source]) => [what, new RegExp(source, 'iu')]);
/** Cheap: a piece without any of these can't name a secret. */
const MAY_NAME = /pass|wi-?fi|wlan|curl|mysql|secur|seed|admin|root|guest|_p?w|pwd|\bpw\b|cod[ei]|код|kod|mã|\bpin|пин|geheim|\botp|cv[vc]|\bcsc|mnemonic|verif|sign|log ?-?in|user|account|credential|@|\/|key|token|secret|phrase|words|ключ|klucz|clé|schlüssel|llave|chiave|chave|anahtar|sleutel|nyckel|khóa|valid|thru|exp|ssn|iban|social|routing|gate|alarm|locker|safe|combin|combo|lock|keypad|contrase|kennw|wachtw|lösen|khẩu|парол|şifre|clave|senha|hasł|parola|adgang|salasana|heslo|jelszó|sandi|laluan|κωδ|[\u0590-\u06ff\u0900-\u097f\u0e00-\u0e7f\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af]/;

const LOOSE = String.raw`(?!["”']?\s*[:=：(—–]|["”']?\s+(?:below|is|are|here|was)${END}|\s+(?!(?:twice|again|now|today|online|everywhere|anywhere|instead|often)[?.!]*$)\S+$)`;
/** Plain talk that has the word in it and gives nothing. Anything that isn't here counts as a name. */
const ABOUT = [
  String.raw`(?<![^\n|"])(?:[•·*-] )?(?:how (?:to|do|can|long|often)|why|what (?:is|makes) (?:a|an))${END}[^\n|":]*?${PASS}[^\n|"]*`,
  String.raw`(?<![^\n|"])(?:did you )?(?:forgot(?:ten)?|lost|reset|change|update|set|create|choose|pick|confirm|show|hide|enter|need|remember|save|manage|saved)(?: (?:your|my|the|a|an|new|old|current|strong|different|another|account|up))*(?: [\p{L}'’-]+){0,2} (?:${PASS}|pin)${LOOSE}[?.!…]*(?![^\n|"])`,
  String.raw`(?<![^\n|"])(?:(?:i|we|you|he|she|they|please|just|have|has|had|need|to|i've|we've) )*(?:forgot|lost|reset|changed?|updated?)(?: [\p{L}'’-]+){0,3} ${PASS} (?:yesterday|today|tonight|again|already|last|this|because|since|when|if|so|but|before|after|until|and (?:now )?(?:i|we|it|they))${END}(?![^\n|]*(?:[:=："”“]|\p{N}|${START}(?:is|are|was|to|as|be|it's|its)${END}))[^\n|"]*`,
  String.raw`${PASS} (?:managers?|resets?|protect(?:ion|ed)|polic(?:y|ies)|strength|hints?|generators?|requirements?|rules|settings|options|fields?|recovery|apps?|security|sharing|must|should|can${END}|expired|changed|updated|incorrect)`,
  String.raw`${PASS} (?:is|was|has been|have been|were|are) (?:changed|updated|reset|expired|incorrect|wrong|required|too|weak|strong|not|saved|protected|stolen|leaked)${END}`,
  String.raw`${START}(?:strong|stronger|weak|good|better|secure|safe|stolen|leaked|unique|same|long|random|reused|common|many|of|their|these|any|no|without) ${PASS}${LOOSE}`,
  String.raw`${START}use (?:(?:the|our|promo|coupon|discount) )*code \S+ (?:at checkout|for \d|to (?:get|save))`,
  String.raw`${START}(?:protect|guess|steal|crack|store|share|hack|remember|choose|manage|typ)(?:e|es|s|ing|ed)? (?:(?:your|their|his|her|a|the|my|our) )?${PASS}${LOOSE}`,
  String.raw`(?<![^\n|"])(?:ask|text|call|email|message|remind|tell|write) \p{L}+ (?:for|about)(?: [\p{L}'’-]+){0,3} ${PASS}${LOOSE}[?.!…]*(?![^\n|"])`,
  String.raw`touch id (?:&|and) passwords?|passwords? (?:&|and) (?:security|keychain|autofill|passkeys)(?!\s*:)`,
  String.raw`${START}(?:access|session|api|auth|security) (?:tokens?|keys?) (?:expires?|must|will|should|can)${END}|use (?:a|your) security key`,
  String.raw`contraseña olvidada|olvid\p{L}+ (?:tu|la|mi|su) contraseña|passwort vergessen|mots? de passe oublié|senha esquecida|esquec\p{L}+ (?:a|sua|minha) senha|password dimenticata|パスワードを(?:お)?忘れ|忘记(?:了)?密码|忘記(?:了)?密碼|비밀번호(?:를)? (?:찾기|잊)|забыли пароль|wachtwoord vergeten`,
].map((source) => new RegExp(source, 'giu'));

/** Words around a sign-in field, which are no value. After "Password:" only the first list is none. */
const set = (words) => new Set(words.trim().split(/\s+/));
const FIELD = set(`show hide copy copied reveal required optional forgot forgotten change reset at least characters letters must be or and is not incorrect wrong invalid edit your the a new current confirm enter again never shared saved`);
const PLAIN = new Set([...FIELD, ...set(`cancel ok log login in sign signin up out my an old confirmation remember me continue next back submit save done with button textfield securetextfield statictext text field link checkbox image group static focused selected
  manager managers settings create username user email e mail phone number name first last account accounts help need use using google apple facebook microsoft passkey passkeys options more on off to for this site verify send resend have don't already here register join
  keep signed stay forgot? welcome privacy terms policy cookies contact us two factor authentication authenticator app security code codes password passwords pin key keys digit digits read am pm label address i trust device computer hello hi`)]);
const NOT_WORDS = /\[kept on this Mac\]|[^\s@|]+@[^\s@|]+\.\p{L}+|https?:\/\/\S+|©[^|\n]*|(?<!\p{N})\p{N}{1,2} (?:characters?|letters?|digits?|numbers?|symbols?)|(?<!\p{N})(?:[01]?\p{N}|2[0-3]):[0-5]\p{N}(?!\p{N})/giu, TIME = /(?<!\p{N})\p{N}{1,2}:\p{N}\p{N}(?!\p{N})/u;
const wordsIn = (text) => text.replace(NOT_WORDS, ' ').replace(/’/g, "'").toLowerCase().match(/[\p{L}\p{M}\p{N}][\p{L}\p{M}\p{N}']*/gu) ?? [];
const given = (text, plain = PLAIN) => wordsIn(text).some((word) => !plain.has(word));

/** What the piece names, or null. says: the sentence rules of leaves-mac.mjs, which know more ways to say it. */
function nameIn(piece, says) {
  if (!MAY_NAME.test(piece.toLowerCase())) return null;
  const left = ABOUT.reduce((text, about) => text.replace(about, ' '), piece);
  for (const [what, name] of NAMES) if (name.test(left)) return what;
  return left === piece && says(EVERYDAY.reduce((text, plain) => text.replace(plain, ' '), piece)) ? 'password' : null;
}
const AFTER_NAME = new RegExp(`(?:${PASS}|${START}(?:pin|code|key|token|secret)${END})["”']?\\s*(?:[:=：→]|is${END})\\s*(.+)`, 'iu');
/** A name with a value right behind it, where even a common word is one: "Password: google". */
const givenAtOnce = (piece) => { const value = AFTER_NAME.exec(piece)?.[1]; return !!value && given(value, FIELD); };

/** Talk of a password somebody has: no question, no advice, and no thing that is only called after passwords. */
const TALK = new RegExp(`^(?!(?:how|why|what)${END})(?![^]*\\?\\s*$)[^]*?${PASS}(?![a-z])(?! (?:manager|app|security|protect|polic|generator|strength|setting|hint|rule|option))`, 'iu');
const PIECES = /\n|\\n| \| /, MASK = /^[•*●·\s]{3,}$/;
const piecesOf = (text) => text.split(PIECES).map((piece) => piece.trim()).filter(Boolean);
const LABEL = new RegExp(`^(?:enter )?(?:your )?(?:new |current |confirm |repeat )?${PASS}\\s*[:*]?$`, 'iu');
const ADDRESS = /^\S+@\S+\.\p{L}{2,}$/u, ODD = /^(?![@#])(?!\S*(?:\.\p{L}{2,}|:\/\/|@))(?=\S*\p{L})(?=\S*[\p{N}!?$%&*^+=~])\S{6,}$/u;
const COUNTS = /amount|price|cost|total|fee|budget|paid|owed|revenue|spent|balance|views|likes|shares|comments|followers|count|minutes|duration|width|height/i;
const ANY_PASS = new RegExp(PASS, 'iu'), SENDER = ['from', 'sender', 'author', 'user', 'role', 'by'];
/** The entries of a settings menu, where "Passwords" is one more. */
const MENU = /^(?:general|notifications|privacy(?: (?:&|and) security)?|appearance|display|sounds?|network|bluetooth|accessibility|language|billing|profile|storage|battery|autofill|payment methods|addresses|keyboard|wallpaper|users (?:&|and) groups)$/i;
const GLUE = set('to the for and ask call by on at in with before after today tomorrow tonight due done open soon later monday tuesday wednesday thursday friday saturday sunday first then of a is was sure thanks thank thx yes no yep nope lol haha cool great nice sec minute later idk dunno okay');
/** One to three words that say nothing about anything: beside talk of a password, they can be it. */
const bare = (piece) => { const words = wordsIn(piece); return words.length > 0 && words.length <= 3 && piece.length >= 4 && !/:\s/.test(piece) && words.every((word) => !PLAIN.has(word) && !GLUE.has(word)); };
/** The ways people write a login down without a word for it: "Wifi" over a name and a word, "whats the wifi?" and its answer, a mail address with one
 *  word beside or under it, and the twelve or twenty-four words of a wallet. */
const LOGIN_TITLE = /^(?:(?:the|my|our|home|house|guest|office|hotel|airbnb|new) )*(?:wi-?fi|wlan|router|log-?ins?|sign-?ins?)(?: (?:details?|info|card))?\s*:?$/i;
const LOGIN_ASKED = /(?:what(?:'?s| is| was)|send me|give me|need) (?:the|ur|your|our|my) (?:[\p{L}]+ )?(?:wi-?fi|wlan|log-?in)(?: again)?\s*[?.!]*$/iu;
const STATUS = /^(?:not )?(?:connected|disconnected|connecting|on|off|slow|down|fast|broken|bluetooth|network|networks|known networks|other networks|ethernet|vpn|hotspot|firewall|details)\b/i;
const LONE_WORD = /^(?=.*\p{L})[\p{Ll}\p{N}]{6,}$/u, BESIDE = /^(?:.*?[^\s-]\s*[-–—|,:;/]\s+)?[^\s@|]+@[^\s@|]+\.\p{L}{2,}\s*(?:\s[-–—]|[,:;/])\s*(\S+)$/u;
const value = (piece) => bare(piece.replace(/^(?:it'?s|it is|its|the|is) /i, '')) && !STATUS.test(piece);
function unnamed(pieces) {
  const words = [...pieces.join('\n').replace(/’/g, "'").matchAll(/(?<![\p{L}\p{N}])(\d{1,2})[.):]?[ \t]+(\p{L}{3,8})(?=\s*(?:$|[\n,;]|\d))/gu)].map(([, n, word]) => [Number(n), word]);
  for (let from = 0; from < words.length; from++) { let to = from; while (words[to]?.[0] === to - from + 1) to++; if (to - from >= 12 && (to - from) % 3 === 0) return true; }
  const title = pieces.slice(0, 2).findIndex((piece) => LOGIN_TITLE.test(piece)), rest = pieces.slice(title + 1); // an id can stand before it
  if (title >= 0 && rest.length && rest.length <= 4 && rest.every((piece) => value(piece) || /@/.test(piece) && !/\s/.test(piece))) return true;
  return pieces.some((piece, i) => {
    const next = pieces[i + 1], beside = BESIDE.exec(piece)?.[1];
    return next !== undefined && LOGIN_ASKED.test(piece.replace(/’/g, "'")) && value(next) || beside && LONE_WORD.test(beside) && given(beside) && (/\p{N}/u.test(beside) || /^[^@]*[-–—|:]\s+\S+@/u.test(piece)) ||
      next !== undefined && pieces.length <= 6 && ADDRESS.test(piece) && LONE_WORD.test(next) && value(next);
  });
}
/** A list of logins, with or without a heading, in lines, a table or a file: a site or a mail address, a name, and a word nobody would write there. */
const SITE = /^(?:https?:\/\/)?(?:[\p{L}\p{N}-]+\.)+\p{L}{2,}(?:\/\S*)?$|^\S+@\S+\.\p{L}{2,}$/iu, WHO = /^(?:\p{L}[\p{L}\p{N}._-]{0,40}|\S+@\S+\.\p{L}{2,})$/u;
const A_VERSION = /^(?:v?\d+(?:[.-]\d+)+\S*|\p{L}{0,3}\d+[.,]?\d*\p{L}{0,3}%?|\p{L}+-\d+|\d+%?\S?|\p{Lu}\p{Ll}+\d{1,2})$/u;
const WHOSE = /^(?:user(?: ?name)?|log-?in|e-?mail|account|name|id)$/i, OUTCOME = /^(?:fail(?:ed)?|skip(?:ped)?|total|score|result)$/i, HEADED = /^pass$/i; // the other names count wherever they stand (PASS)
function loginRows(pieces) {
  const cells = pieces.flatMap((piece) => piece.split(/[,;\t|]/)).map((cell) => cell.trim().replace(/^["']|["']$/g, '')).filter((cell) => cell && !/^:?-+:?$/.test(cell));
  if (cells.length < 3) return false;
  const top = cells.slice(0, 8), head = top.findIndex((cell) => HEADED.test(cell));
  if (head >= 0 && !top.some((cell) => OUTCOME.test(cell)) && [top[head - 1], top[head + 1]].some((cell) => WHOSE.test(cell ?? '')) && cells.length > head + 2) return true;
  let odd = 0;
  for (const [i, cell] of cells.entries()) {
    if (cell.length > 200 || !SITE.test(cell)) continue;
    const word = WHO.test(cells[i + 1] ?? '') && cells.slice(i + 2, i + 4).find((next) => ODD.test(next) && !A_VERSION.test(next));
    if (word && (++odd > 1 || /\p{N}/u.test(word) && /[!?$%&*^+=~#@]/.test(word))) return true;
  }
  return false;
}
/** What is kept in these pieces, or null: they belong together, and context (a title, a label) counts for all of them. */
function keeps(blocks, { says, context: titles = [], field = false, asked = false }) {
  const pieces = blocks.map(oneTimeIsCode), context = titles.map(oneTimeIsCode);
  if (asked && pieces.some((piece) => bare(piece) || ODD.test(piece))) return 'password';
  if (loginRows(pieces)) return 'password';
  if (unnamed([...context.slice(-1), ...pieces]) || context.length && unnamed(pieces)) return 'password';
  const menu = pieces.filter((piece) => MENU.test(piece)).length >= 2;
  let what = cardNumber(pieces.filter((piece) => /\p{N}{3}/u.test(piece)).join('\n')) ? 'card number' : null, talk = false;
  if (pieces.some((piece, i) => i && ADDRESS.test(pieces[i - 1]) && ODD.test(piece))) return 'password';
  for (const [at, piece] of pieces.entries()) {
    if (!MAY_NAME.test(piece.toLowerCase()) || menu && /^passwords$/i.test(piece)) continue;
    // The label of a password field that is empty or hidden, with nothing but the form behind it.
    if (LABEL.test(piece) && (pieces[at + 1] === undefined ? field : MASK.test(pieces[at + 1]) || field && !given(pieces[at + 1]))) continue;
    const named = nameIn(piece, says);
    if (named && (givenAtOnce(piece) || TIME.test(piece))) return named;
    what ??= named;
    talk ||= !named && TALK.test(piece);
  }
  for (const title of context) { what ??= nameIn(title, says); talk ||= TALK.test(title); }
  if (!what && talk && pieces.length <= 4 && pieces.some((piece) => !TALK.test(piece) && bare(piece))) return 'password';
  return what && pieces.some((piece) => given(piece)) ? what : null;
}

const MONTH = '(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\\.?', YEAR = '(?:19|20)\\d\\d', ALONE = '(?<![\\p{L}\\p{N}_-])(?<!\\p{N}\\s)';
const MONEY = '\\d{1,3}(?:[,.]\\d{3})+(?:[.,]\\d\\d)?|\\d{1,7}(?:[.,]\\d\\d)?', CURRENCY = 'USD|EUR|GBP|CAD|AUD|CHF|JPY';
const DATES = [
  new RegExp(`(?<![\\p{L}\\p{N}_-])${YEAR}-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\\d|3[01])(?:T(?:[01]\\d|2[0-3]):[0-5]\\d(?::[0-5]\\d(?:\\.\\d{1,6})?)?(?:Z|[+-]\\d\\d:\\d\\d)?)?(?![\\p{L}\\p{N}_-])`, 'gu'),
  /(?<![\p{L}\p{N}:.-])(?:[01]?\d|2[0-3]):[0-5]\d(?::[0-5]\d)?(?![\p{N}:-])/gu,
];
/** Numbers that say themselves what they are: a day, a price, a phone number, an address, a count, a room, an order. */
const EVERYDAY = [
  ...DATES,
  new RegExp(`(?<![\\p{L}\\p{N}])${MONTH} (?:[12]?\\d|3[01])(?:st|nd|rd|th)?,? ${YEAR}(?![\\p{L}\\p{N}_-])`, 'giu'),
  new RegExp(`(?<![\\p{L}\\p{N}])(?:[12]?\\d|3[01])\\.? ${MONTH} ${YEAR}(?![\\p{L}\\p{N}_-])`, 'giu'),
  new RegExp(`(?<![\\p{N}/.-])(?:0?[1-9]|[12]\\d|3[01])([/.])(?:0?[1-9]|[12]\\d|3[01])\\1${YEAR}(?![\\p{N}/.-])`, 'gu'),
  new RegExp(`(?<![\\p{L}\\p{N}])(?:[$€£¥₹]|(?:${CURRENCY})) ?(?:${MONEY})(?![\\p{N}\\p{L}])(?![\\s\\p{Pd}]\\p{N})`, 'gu'),
  new RegExp(`${ALONE}(?:${MONEY}) ?(?:[€£¥₹]|(?:${CURRENCY}|dollars?|euros?)(?!\\p{L}))(?![\\s\\p{Pd}]?\\p{N})`, 'gu'),
  /(?<![\p{L}\p{N}])\+\d{1,3}[ .-]?\(?\d{1,4}\)?(?:[ .-]?\d{2,4}){2,4}(?![\p{L}\p{N}])/gu,
  /(?<![\p{L}\p{N}])(?:\(\d{3}\) ?\d{3}[ .-]\d{4}|\d{3}([ .-])\d{3}\1\d{4})(?![\p{N}-])/gu,
  /(?<![\p{L}\p{N}])\d{1,5}(?:-\d{1,5})? (?:[NSEW]\.? )?(?:\p{Lu}[\p{L}'’.]+ ){1,4}(?:St|Street|Ave|Avenue|Rd|Road|Blvd|Boulevard|Parkway|Pkwy|Dr|Drive|Ln|Lane|Way|Ct|Court|Pl|Place|Sq|Square|Hwy|Highway)(?!\p{L})/gu,
  /(?<![\p{L}])[A-Z]{2} \d{5}(?:-\d{4})?(?![\p{N}-])/gu,
  /(?<![\p{L}\p{N}])[A-Z]{2} \d{2,4}(?= (?:to|from|departs|arrives|lands|boards|leaves)(?!\p{L}))/gu,
  /(?<!\p{L})(?:tracking(?: (?:number|no\.?|id))?|usps|fedex|ups)[ :#]{1,3}(?:\d{4} ){3,6}\d{1,4}(?![\p{L}\p{N}])/giu,
  /(?<!\p{L})(?:zip(?: code)?|postal code|room|rooms|suite|apt|page|pages|pp?\.|lines?|ln|col|highway|hwy|route|flight|train|bus|order(?: (?:number|no\.?|id))?|tracking(?: (?:number|no\.?|id))?|package|parcel|shipment|invoice|ticket|issue|pr|pull request|isbn(?:-1[03])?|version|build|chapter|population|unread|score|error(?: code)?|status(?: code)?|port|model|part|sku|item|no\.)[ :]{0,2}\(?#?\p{L}{0,2}\d[\p{L}\d]*(?:(?: ?[\p{Pd}] ?)\d+)*\)?/giu,
  /(?<!\p{L})(?:unread|inbox|reviews?|comments?|messages?|photos?|results?|all|spam|drafts?|sent|follow(?:ing|ers)|likes?|mail) \(\d{1,6}\)/giu,
  /(?<!\p{L})(?:RTX|GTX|RX|Ryzen|Core|Radeon|GeForce|Galaxy|Boeing|Airbus|Windows|macOS|iOS|Android) \d{1,4}(?:[ .]\d{1,3})?(?![\p{L}\p{N}])/gu,
  /(?<![\p{L}\p{N}&])#(?:\d{1,6}|[\da-f]{6}(?:[\da-f]{2})?)(?![\p{L}\p{N}-])/giu,
  /(?<![\p{L}\p{N}.,-])\d{4,9} (?=(?:people|users|customers|followers|subscribers|members|likes|views|comments|ratings|reviews|replies|results|photos|files|lines|rows|items|copies|words|pages|steps|calories|kcal|cal|tokens|points|miles|km|meters|metres|m|ft|feet|kg|g|ml|mg|lb|lbs|gb|mb|tb|kb|px|hours|minutes|days|seconds|ms|sold|votes|songs|tracks|episodes|percent)(?!\p{L}))/giu,
];
/** A counted number with its commas, or a decimal, is a figure as long as something stands next to it that it counts. */
const FIGURE = /(?<![\p{L}\p{N}.,-])[+−-]?(?:\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d{1,6}\.\d{1,8})(?=[%KMBkm]?(?![\p{N}.-]|,\p{N}))/gu;
const YEARS = new RegExp(`(?<![\\p{L}\\p{N}_])(?<!\\p{N}[\\s-])${YEAR}(?:[–-](?:${YEAR}|\\d\\d)(?!\\p{N}))?(?![\\p{L}\\p{N}_-])(?!\\s\\p{N})`, 'gu');
/** "1999 – Uber", "Uber: 1999": with one name and nothing else beside it, a year is no year. */
const YEAR_ALONE = new RegExp(`^\\W*(?:${YEAR}\\s*[–—:|-]\\s*\\p{L}+|\\p{L}+\\s*[–—:|-]\\s*${YEAR}|${YEAR})\\W*$`, 'u');
const CODE_NEAR = new RegExp(`${START}codes?${END}|\\botp\\b|код|kod|código|codice|kode|mã|コード|코드|码|碼|कोड|رمز|كود|קוד`, 'iu');

const LETTER = String.raw`[[\p{L}\p{M}\p{N}]--[\p{sc=Han}\p{sc=Hiragana}\p{sc=Katakana}\p{sc=Hangul}\p{sc=Thai}]]`;
const TOKEN = new RegExp(`${LETTER}(?:${LETTER}|[_\\-](?=${LETTER}))*`, 'gv');
const DIGIT_RUN = /\p{N}(?:[\s\p{Pd}·•‧]{0,3}\p{N}){3,}|(?<!\p{N})\p{N}(?:[^\p{L}\p{N}\n]{1,3}\p{N}(?!\p{N})){3,}|(?<![\p{N}.:])\p{N}{2,3}(?:[.:]\p{N}{2,3}){2,}(?![\p{N}.:])/gu;
const KEY_BLOCK = /-*[ \t]*BEGIN [A-Z0-9 ]*PRIVATE KEY(?:[^]*?END [A-Z0-9 ]*PRIVATE KEY(?: BLOCK)?-*|[^]*$)/g;
const IBAN = /(?<![\p{L}\p{N}])[A-Z]{2}\d{2}(?: ?[A-Z0-9]{4}){3,}(?: ?[A-Z0-9]{1,4})?(?![\p{L}\p{N}])/gu;

/** The key an authenticator app is set up with, in groups: JBSW Y3DP EHPK 3PXP. */
const SETUP_KEY = /(?<![\p{L}\p{N}])(?=[A-Z2-7 ]*[2-7])[A-Z2-7]{4}(?:[ -][A-Z2-7]{4}){2,}(?![\p{L}\p{N}])|(?<![\p{L}\p{N}])(?=[a-z2-7 ]*[2-7])[a-z2-7]{4}(?:[ -][a-z2-7]{4}){2,}(?![\p{L}\p{N}])/gu;
const ONSET = set('b bl br c ch chr cl cr d dr dw f fl fr g gh gl gn gr h j k kh kl kn kr l m n p ph pl pr ps qu r rh s sc sch scr sh shr sk sl sm sn sp spl spr squ st str sw t th thr tr tw v w wh wr x y z');
const CODA = set('b c ch ck ct d dd dge ds f ff ft g gg gh ght gn gs k ks l lb ld lds lf lk ll lls lm lp ls lt lth lts m mb mn mp mps ms n nc nch nd nds ng ngs ngth nk nks nn ns nt nth nts p pp ps pt pts r rb rc rch rd rds rf rg rk rks rl rld rls rm rms rn rns rp rr rs rst rt rth rts s sh sk sks sm sp ss st sts t tch th ths ts tt tts v w wl wn ws x xt y z zz');
/** Letters that could be a word somewhere: every group of consonants is one that words have. */
function sayable(letters) {
  const word = letters.toLowerCase();
  if (/[^a-z]/.test(word)) return true;
  const runs = word.split(/[aeiouy]+/);
  if (runs.length === 1) return false;
  return runs.every((run, i) => !run || (i === 0 ? ONSET.has(run) : i === runs.length - 1 ? CODA.has(run) : ONSET.has(run) || CODA.has(run) || Array.from({ length: run.length - 1 }, (_, cut) => CODA.has(run.slice(0, cut + 1)) && ONSET.has(run.slice(cut + 1))).some(Boolean)));
}
/** What codes look like: up to eight letters and figures, in capitals, or in any case beside the word code. */
const codeSized = (token, near) => token.replace(/[_-]/g, '').length <= 8 && (near || !/\p{Ll}/u.test(token));
/** A string nobody writes by hand: letters and digits mixed, or letters in no order a word has. alone: nothing else stands beside it. */
function looksMade(token, alone) {
  const bare = token.replace(/[_-]/g, '').replace(/^(?:Mr|Mc|Dr|St|Ms)(?=\p{Lu}\p{Ll}{2})/u, ''), digits = bare.match(/\p{N}/gu)?.length ?? 0, letters = bare.length - digits, humps = bare.match(/\p{Ll}\p{Lu}|\p{Lu}{2}\p{Ll}/gu)?.length ?? 0;
  if (letters && alone && bare.length >= 8 && (humps >= 3 || humps >= 2 && !sayable(bare.replace(/\p{N}/gu, '')) || humps && digits)) return true;
  if (letters && digits && (/^(\p{Lu}|\p{N}){3,6}(?:-(\p{Lu}|\p{N}){3,6})+$/u.test(token) && new Set(token.split('-').map((part) => part.length)).size === 1 || bare.length >= 16 && /-.*-/.test(token) && humps)) return true;
  if (!digits) {
    if (bare.length >= 24 && (bare.match(/\p{Ll}\p{Lu}/gu)?.length ?? 0) >= 4 || bare.length >= 16 && bare === token && bare === bare.toUpperCase() && bare !== bare.toLowerCase()) return true;
    const parts = token.split(/[_-]/), codeLike = parts.length > 1 && parts.every((part) => part.length >= 3 && part.length <= 6 && part.length === parts[0].length);
    return (codeLike && (alone || bare === bare.toUpperCase()) || alone && (parts.length === 1 && bare.length >= 6 && (bare === bare.toUpperCase() || /\p{Ll}\p{Lu}/u.test(bare)) || bare.length >= 12)) && parts.some((part) => !sayable(part));
  }
  if (!letters || /^(?:\d+[hms])+$/i.test(bare)) return false;
  const turns = bare.match(/\p{N}(?=\P{N})|\P{N}(?=\p{N})/gu)?.length ?? 0;
  if (turns === 1 && /^\p{L}/u.test(bare)) return digits >= 5 || bare.length >= 9 && digits >= 2 && bare === token || alone && letters >= 5 && !sayable(bare.replace(/\p{N}/gu, ''));
  if (/\p{N}{4}/u.test(token) || /\p{N}(?:[_-]?\p{N}){3}/u.test(token)) return turns > 1 || digits >= 5;
  return bare.length >= 5 && turns >= 2 || bare.length >= 6 && digits >= 3 || alone && bare.length >= 6 && !sayable(bare.replace(/\p{N}/gu, ''));
}

/** RTX5090, UA1492, 24H2, 16GB: a name or a measure with a number in it. */
const NAMED_NUMBER = /^(?:\p{Lu}{2,5}[-_]?\d{1,4}|\p{L}+[-_]?\d{1,3}|\d{1,3}\p{L}{1,3}\d?|\p{L}\d{1,3}\p{L}?)$/u;
/** Words with spaces between them, none of them long or in groups of capitals. */
const PROSE = /^(?!.*(?:\S{12}|\p{Lu}{3}-\p{Lu}{3}))\s*\S+\s+\S/u;
const HOLD = '\uFDD0', put = /\uFDD0(.)\uFDD1/gu;
/** Numbers given in small pieces, one below or beside the other: the groups of a card. */
function inPieces(pieces) {
  const kept = new Map(), runs = [];
  for (let from = 0; from < pieces.length; from++) {
    const digits = (at) => /^[^\p{L}\p{N}]{0,2}(\p{N}{1,4})\s*[\p{Pd}·]?$/u.exec(pieces[at] ?? '')?.[1];
    let to = from, joined = '';
    const groups = [];
    for (let d = digits(to); d; d = digits(++to)) { joined += asciiDigits(d); groups.push(d); }
    if (groups.length < 2) continue;
    runs.push(groups.length);
    if (cardNumber(joined)) for (let at = from; at < to; at++) kept.set(at, groups.length);
    from = to;
  }
  // Rows of a table have the same number of figures, again and again.
  return new Set([...kept].filter(([, size]) => size < 3 || runs.filter((other) => other === size).length < 2).map(([at]) => at));
}

/** Letters, figures and a sign inside one string: Winter!Moon9. No link, address, handle, share or price. */
const SIGNED = /(?<![^\s"'(])(?![@#$€£])(?!\S*(?:\/|@\S+\.|\d%))(?=\S*\p{L})(?=\S*\p{N})(?=\S*[!@#$%^&*?+=~]\S*[\p{L}\p{N}])[^\s"']{7,}/gu;
/** A block that names nothing loses the numbers and strings that look like a card or a key, and nothing else. */
function shapes(text, { ours, says, loud }) {
  const held = [], hold = (value) => `${HOLD}${String.fromCodePoint(0xF0000 + held.push(value) - 1)}\uFDD1`;
  const back = (value) => value.replace(put, (_, at) => held[at.codePointAt(0) - 0xF0000]);
  const parts = ours(text.replace(KEY_BLOCK, TAKEN_OUT), hold).replace(IBAN, TAKEN_OUT).replace(SETUP_KEY, (run) => (/\p{L}/u.test(run) ? TAKEN_OUT : run)).split(/(\n|\\n| \| )/), pieces = parts.filter((_, i) => i % 2 === 0);
  const apart = inPieces(pieces.map((piece) => piece.trim())), wordy = /\p{L}/u.test(text);
  let near = false;
  return back(parts.map((piece, i) => {
    if (i % 2 || !piece.trim() || piece.trim() === TAKEN_OUT) return piece;
    if (apart.has(i / 2)) return piece.replace(/\S(?:[^]*\S)?/, TAKEN_OUT);
    if (/^\s*\p{L}+\p{N}{1,4}[!@#$%^&*]+\s*$/u.test(piece)) return TAKEN_OUT;
    let out = piece.replace(SIGNED, TAKEN_OUT);
    const figures = /\p{N}/u.test(piece), code = CODE_NEAR.test(piece), beside = near || code;
    near = code;
    if (figures) {
      for (const plain of EVERYDAY) out = out.replace(plain, hold);
      if (wordy) out = out.replace(FIGURE, hold);
      if (!YEAR_ALONE.test(piece) && (out.match(/\p{L}/gu)?.length ?? 0) >= 3) out = out.replace(YEARS, hold);
    }
    if (loud(out.replace(put, ' '))) return piece.replace(/\S(?:[^]*\S)?/, TAKEN_OUT);
    if (!figures && PROSE.test(piece)) return out;
    const whole = out.trim();
    return out.replace(TOKEN, (token) => (!codeSized(token, beside) && looksMade(token, token === whole) ? TAKEN_OUT : NAMED_NUMBER.test(token) ? hold(token) : token)).replace(DIGIT_RUN, (run) => (run.match(/\p{N}/gu).length > 8 ? TAKEN_OUT : run));
  }).join(''));
}

/** Twelve words of a wallet in a row, in small letters or capitals, over as many lines and numbers as they are written: without them. */
export function withoutWallet(text) {
  let run = [], out = '', from = 0;
  const end = () => { if (run.length >= 12) { out += text.slice(from, run[0].index) + TAKEN_OUT; from = run.at(-1).index + run.at(-1)[0].length; } run = []; };
  for (const word of text.matchAll(/\p{L}+/gu)) {
    const last = run.at(-1);
    if (last && !/^[\s\p{N},;|.):•-]*$/u.test(text.slice(last.index + last[0].length, word.index))) end();
    if (BIP39.has(word[0].toLowerCase()) && (word[0] === word[0].toLowerCase() || word[0] === word[0].toUpperCase())) run.push(word); else end();
  }
  end();
  return out + text.slice(from);
}

const LISTED = /^\s*(?:(?:Text on screen|Elsewhere on the page[^\n:]*): )?(?:(?:[-–•*·☐☑✓✔□◦]|\[[ x]\]|\p{N}{1,2}[.):])\s*(?=\S))?/u, ONE_CONTROL = /^\s*\[?\d{1,4}\]? \p{L}[\p{L} ]*?(?: "([^"]*)")?(?: = "([^"]*)")?(?: \(focused\))?\s*$/u;
const CELLS = /\s*[,;\t，、；]\s*|\s{2,}|\s+[/·•]\s+/u, GROUPED = /^[\p{L}\p{N}]+(?:[ \p{Pd}·][\p{L}\p{N}]+){0,5}$/u;
/** How a code is built, 4-4 or 8 say, or null when it can't be one of a list of codes: a day, a price, a phone number, a word. */
function formOf(cell) {
  const bare = cell.replace(/[^\p{L}\p{N}]/gu, '');
  if (!GROUPED.test(cell) || bare.length < 6 || bare.length > 24 || !/^[a-z\d]+$/i.test(asciiDigits(bare))) return null;
  if (EVERYDAY.some((plain) => cell.replace(plain, '').trim() === '')) return null;
  const form = cell.split(/[^\p{L}\p{N}]/u).map((group) => group.length).join('-');
  if (!/\p{L}/u.test(bare)) return form === '3-4' ? null : form;
  return /\p{N}/u.test(bare) || !cell.split(/[^\p{L}]/u).every(sayable) ? form : null;
}
/** "My codes are 8273 1928 and 1123 5813 and": what calls them codes, and then each of them. */
function inSentence(line) {
  const [, lead, rest] = /^([^\p{N}]*?\p{L}[^\p{N}]*?)[\s:：]+(?=\S*\p{N}|\p{L}+-\p{L}+[\s,])(.+)$/u.exec(line) ?? [];
  if (!rest || !CODE_NEAR.test(lead)) return null;
  const codes = rest.split(/[\s,;]+\p{L}{1,4}(?=\s|…|\.|$)[\s….]*|\s*[,;，、；]\s*/u).map((code) => code.replace(/[.…]+$/, '').trim()).filter(Boolean);
  return codes.length > 1 && codes.slice(0, 2).every(formOf) ? [lead, ...codes] : null;
}
const masks = (cells) => new Set(cells.map((cell) => cell.replace(/\p{N}/gu, '0').replace(/\p{L}/gu, 'a'))).size;
/** The codes that stand together in these lines, whatever the heading or its language: three of one form and nothing in common, or two that are called codes. */
function codesIn(lines) {
  const cells = lines.flatMap((line) => {
    const [, label, given] = ONE_CONTROL.exec(line) ?? [], own = (given ?? label ?? line).replace(LISTED, '').trim(), told = inSentence(own); if (told) return told;
    const list = own.split(CELLS);
    return list.length > 1 ? [...(/^([^\p{N}]*[:：])\s*(.+)$/u.exec(list[0])?.slice(1) ?? [list[0]]), ...list.slice(1)] : list;
  }).filter(Boolean);
  // "8273 1928 used": the same word behind some of them, while others stand alone.
  const marks = cells.map((cell) => /^(.*\p{N}.*)\s+[([]?(\p{L}{2,12})[)\]]?$/u.exec(cell)).map((m) => (m && formOf(m[1]) ? m : null)), marked = marks.filter(Boolean);
  if (marked.length && new Set(marked.map((m) => m[2])).size === 1 && marked.every((m) => cells.some((cell) => formOf(cell) === formOf(m[1])))) marks.forEach((m, i) => { if (m) cells[i] = m[1]; });
  const words = cells.filter((cell) => !/\p{N}/u.test(cell)), found = new Set();
  // "Copy" or "Used" beside each of them.
  const button = words.find((word, i) => word.length <= 12 && words.indexOf(word) !== i && !/\s|@/.test(word));
  for (const all of button ? [cells, cells.filter((cell) => cell !== button)] : [cells]) for (let from = 0; from < all.length; from++) {
    const form = formOf(all[from]);
    if (!form) continue;
    let to = from + 1;
    while (to < all.length && formOf(all[to]) === form) to++;
    const run = all.slice(from, to), plain = !run.some((code) => /\p{L}/u.test(code)), beside = [all[from - 1], all[to]].some((cell) => cell && /^[\p{N}.,' ]+%?$/u.test(cell) && !/^(?:19|20)\d\d$/.test(cell) && cell.replace(/\P{N}/gu, '').length >= 4);
    from = to - 1;
    const called = all.slice(Math.max(0, to - run.length - 3), to - run.length).some((cell) => CODE_NEAR.test(cell));
    if (run.length < (called ? 2 : 3) || new Set(run).size < run.length || form === '3-3' && all !== cells) continue;
    if (plain ? beside || new Set(run.map((code) => code.slice(0, 2))).size === 1 || run.every((code) => /00$|^(?:19|20)\d\d(?:0\d|1[0-2])[0-3]\d$/.test(code)) : !called && masks(run) < 2) continue;
    for (const code of run) found.add(code);
  }
  return found;
}
const withoutCodes = (text, codes) => [...codes].reduce((left, code) => left.replaceAll(code, TAKEN_OUT), text);
const CODE_KEYS = /^(?:codes?|text|value|content|body|title|name|label|line|note)$/i;

const CONTROL = /^(\s*\[?\d{1,4}\]? )([\p{L}][\p{L} ]*?)(?: "((?:[^"\n]|"(?! = "|\s*(?:\(focused\))?\n|\s*(?:\(focused\))?$))*)")?(?: = "([^]*?)")?( \(focused\))?$(?=\n\s*\[?\d{1,4}\]? \p{L}|\n(?:Further down|Text on screen|Elsewhere on the page)|(?![^]))/gmu;
/** Its label is a name to press, and says nothing about the words beside it. */
const PRESSED = /button|link|tab|menu|row|check|radio|switch|toggle|slider|pop|disclosure/i;

/**
 * text → { text, kept }: what may leave, and what kind of secret made a block of it stay ("password", "key", ...), or null.
 * says(piece): it says a secret as a sentence does. loud(piece): it has a card number in it. ours(text, hold): Hydra's own numbers, held out of the way.
 */
export function judge(text, { says, loud, ours, shape = (value) => shapes(value, { says, loud, ours }) }) {
  let kept = null;
  const codeless = (words) => { if ((words.match(/\p{N}/gu)?.length ?? 0) < 6 && (words.match(/\p{L}{3,8}-\p{L}{3,8}/gu)?.length ?? 0) < 2) return words; const codes = codesIn(ours(words, () => ' ').split(PIECES)); if (codes.size) kept ??= 'key'; return withoutCodes(words, codes); };
  const block = (value, context = []) => {
    if (!/\p{L}/u.test(value) && (EVERYDAY.reduce((left, plain) => left.replace(plain, ''), value).match(/\p{N}/gu)?.length ?? 0) > 8) return TAKEN_OUT;
    const what = keeps(piecesOf(value), { says, context }); if (what) { kept ??= what; return TAKEN_OUT; } return shape(value); };

  /** In a chat, the two messages behind one that speaks of a password can be the answer to it. */
  function rows(whole, context) {
    let near = 0;
    const keys = [...new Set(whole.flatMap((row) => (row && typeof row === 'object' && !Array.isArray(row) ? Object.keys(row) : [])))].filter((key) => CODE_KEYS.test(key));
    const codes = new Set([...codesIn(whole.filter((row) => typeof row !== 'object').map(String)), ...keys.flatMap((key) => [...codesIn(whole.flatMap((row) => (['string', 'number'].includes(typeof row?.[key]) ? [String(row[key])] : [])))])]);
    if (codes.size) kept ??= 'key';
    const list = !codes.size ? whole : whole.map((row) => (typeof row !== 'object' ? (codes.has(String(row)) ? TAKEN_OUT : row) : row && !Array.isArray(row) ? Object.fromEntries(Object.entries(row).map(([key, given]) => [key, keys.includes(key) && codes.has(String(given)) ? TAKEN_OUT : given])) : row));
    return list.map((row) => {
      if (!row || typeof row !== 'object') return row;
      const said = SENDER.some((key) => key in row), out = data(row, context, said && near > 0);
      near = said && [row.text, row.body, row.content, row.message].some((words) => typeof words === 'string' && (ANY_PASS.test(words) || LOGIN_ASKED.test(words.replace(/’/g, "'")))) || said && 'kept' in out && near <= 0 ? 2 : near - 1;
      return out;
    });
  }
  /** Every row of a list is one block, with the titles above it. */
  function data(value, context, asked = false) {
    if (Array.isArray(value)) return rows(value, context);
    const pieces = [], leaves = (part, key) => {
      if (Array.isArray(part) && part.some((row) => row && typeof row === 'object')) return;
      if (part && typeof part === 'object') for (const [k, v] of Object.entries(part)) leaves(v, k);
      else if (typeof part === 'string' || typeof part === 'number') { if (!ours(String(part), () => '').trim()) return; pieces.push(...piecesOf(String(part)).map((piece, i) => (i || /^(?:title|name|text|content|body|preview|note|id)$/i.test(key) || Array.isArray(value) ? piece : `${key}: ${piece}`))); }
    };
    for (const [k, v] of Object.entries(value)) leaves(v, k);
    const what = keeps(pieces, { says, context, asked });
    if (what) { kept ??= what; return { ...(value.id !== undefined && { id: value.id }), kept: TAKEN_OUT }; }
    const titles = [...context, ...pieces.filter((piece) => piece.length <= 80)];
    const walk = (part, key) => (Array.isArray(part) ? (part.some((row) => row && typeof row === 'object') ? rows(part, titles) : rows(part, titles).map((row) => walk(row, key))) : part && typeof part === 'object' ? Object.fromEntries(Object.entries(part).map(([k, v]) => [k, walk(v, k)]))
      : typeof part === 'string' ? shape(codeless(withoutWallet(part))) : typeof part === 'number' && !COUNTS.test(key) && shape(`${key}: ${part}`).includes(TAKEN_OUT) ? TAKEN_OUT : part);
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, walk(v, k)]));
  }

  function page(value) {
    const cut = value.search(/\n(?:Text on screen|Elsewhere on the page[^\n:]*): /), top = cut < 0 ? value : value.slice(0, cut), sections = cut < 0 ? [] : value.slice(cut + 1).split(/\n(?=(?:Text on screen|Elsewhere on the page[^\n:]*): )/);
    const lineEnd = /^\s*\[?\d{1,4}\]? \p{L}[\p{L} ]*?(?: "| = ")/u.test(top) ? -1 : top.indexOf('\n'), headless = lineEnd < 0 && top.includes('"'), title = headless ? '' : lineEnd < 0 ? top : top.slice(0, lineEnd), rest = headless ? top : lineEnd < 0 ? '' : top.slice(lineEnd + 1);
    const [shown, below = ''] = rest.split(/\n(?=Further down \()/), controls = [...shown.matchAll(CONTROL)];
    const secure = (role, label) => /secure/i.test(role) || new RegExp(PASS, 'iu').test(label ?? '');
    const field = controls.some(([, , role, label, given]) => secure(role, label) && (!given || MASK.test(given)));
    const loose = [], names = [title];
    for (const [, , role, label = '', given] of controls) {
      if (PRESSED.test(role)) { if (/^copy .*(?:password|pin|key|token)|(?:wi-?fi|door|gate|guest|temporary|new) (?:password|code|key)/i.test(label)) names.push(label); }
      else if (!label && given) loose.push(given);
      else if (!given && !secure(role, label) && label) loose.push(label);
    }
    const parts = sections.map((section) => { const at = section.indexOf(': ') + 2; return [section.slice(0, at), section.slice(at)]; });
    const what = keeps([...loose.flatMap(piecesOf), ...parts.flatMap(([, body]) => piecesOf(body))], { says, context: names, field });
    const boxes = inPieces(controls.map(([, , , , given]) => given ?? ''));
    let at = -1;
    const lines = shown.replace(CONTROL, (line, id, role, label, given, focused = '') => {
      at++;
      const plain = PRESSED.test(role), own = label && given ? keeps([`${label}: ${given.split(PIECES)[0]}`, ...piecesOf(given).slice(1)], { says }) && !MASK.test(given) : null;
      const say = (words) => (what && !plain && (given !== undefined ? !label : true) && !(secure(role, label) && !given) ? TAKEN_OUT : block(words));
      if (own) kept ??= own;
      return `${id}${role}${label === undefined ? '' : ` "${given !== undefined && label ? shape(label) : say(label)}"`}${given === undefined ? '' : ` = "${own || boxes.has(at) ? TAKEN_OUT : MASK.test(given) ? given : say(given)}"`}${focused}`;
    });
    if (what) kept ??= what;
    const untouched = shown.replace(CONTROL, '').trim() ? block(lines) : lines;
    return [...(headless ? [] : [block(title)]), ...(rest ? [untouched] : []), ...(below ? [below.replace(/"([^"]*)"/g, (_, label) => `"${block(label)}"`)] : []),
      ...parts.map(([head, body]) => `${head}${what && piecesOf(body).some((piece) => given(piece)) ? TAKEN_OUT : shape(body)}`)].join('\n');
  }

  /** Lines that each stand for one thing: the tasks and events, the windows, what was said earlier in the call. */
  const eachLine = (value) => value.split('\n').map((line) => (/^(?:They|You) said: /.test(line) ? (says(line) ? `${line.slice(0, line.indexOf(':'))}: ${TAKEN_OUT}` : shape(line))
    : line.replace(/"((?:[^"\\]|\\.)*)"/g, (_, title) => `"${block(title)}"`)).replace(/^[^"]*$/, (all) => block(all))).join('\n');

  const start = text.trimStart();
  if (/^[[{]/.test(start)) try {
    const value = JSON.parse(text), out = data(value, []);
    return { text: JSON.stringify(out) === JSON.stringify(value) ? text : JSON.stringify(out), kept };
  } catch { /* cut short: read as words */ }
  const bare = withoutWallet(text);
  if (bare !== text) { kept ??= 'key'; text = bare; }
  text = codeless(text);
  if (/^(?:Tasks (?:open|done)|Events [\d-]+ to [\d-]+): \d+$/m.test(start.split('\n')[0]) || /^(?:Now: |In front: |Earlier in this call:|Behind it, nearest first: |Minimized: |Screen: )/.test(start)) return { text: eachLine(text), kept };
  if (/\n(?:Text on screen|Elsewhere on the page[^\n:]*): /.test(text) || /^\s*\[?\d{1,4}\]? \p{L}[\p{L} ]*?(?: "| = ")/mu.test(text)) return { text: page(text), kept };
  return { text: block(text), kept };
}
