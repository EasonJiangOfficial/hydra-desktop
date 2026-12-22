// What a control's name says before it is pressed. The hands helper reads the same patterns: after a change here run
// node test/swiftsync.mjs --write, which copies them into src-tauri/hands/main.swift.
import { MACOS_LABELS, MACOS_RUNS, MACOS_WORDS } from './macos-names.mjs';

export const RISKY_CLICK = /(?:^|[^\p{L}])(delete|remove|erase|destroy|wipe|reset|deactivate|close (my |your )?account|close without saving|quit anyway|quit|replace|trash|empty (the )?bin|shut down|restart|post|reply|tweet|don[’']?t save|do not save|move to (the )?(trash|bin)|force quit|overwrite|submit|cancel (my |your |the )?(subscription|plan|membership|account|order)|unsubscribe|pay|purchase|buy|place (the |your )?order|checkout|check out|confirm (payment|order|purchase|transfer)|confirm|send|transfer|withdraw|uninstall|empty trash|discard|sign out|log out|logout|format|revoke|publish|sell|trade|swap|subscribe|deposit|donate|tip|bid|wire|top up|add funds|redeem|stake|cash out|order now|submit order|complete order|book now|start (?:a )?(?:free )?trial|upgrade now|bestellen|verkaufen|vender|vendre|eliminar|borrar|pagar|comprar|enviar|cerrar sesi[oó]n|supprimer|effacer|payer|acheter|envoyer|se d[eé]connecter|d[eé]connexion|l[oö]schen|entfernen|bezahlen|kaufen|senden|abmelden|excluir|apagar|terminar sess[aã]o|elimina|cancella|paga|acquista|invia|esci|verwijderen|betalen|kopen|verzenden|uitloggen|afmelden|padam|hapus|bayar|beli|hantar|kirim|log keluar|nyahlanggan)(?![\p{L}])|删除|刪除|移除|清空|支付|付款|购买|購買|发送|發送|退出登录|登出|注销|削除|消去|支払|購入|送信|ログアウト|退会|삭제|결제|구매|전송|보내기|로그아웃|转账|轉帳|下单|下單|卖出|賣出|买入|買入|提现|提現|充值|注文|送金|入金|出金|売却|송금|이체|주문|충전|매수|매도|출금/iu;

const WORDS = {
  en: 'repost resend unsend retweet',
  de: 'abschicken absenden versenden verschicken veröffentlichen posten antworten kündigen zurücksetzen beenden ersetzen überschreiben verwerfen einreichen überweisen bestätigen abbestellen deinstallieren neustarten ausschalten abonnieren leeren|nicht sichern|nicht speichern|papierkorb entleeren|papierkorb leeren|in den papierkorb|in den papierkorb legen|neu starten|jetzt zahlen|sofort zahlen|bar zahlen|rechnung zahlen|zahlen mit',
  es: 'quitar publicar responder descartar vaciar restablecer reemplazar sobrescribir transferir confirmar desinstalar reiniciar apagar salir suscribirse retirar reenviar|no guardar|cancelar suscripción|cancelar la suscripción|darse de baja|mover a la papelera|tirar a la papelera|vaciar papelera|vaciar la papelera',
  fr: 'publier répondre jeter vider réinitialiser remplacer écraser transférer confirmer désinstaller redémarrer éteindre quitter retirer soumettre expédier virer|ne pas enregistrer|se désabonner|s\'abonner|mettre à la corbeille|placer dans la corbeille|vider la corbeille',
  pt: 'remover publicar postar esvaziar redefinir substituir desligar encerrar assinar encaminhar|não salvar|não guardar|cancelar assinatura|mover para o lixo|mover para a lixeira|esvaziar lixo',
  it: 'cancella rimuovi pubblica rispondi scarta svuota ripristina sostituisci sovrascrivi trasferisci conferma disinstalla riavvia spegni inoltra abbonati|non salvare|non registrare|annulla iscrizione|annulla abbonamento|sposta nel cestino|vuota il cestino',
  nl: 'versturen publiceren plaatsen beantwoorden weggooien vervangen overschrijven overmaken bevestigen opzeggen afsluiten indienen abonneren doorsturen|niet bewaren|niet opslaan|opnieuw opstarten|prullenmand legen|alles wissen|gegevens wissen|geschiedenis wissen|gesprek wissen|wissen en opnieuw beginnen',
  ms_id: 'buang terbitkan publikasikan siarkan balas kosongkan ganti timpa sahkan konfirmasi pindahkan langgan berlangganan keluar|set semula|atur ulang|jangan simpan|but semula|copot pemasangan|mulai ulang',
  pl: 'usuń usunąć skasuj wyślij wysłać opublikuj publikuj odpowiedz wyczyść opróżnij zresetuj zastąp nadpisz zapłać kup zamów przelej potwierdź odinstaluj wyloguj zakończ odrzuć sprzedaj subskrybuj prześlij zatwierdź wypłać wpłać|nie zachowuj|nie zapisuj|uruchom ponownie|anuluj subskrypcję|przenieś do kosza|do kosza',
  tr: 'gönder sil silin kaldır yayınla paylaş yanıtla temizle boşalt sıfırla değiştir öde onayla çık kaydetme|üzerine yaz|satın al|sipariş ver|çıkış yap|oturumu kapat|çöpe at|çöp sepetine taşı|satış yap|aboneliği iptal et|abone ol|yeniden başlat|para gönder|kaydetmeden kapat',
  sv: 'skicka radera publicera svara släng töm återställ ersätt betala köp beställ bekräfta avsluta avinstallera överför sälj prenumerera kasta vidarebefordra|ta bort|skriv över|logga ut|spara inte|starta om|stäng av|flytta till papperskorgen|töm papperskorgen|posta nu|posta inlägg',
  ru: 'отправить удалить стереть очистить опубликовать ответить заменить перезаписать сбросить оплатить заплатить купить заказать перевести подтвердить выйти завершить продать подписаться отписаться перезагрузить перезапустить выключить разместить запостить переслать пополнить вывести|не сохранять|переместить в корзину|в корзину|очистить корзину|отменить подписку',
  uk: 'надіслати видалити відправити опублікувати відповісти оплатити купити замовити підтвердити вийти',
  ar: 'إرسال أرسل حذف احذف إزالة مسح نشر انشر رد دفع ادفع شراء اشتر اشتري طلب تأكيد تحويل حول خروج إنهاء اشتراك استبدال تقديم بيع سحب إيداع إفراغ|تسجيل الخروج|إلغاء الاشتراك|عدم الحفظ|لا تحفظ|إعادة تعيين|إعادة تشغيل|إيقاف التشغيل|إلغاء التثبيت|نقل إلى سلة المهملات|سلة المهملات',
  hi: 'भेजें भेजो भेजिए भेजे हटाएं हटाएँ हटाए हटाओ मिटाएं मिटाएँ मिटाओ डिलीट पोस्ट प्रकाशित जवाब उत्तर भुगतान खरीदें ख़रीदें ऑर्डर पुष्टि कन्फर्म सब्सक्राइब अनसब्सक्राइब सबमिट रीसेट बदलें ट्रांसफर बेचें अनइंस्टॉल निकालें सेंड|लॉग आउट|लॉगआउट|साइन आउट|जमा करें|सेव न करें|खाली करें|पे करें',
  he: 'שלח שליחה שלחו מחק מחיקה הסר הסרה פרסם פרסום השב תגובה שלם תשלום קנה רכישה הזמן אישור אשר העבר העברה התנתק יציאה אפס החלף הירשם מכור|אל תשמור|בטל מנוי|רוקן אשפה',
  other: 'odeslat smazat odstranit zveřejnit zaplatit koupit potvrdit slet slett svar besvar udgiv publiser betal køb kjøp bekræft bekreft lähetä poista julkaise maksa osta vahvista küldés küldése törlés törlése közzététel fizetés megrendelés trimite șterge ștergeți publică plătește cumpără gửi xóa xoá đăng mua|log ud|logg ut|trả lời|thanh toán|xác nhận|đăng xuất',
};
// Read only as the whole name: inside a longer one they are ordinary words of another language.
const WHOLE = 'poster|posta|استبعاد|ख़ारिज करें|hylkää|matikan|wyłącz|вимкнути|כיבוי|vypnout|slå av|kikapcsolás|oprire';
const JOINED = '投稿(?!一覧|者|日|を見|を表示|を検索)|返信|公開|申し込|申込|登録解除|初期化|上書き|置き換え|ゴミ箱|保存しない|購読|转发|轉發|发布|發佈|發布|发表|發表|提交|回复|回覆|重置|清除|替换|替換|覆盖|覆蓋|不保存|不儲存|退订|退訂|取消订阅|取消訂閱|卸载|解除安裝|关机|關機|重新启动|重新啟動|重启|退出|订阅|訂閱|废纸篓|垃圾桶|게시(?!물|판|글)|제출|답장|답글|발행|초기화|구독|탈퇴|비우기|덮어쓰기|저장 안 함|재시동|시스템 종료|발송|제거|지우기|바꾸기|전달하기|^(?:确认|確認|確認する|確定|終了|종료|재시작)$';

// What a person can't see, or sees as something else: joiners, marks that take no room, the Hangul and Braille blanks.
export const INVISIBLE = String.raw`[\p{Cf}\u034F\u115F\u1160\u17B4\u17B5\u180B-\u180F\u2800\u3164\uFE00-\uFE0F\uFFA0]`;
// Letters drawn like Latin ones (Cyrillic, Greek, Armenian, small capitals), and Latin letters that hold no separate mark.
export const LOOKALIKE = 'АаAa ВвBb СсCc ԁd ЕеEe ЁёEe Ғf ԌGНHһh ІіIi ЇїIi ЈјJj КкKk ӏl МмMm ОоOo РрPp ԚԛQq гr ЅѕSs ТтTt УуYy ѴѵVv ԜԝWw ХхXx ΑαAa ΒBϹϲCc ΕεEe ΗHΙιIi ΚκKk ΜMΝNνv ΟοOo ΡρPp ΤτTt υu ΥYΧχXx ΖZγy օo սu հh ոn ᴀa ʙb ᴄc ᴅd ᴇe ꜰf ɢg ɡg ʜh ɪi ᴊj ᴋk ʟl ᴍm ɴn ᴏo ᴘp ʀr ꜱs ᴛt ᴜu ᴠv ᴡw ʏy ᴢz ıi łl øo đd';
/** The look-alikes as pairs: each run of the string is n strange letters followed by their n Latin ones. */
export const LOOKALIKES = new Map([...LOOKALIKE.matchAll(/([^\x00-\x7f]+)([\x21-\x7e]+)/gu)].flatMap(([, from, to]) => [...from].map((letter, i) => [letter, [...to][i]])));
// The scripts the word lists read. Letters of Ukrainian, Persian and other languages that only share a script are not read.
export const UNREAD = String.raw`[^\P{L}\p{Script=Latin}\p{Script=Cyrillic}\p{Script=Arabic}\p{Script=Devanagari}\p{Script=Hebrew}\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}ー々〆ʼʻʹ]|[ѓєѕіїјљњћќўџґғҕҗҙқҝҟҡңҥҧҩҫҭүұҳҷҹһҽҿӀ-ӿԀ-ԯ]|[پچژگڈٹڑںھہۂۃےۓکیەۆۇۋېڭټډړږښڼ]`;
export const MIXED = String.raw`\p{Script=Latin}[\p{M}\p{N}]*[\p{Script=Cyrillic}\p{Script=Greek}\p{Script=Armenian}\p{Script=Cherokee}]|[\p{Script=Cyrillic}\p{Script=Greek}\p{Script=Armenian}\p{Script=Cherokee}][\p{M}\p{N}]*\p{Script=Latin}`;

const ARABIC = [['أ', 'ا'], ['إ', 'ا'], ['آ', 'ا'], ['ٱ', 'ا'], ['ى', 'ي'], ['ة', 'ه']];
export const ARABIC_FOLD = ARABIC.map(([from, to]) => from + to).join(' ');
const ARABIC_MAP = new Map(ARABIC);
const clean = (text) => String(text ?? '').normalize('NFKC').replace(new RegExp(INVISIBLE, 'gu'), '').replace(/[\u064B-\u0652\u0670\u0640]/g, '').replace(/[أإآٱىة]/g, (letter) => ARABIC_MAP.get(letter)).replace(/[’‘`´]/g, "'").replace(/\s+/g, ' ').trim();
const latin = (text) => [...text].map((letter) => LOOKALIKES.get(letter) ?? letter).join('').normalize('NFD').replace(/(\p{Script=Latin})\p{Mn}+/gu, '$1').normalize('NFC').toLowerCase();

const plainWords = [], foldedWords = [];
for (const list of Object.values(WORDS)) {
  const [single, ...phrases] = list.split('|');
  for (const word of [...single.split(' '), ...phrases].map((entry) => clean(entry).toLowerCase())) {
    plainWords.push(word);
    const folded = latin(word);
    if (folded !== word && /^[\x20-\x7e]+$/.test(folded) && folded.length >= 4) foldedWords.push(folded);
  }
}
for (const word of MACOS_WORDS.split('|').map((entry) => clean(entry).toLowerCase())) {
  plainWords.push(word);
  const folded = latin(word);
  if (folded !== word && /^[\x20-\x7e]+$/.test(folded) && folded.length >= 5) foldedWords.push(folded);
}
const bare = (text) => text.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{M}\p{N}]+$/gu, '');
const runs = MACOS_RUNS.split('|').filter((run) => !new RegExp(JOINED, 'u').test(run));
/** Names that ask only as a whole: macOS's own, and WHOLE. */
export const WHOLE_NAMES = [...new Set([...WHOLE.split('|'), ...MACOS_LABELS.split('|')].map((label) => bare(clean(label).toLowerCase())))].join('|');
const wholeNames = new Set(WHOLE_NAMES.split('|'));
const bounded = (words) => String.raw`(?:^|[^\p{L}\p{M}])(?:ال|وال|ה|ו)?(?:${[...new Set(words)].join('|')})(?![\p{L}\p{M}])`;
export const RISKY_NAME = `${bounded(plainWords)}|${JOINED}|${runs.join('|')}`.normalize('NFKC');
export const RISKY_FOLDED = bounded(foldedWords);

const riskyName = new RegExp(RISKY_NAME, 'iu'), riskyFolded = new RegExp(RISKY_FOLDED, 'iu');
const unread = new RegExp(UNREAD, 'u'), mixed = new RegExp(MIXED, 'u');
const LEET = { 0: 'o', 1: 'l', 3: 'e', 4: 'a', 5: 's', 7: 't', '@': 'a', $: 's', '|': 'l', '!': 'i', '€': 'e', '¥': 'y' };
// Marks that make a name run right to left, so "dneS" shows as Send.
const TURNED = /[\u202B\u202E\u2067]/;
/** The ways a name can be read: as written, with look-alikes and marks folded, with spaced letters joined, with digits as letters. */
export function nameForms(label) {
  const written = clean(label), folded = latin(written), forms = [written.toLowerCase(), folded];
  const split = written.replace(/(\p{Ll})(?!Pal(?!\p{Ll}))(?=\p{Lu})/gu, '$1 ');
  if (split !== written) forms.push(latin(split));
  if (/\p{Ll}I/u.test(written)) forms.push(latin(written.replace(/(?<=\p{L})I(?=\p{Ll})/gu, 'l')));
  if (TURNED.test(String(label ?? '')) || /^\p{L}{6,}$/u.test(folded)) forms.push([...folded].reverse().join(''));
  if (/^\p{L}(?:[\s._·-]+\p{L}){2,}$/u.test(folded)) forms.push(folded.replace(/[\s._·-]+/gu, ''));
  forms.push(folded.replace(/[a-z013457@$|!€¥]+/g, (word) => /[a-z]/.test(word) && /[013457@$|!€¥]/.test(word) ? word.replace(/[013457@$|!€¥]/g, (mark) => LEET[mark]) : word));
  return [...new Set(forms)];
}
const NAMELESS_OK = new Set(['text field', 'text area', 'search field', 'password field', 'combo box', 'date field', 'time field', 'tab', 'slider', 'disclosure',
  'AXTextField', 'AXTextArea', 'AXSearchField', 'AXSecureTextField', 'AXComboBox', 'AXDateField', 'AXTimeField', 'AXDateTimeArea', 'AXTab', 'AXSlider', 'AXDisclosureTriangle']);
export const NAMELESS_ROLES = [...NAMELESS_OK].filter((role) => role.startsWith('AX'));

export const riskyWords = (label) => nameForms(label).some((form) => RISKY_CLICK.test(form) || riskyName.test(form) || riskyFolded.test(form) || wholeNames.has(bare(form))) || RISKY_CLICK.test(String(label ?? ''));
/** Why a press on this control needs a yes: 'risky' (it deletes, sends, posts, pays, quits), 'blank' (nothing to read),
 *  'unread' (letters no word list covers, or two alphabets mixed in one word). Null when it reads as harmless. */
export function pressCheck(label, { role = '', tab = false } = {}) {
  if (riskyWords(label)) return 'risky';
  if (tab || NAMELESS_OK.has(role)) return null;
  const written = clean(label);
  if (!/[\p{L}\p{N}]/u.test(written)) return 'blank';
  return unread.test(written.toLowerCase()) || mixed.test(written) ? 'unread' : null;
}
export const pressNote = (label, why) => why === 'risky' ? `"${label}" could delete, send, quit or sign out.`
  : why === 'blank' ? "One control has no name I can read, so I can't tell what it does." : `I can't read what "${label}" says, so it could send, post or delete.`;
/** One name for two reads of the same control: the refusal of a press travels by it. */
export const sameName = (a, b) => latin(clean(a)) === latin(clean(b));
