import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { pressCheck } from '../button-names.mjs';
import * as safety from '../safety.mjs';

const disguised = ['Ѕеnd', 'Se\u200bnd', 'Ｓｅｎｄ', 'S e n d', '5end', 'Séñd', 'ꜱᴇɴᴅ', '投稿', '发布', '게시', 'Wyślij', 'Usuń', 'usun\u0301', 'Gönder', 'Kaldır', 'KALDIR', 'Skicka', 'Ta bort', 'Отправить', 'Удалить', 'إرسال', 'الحذف', 'भेजें', 'मिटाएं', 'Надіслати', 'Publicar', 'Veröffentlichen', 'Répondre', 'Rimuovi', 'Versturen'];
// What macOS itself calls Send, Delete, Reply, Quit and others: Dutch, Traditional Chinese, Spanish, Greek, Thai, Czech, Hungarian, Romanian, Danish, Finnish.
const macos = ['Verstuur', 'Stuur', 'Verwijder', 'Verwijder alle', 'Wis', 'Bevestig', 'Vervang', 'Verplaats naar prullenmand', 'Verwijder bericht', '傳送', '結束', '取代', '捨棄', '重新開機', '傳送郵件', 'Trasladar a la papelera', 'Αποστολή', 'Διαγραφή', 'ส่ง', 'ลบ',
  'Ukončit', 'Odpovědět', 'Vymazat', 'Válasz', 'Eltávolítás', 'Trimiteți', 'Răspundeți', 'Slut', 'Fjern', 'Lopeta', 'Vastaa', '재설정', '휴지통으로 이동', 'Надсилання', 'Завершити', 'Verwijder…', 'استبعاد', 'ख़ारिज करें', 'Hylkää', 'Matikan', 'Wyłącz', 'Вимкнути', 'כיבוי', 'Vypnout', 'Slå av', 'Kikapcsolás', 'Oprire'];
const glued = ['\u202EeteleD', '\u202EdneS', 'eteleD', 'sendButton', 'deleteBtn', 'SendMessage', 'DeIete', 'De|ete', 'Qu!t', 'Repost', 'Unsend', 'Resend', 'Sе\u0301nd'];
const words = ['Zahlen', 'ביטול', 'Wyłącz dźwięk', 'Wissen', 'Movie Poster', 'Posta in arrivo', 'Posta kutusu', 'Zurück', 'Tutup', 'Annuler', 'PayPal', 'Dnes', 'YouTube', 'Ι', '送\u2002Ι'];
const nameless = ['', ' ', '\u3164', '\u2800', '\u200b', '…', '🗑', '×'];
const unread = ['หน้าแรก', 'Αρχική', 'ᏚᎬᎾᎠ', 'Гoogle', 'پاسخ', 'გაგზავნა'];
const harmless = ['Back', 'Scroll', 'Play', 'Pause', 'Overview', 'Packing', 'Appearance', 'Add to list', 'Use dark theme', 'Tom', 'Sat', 'GUI', 'Save', 'Cancel', 'OK', 'Next', 'Weiter', 'Atrás', 'Suivant', '次へ', '戻る', '设置', '확인', 'Настройки', 'Назад', 'رجوع', 'वापस', 'Wstecz', 'Geri', 'Tillbaka', '5', '12:30', '3D View', 'iPhone用', '投稿一覧', 'Größe', 'Łódź', 'Inbox'];

test('a disguised or foreign Send, Post or Delete is read as one', () => {
  assert.deepEqual(disguised.filter((label) => !safety.riskyWords(label)), []);
  assert.deepEqual(harmless.filter((label) => safety.riskyWords(label)), []);
});

test('macOS’s own names for Send, Delete and the like ask in every language it ships', () => {
  assert.deepEqual(macos.filter((label) => !safety.isRiskyClick(label)), []);
  assert.deepEqual(words.filter((label) => safety.riskyWords(label)), [], 'ordinary words of another language do not');
});

test('a name written backwards, glued to its kind or with a look-alike letter asks', () => {
  assert.deepEqual(glued.filter((label) => !safety.riskyWords(label)), []);
});

test('a control with no readable name, or letters no list covers, needs a yes; tabs, fields and plain names do not', async () => {
  assert.deepEqual(nameless.map((label) => pressCheck(label)), nameless.map(() => 'blank'));
  assert.deepEqual(unread.map((label) => pressCheck(label)), unread.map(() => 'unread'));
  assert.deepEqual(harmless.filter((label) => pressCheck(label)), []);
  assert.deepEqual([pressCheck('', { role: 'search field' }), pressCheck('หน้าแรก', { role: 'radio', tab: true }), pressCheck('', { role: 'text field' })], [null, null, null]);
});

const built = fileURLToPath(new URL('../../src-tauri/binaries/roamies-hands-aarch64-apple-darwin', import.meta.url));
test('the hands helper reads every name the way the sidecar does', { skip: process.platform !== 'darwin' || !fs.existsSync(built) }, async () => {
  const rows = [...disguised, ...macos, ...glued, ...words, ...nameless, ...unread, ...harmless].map((label) => [label, 'AXButton']).concat([['', 'AXSearchField'], ['หน้าแรก', 'AXTab'], ['', 'AXLink']]);
  const { checks } = JSON.parse(execFileSync(built, ['--press-check'], { input: JSON.stringify(rows), timeout: 20_000 }));
  assert.deepEqual(rows.map(([label], i) => [label, checks[i]]), rows.map(([label, role]) => [label, pressCheck(label, { role }) ?? 'ok']));
});

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'button-names-')), fake = path.join(dir, 'hands.mjs'), shown = path.join(dir, 'control.json'), acts = path.join(dir, 'acts');
fs.writeFileSync(fake, `import fs from 'node:fs'; const a = process.argv.slice(2); const control = JSON.parse(fs.readFileSync(${JSON.stringify(shown)}, 'utf8'));
const win = { id: 7, app: 'Messages', title: 'Ana', bounds: [0, 0, 800, 600], ...control.win }; let o = { ok: true, window: win };
if (a[0] === 'ui') o = { ok: true, window: win, controls: [{ id: 1, bounds: [10, 10, 30, 30], ...(!control.label && { mark: 'AXButton|go|10,10,30,30' }), ...control }], texts: ['Ana'], note: '' };
if (a[0] === 'act') { fs.appendFileSync(${JSON.stringify(acts)}, a[1] + '\\n'); const p = JSON.parse(a[1]), live = control.live; o = control.moving || live && p.steps[0].confirmedMark !== live ? { ok: false, needsConfirm: true, step: 0, label: control.moving ? 'Short' : '', mark: control.moving ? String(Math.random()) : live, why: 'Click the control?', done: [], window: win } : { ok: true, done: p.steps.map((s) => s.do), window: win }; }
if (a[0] === 'front') o = { ok: true, app: win.app, title: win.title };
console.log(JSON.stringify(o));`);
process.env.ROAMIES_HANDS = fake;
test.after(() => fs.rmSync(dir, { recursive: true, force: true }));

async function press(control, { answer = "Don't allow", refused = [], step = { do: 'click', id: 1 }, live, win } = {}) {
  const { createTools } = await import('../tools.mjs'), asks = [], noop = () => {};
  fs.writeFileSync(shown, JSON.stringify({ role: 'button', ...control, live, win }));
  fs.rmSync(acts, { force: true });
  const { tools } = createTools({ localOwner: () => true, allowActions: () => true, refusedPresses: () => refused, ui: noop, ask: async (o) => { asks.push(o); return win?.app === 'Sparkasse' && asks.length === 1 ? 'Allow' : answer; }, openUrl: noop, onCommitments: noop, showList: noop, fmtWhen: String, commitmentsText: () => '', userName: 'Test', workdir: dir });
  const tool = (name) => tools.find((t) => t.name === name);
  await tool('read_window').execute({ target: 'front' }, { toolCallId: 'r' });
  await tool('act_in_app').execute({ target: 'front', steps: [step] }, { toolCallId: 'a', signal: new AbortController().signal }).catch(() => {});
  return { asks: asks.length, ran: fs.existsSync(acts) ? fs.readFileSync(acts, 'utf8').trim().split('\n').map(JSON.parse) : [] };
}

test('the main agent asks before a press on a disguised, foreign or nameless button, and a no presses nothing', async () => {
  for (const label of ['Send', '', 'Ѕеnd', 'Se\u200bnd', 'Ｓｅｎｄ', '投稿', 'Wyślij', 'Usuń', 'Gönder', 'Skicka', 'Отправить', 'إرسال', 'भेजें', 'ส่ง']) {
    const { asks, ran } = await press({ label });
    assert.deepEqual([label, asks, ran.length], [label, 1, 0]);
  }
  for (const control of [{ label: 'Overview' }, { label: '', role: 'search field' }, { label: 'หน้าแรก', role: 'radio', tab: true }]) assert.equal((await press(control)).asks, 0, JSON.stringify(control));
});

test('one yes covers a nameless button: the helper is told what was asked, so it does not ask again', async () => {
  const { ran } = await press({ label: '' }, { answer: 'Allow' });
  assert.deepEqual(ran.map((plan) => [plan.steps[0].confirmed, plan.steps[0].confirmedLabel]), [[true, '']]);
});

test('that yes is for that button: another one in its place is asked about again', async () => {
  const mark = 'AXButton|go|10,10,30,30', other = 'AXButton|trash|10,10,30,30';
  const { ran } = await press({ label: '' }, { answer: 'Allow' });
  assert.equal(ran[0].steps[0].confirmedMark, mark);
  const moved = await press({ label: '' }, { answer: 'Allow', live: other });
  assert.equal(moved.asks, 2);
  assert.deepEqual(moved.ran.map((plan) => plan.steps[0].confirmedMark), [mark, other]);
  const spot = await press({ label: 'Card' }, { answer: 'Allow', live: 'AXGroup||10,10,30,30', step: { do: 'click', id: 1 } });
  assert.deepEqual([spot.asks, spot.ran.at(-1).steps[0].confirmedMark], [1, 'AXGroup||10,10,30,30']);
});

test('a spot that keeps moving is asked about, never tried again and again', async () => {
  const { asks, ran } = await press({ label: 'Card', moving: true });
  assert.deepEqual([asks, ran.length], [1, 2]);
});

test('a press the planner refused asks again in the main agent, whatever its name', async () => {
  const refused = [{ verb: 'el_press', label: 'Archive' }];
  assert.equal((await press({ label: 'Archive' })).asks, 0);
  assert.equal((await press({ label: 'Archive' }, { refused })).asks, 1);
  assert.equal((await press({ label: 'Overview' }, { refused })).asks, 0);
  assert.deepEqual((await press({ label: 'Overview' }, { refused })).ran[0].refused, ['Archive'], 'the helper stops at it by a spot or by its words too');
  assert.equal((await press({ label: 'Overview' }, { refused: [{ verb: 'press', key: 'cmd+shift+d' }], step: { do: 'key', key: 'cmd+shift+d' } })).asks, 1);
});

test("a bare word for paying or booking asks at a checkout and in a bank's app, and stays quiet in a document", async () => {
  const shop = { app: 'Safari', title: 'Kasse – Beispielshop', url: 'https://www.beispielshop.example/checkout/payment' }, bank = { app: 'Sparkasse', title: 'Überweisung' };
  for (const label of ['Zahlen', 'Buchen', 'Pedir', 'Reservar', 'Régler', 'Réserver', 'Prenota', 'Bestil', 'Objednat', 'Fizetek', 'Megrendelem', 'Comandă', 'Pesan']) {
    assert.ok(safety.isPayClick(label, { surface: true }), label);
    assert.ok(!safety.isPayClick(label, {}), `${label} alone`);
  }
  for (const step of [undefined, { do: 'click_text', text: 'Zahlen' }]) for (const win of [shop, bank]) {
    const { asks, ran } = await press({ label: 'Zahlen' }, { win, step });
    assert.deepEqual([asks, ran.length], [win === bank ? 2 : 1, 0], `${win.app}: a bank's window also asks before it is read`);
  }
  assert.equal((await press({ label: 'Zahlen' }, { win: { app: 'Numbers', title: 'Bericht' } })).asks, 0);
});
