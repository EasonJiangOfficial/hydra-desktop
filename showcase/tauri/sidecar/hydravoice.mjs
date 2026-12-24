// Hydra's voice when this Mac has no Fish Audio key of its own (W3 contract): each sentence comes from Hydra's server
// (POST /api/voice/tts with the device key, which speaks with the server's Fish Audio key, as MP3), played while it is
// still arriving (mpg123-decoder), or turned into PCM whole with macOS's afconvert. Not paired, or the server has no voice (503), or it fails: the Mac's own voice, as before.
// A 502 or 503 is tried once more, then this sentence uses the best installed Mac voice. The next sentence tries Fish again.
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { MPEGDecoder } from 'mpg123-decoder';
import { SystemVoice, bestMacVoice, gainOf, louder, wavPcm } from './sysvoice.mjs';
import { FILLERS, PROGRESS } from './speaker.mjs';

export const SERVER_RATE = 44100;
// The opener and the progress lines are kept for the session, keyed by text and voice id, so a voice change
// never replays the previous avatar.
const kept = new Map();
const LINES = [...FILLERS, ...PROGRESS], FILLER_SET = new Set(LINES);
/** How much louder each voice id has to be, from a sentence that was heard whole: a streamed one starts before its loudness is known. */
const gains = new Map();
/** Sound that must be there before a sentence starts, and in each part after it, in seconds. */
const FIRST_PART = 0.25, PART = 0.2, PEAK = 32767 * 0.98;
const pcm16 = (samples) => {
  const out = Buffer.alloc(samples.length * 2);
  for (let i = 0; i < samples.length; i++) out.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(samples[i] * 32768))), 2 * i);
  return out;
};
const loudest = (pcm) => { let top = 1; for (let i = 0; i + 1 < pcm.length; i += 2) top = Math.max(top, Math.abs(pcm.readInt16LE(i))); return top; };
const sayList = () => new Promise((resolve) => {
  execFile('/usr/bin/say', ['-v', '?'], { timeout: 8_000 }, (e, out) => resolve(e ? '' : String(out ?? '')));
});

const afconvert = (from, to) => new Promise((resolve, reject) => {
  execFile('/usr/bin/afconvert', ['-f', 'WAVE', '-d', `LEI16@${SERVER_RATE}`, '-c', '1', from, to], { timeout: 20_000 }, (e) => (e ? reject(e) : resolve()));
});

/** The sentence was given to the player in parts already. */
const PLAYED = Symbol('played');
let warming = null;

export class HydraVoice extends SystemVoice {
  /** { api: { req }, paired(): boolean } from the sidecar; null: always the Mac's voice. */
  static server = null;
  /** The Fish voice id the server is using (the active avatar). Part of the cache key. */
  static voiceId = '';
  static listVoices = sayList;
  static _listed = undefined;
  static _fallbackLog = 0;
  static onTiming = null;
  static resetForTests() { kept.clear(); gains.clear(); HydraVoice.store = null; warming = null; HydraVoice.voiceId = ''; HydraVoice._listed = undefined; HydraVoice._fallbackLog = 0; HydraVoice.onTiming = null; }
  static forget() { kept.clear(); }
  /** Where the short lines are kept between runs: { read(name), write(name, data) }. Null: made again each run. */
  static store = null;
  /** This line can be said at once. */
  static ready(text) { return kept.has(`${HydraVoice.voiceId}\0${text}`); }

  /** The short lines of this voice, read from the disk or made one by one, so "Let me check." never waits for the server.
   *  Slowly: the server takes 20 sentences a minute from a Mac, and a reply comes first. */
  static warm({ gap = 8000 } = {}) {
    const id = HydraVoice.voiceId;
    if (warming?.id === id) return warming.done;
    const same = () => HydraVoice.voiceId === id && HydraVoice.server?.paired(), name = id && `hydra.${id}`.replace(/[^\w.-]/g, '_');
    const run = async () => {
      const old = name ? await Promise.resolve(HydraVoice.store?.read(name)).catch(() => null) : null;
      if (!same()) return;
      if (old?.rate === SERVER_RATE) for (const [line, pcm] of Object.entries(old.lines ?? {})) {
        if (FILLER_SET.has(line) && typeof pcm === 'string' && !HydraVoice.ready(line)) kept.set(`${id}\0${line}`, { pcm: Buffer.from(pcm, 'base64'), rate: SERVER_RATE });
      }
      let made = 0, failed = 0;
      for (const line of LINES) {
        if (!same() || failed >= 2) break;
        if (HydraVoice.ready(line)) continue;
        const voice = new HydraVoice({}), file = path.join(voice.tmp, `hydra-line-${process.pid}-${Math.random().toString(36).slice(2)}.wav`);
        const out = await voice.fromServer(HydraVoice.server, line, file).catch(() => null).finally(() => fs.unlink(file).catch(() => {}));
        if (!same()) return;
        if (out?.pcm?.length) { made++; failed = 0; kept.set(`${id}\0${line}`, out); } else failed++;
        await new Promise((next) => { setTimeout(next, gap).unref?.(); });
      }
      const first = kept.get(`${id}\0${LINES[0]}`);
      if (first && !gains.has(id)) gains.set(id, gainOf(first.pcm));
      if (made && name && same()) await Promise.resolve(HydraVoice.store?.write(name, { rate: SERVER_RATE, lines: Object.fromEntries(LINES.filter(HydraVoice.ready).map((line) => [line, kept.get(`${id}\0${line}`).pcm.toString('base64')])) })).catch(() => {});
      if (failed && warming?.id === id) warming = null; // the server could not: the next reply may try again
    };
    const mine = warming = { id };
    return mine.done = run();
  }

  async render(text, file, part) {
    const s = HydraVoice.server;
    const key = `${HydraVoice.voiceId}\0${text}`;
    const keep = FILLER_SET.has(text) && !this.voice;
    if (keep && kept.has(key)) return kept.get(key);
    const out = await this.renderNow(text, file, s, keep ? null : part);
    if (keep && out?.pcm?.length) kept.set(key, out);
    return out;
  }

  async renderNow(text, file, s, part) {
    // A Mac voice the owner picked stays his pick; Hydra's server voice only stands in for the default one.
    if (!this.voice && s?.paired()) {
      try {
        const out = await this.fromServer(s, text, file, part);
        if (out) return out === PLAYED ? null : out;
      } catch (e) {
        if (this.done) return null;
        console.error('[voice] Hydra server voice:', String(e?.message ?? e).slice(0, 120));
      }
    }
    return this.local(text, file);
  }

  /** The best installed Mac voice, once per process. */
  static async macVoice() {
    if (HydraVoice._listed !== undefined) return HydraVoice._listed;
    HydraVoice._listed = bestMacVoice(await HydraVoice.listVoices());
    return HydraVoice._listed;
  }

  async local(text, file) {
    const picked = this.voice || await HydraVoice.macVoice();
    if (!this.voice && picked && Date.now() - HydraVoice._fallbackLog > 60_000) {
      HydraVoice._fallbackLog = Date.now();
      console.error(`[voice] Fish voice unavailable; using the Mac voice ${picked}`);
    }
    const prev = this.voice;
    this.voice = picked;
    try { return await super.render(text, file); }
    finally { this.voice = prev; }
  }

  /** null when the server has no voice. A 502 or 503 is tried once more, then the Mac voice for this sentence. */
  async fromServer(s, text, file, part) {
    const t0 = Date.now();
    let r = await s.api.req('/api/voice/tts', { method: 'POST', body: { text: text.slice(0, 1000) }, timeout: 20_000, accept: 'audio/mpeg' });
    if (r.status === 502 || r.status === 503) r = await s.api.req('/api/voice/tts', { method: 'POST', body: { text: text.slice(0, 1000) }, timeout: 20_000, accept: 'audio/mpeg' });
    const fetchMs = Date.now() - t0;
    if (r.status === 502 || r.status === 503) { HydraVoice.onTiming?.({ fetchMs, convertMs: 0, chars: text.length, fallback: true }); return null; }
    if (!r.ok) throw new Error(`Hydra answered ${r.status}`);
    const id = HydraVoice.voiceId;
    if (part && r.body?.getReader && gains.has(id)) return this.play(r.body, part, gains.get(id), (firstMs) => HydraVoice.onTiming?.({ fetchMs, firstMs, chars: text.length }), t0);
    const c0 = Date.now();
    const mp3 = `${file}.mp3`;
    try {
      await fs.writeFile(mp3, Buffer.from(await r.arrayBuffer()));
      await (this.convert ?? afconvert)(mp3, file);
      HydraVoice.onTiming?.({ fetchMs, convertMs: Date.now() - c0, chars: text.length });
      const pcm = wavPcm(await fs.readFile(file));
      if (pcm?.length) gains.set(id, gainOf(pcm));
      return { pcm, rate: SERVER_RATE };
    } finally { fs.unlink(mp3).catch(() => {}); }
  }

  /** The sentence while it is still arriving. It throws only when nothing of it was heard: then another voice can say it. */
  async play(body, part, gain, told, t0) {
    const decoder = new MPEGDecoder(), reader = body.getReader();
    let held = [], size = 0, rate = SERVER_RATE, more = false;
    const out = () => {
      if (!size || this.done) return;
      const pcm = Buffer.concat(held);
      held = []; size = 0;
      gain = Math.min(gain, PEAK / loudest(pcm));
      if (!more) told(Date.now() - t0);
      part(louder(pcm, gain), rate, more);
      more = true;
    };
    try {
      await decoder.ready;
      for (;;) {
        const { value, done } = await reader.read();
        if (this.done) return PLAYED;
        if (done) break;
        const got = decoder.decode(value);
        if (!got.samplesDecoded) continue;
        rate = got.sampleRate;
        held.push(pcm16(got.channelData[0])); size += got.samplesDecoded;
        if (size >= rate * (more ? PART : FIRST_PART)) out();
      }
      out();
      if (!more) throw new Error('The voice sent no sound');
    } catch (error) {
      out();
      if (!more) throw error;
      console.error('[voice] a sentence ended early:', String(error?.message ?? error).slice(0, 80));
    } finally { void reader.cancel().catch(() => {}); decoder.free(); }
    return PLAYED;
  }
}
