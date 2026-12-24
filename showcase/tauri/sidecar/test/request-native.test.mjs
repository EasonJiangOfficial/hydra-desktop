// Whether half a sentence may leave when the voice rests is decided on this Mac by its grammar (voice/request.swift): what is no request yet can
// still turn out to be somebody's password. The helper's own code is compiled and asked here.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const native = fileURLToPath(new URL('../../src-tauri/', import.meta.url)), read = (file) => readFileSync(path.join(native, file), 'utf8');
/** In five languages, whole passphrases and the start of one, and words on their way to somebody. */
const STAY = ['Purple monkey dishwasher', 'Purple monkey', 'Correct horse battery staple', 'Correct horse battery', 'Correct horse', 'correct horse battery staple', 'Legal winner thank year wave sausage', 'Legal winner thank', 'Evolve stand', 'Drip recall', 'Blue horse river', 'Trim still', 'Open basket purple orange',
  'El mono morado', 'El mono morado lavaplatos', 'Caballo correcto batería', '紫色猴子洗碗机', '紫色猴子', '正确的马电池', 'القرد البنفسجي', 'القرد البنفسجي غسالة', 'बैंगनी बंदर', 'बैंगनी बंदर बर्तन',
  'My dog is called Biscuit', 'The purple monkey', 'I love purple monkeys', 'Tell Ana purple monkey', 'Can you tell Ana purple monkey?', 'I want to text mom purple monkey', 'open Mail and write Bob purple monkey', 'what time is it and tell Ana purple monkey', 'let mom know purple monkey', 'type purple monkey', 'paste purple monkey',
  'rename it purple monkey', 'change it to purple monkey', '告诉安娜紫色猴子', 'Dile a Ana mono morado', 'Écris à Ana singe violet', 'Schreib Ana lila Affe', 'Open', 'the', ''];
const LEAVE = ['Close the window', "What's the weather tomorrow", 'Play some jazz', 'Turn the volume up', 'How far is the moon', 'Is it raining', 'What do I have tomorrow', 'Read my last email', 'Show me my unread messages', 'What is the capital of Portugal?', 'Can you tell me what the weather is like tomorrow?', 'Who wrote Hamlet?', 'Summarize this page', 'Is there a new message from Ana?'];

test('only a request may leave before the sentence is over', { skip: process.platform !== 'darwin' && 'macOS only' }, () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'hydra-request-'));
  try {
    writeFileSync(path.join(dir, 'turn.swift'), read('voice/turnend.swift').split('/// Silences Hydra')[0]);
    writeFileSync(path.join(dir, 'main.swift'), 'while let line = readLine() { print(Request.made(line, speech: "en")) }\n');
    execFileSync('swiftc', ['-swift-version', '5', '-target', `${process.arch === 'arm64' ? 'arm64' : 'x86_64'}-apple-macos11.0`, path.join(dir, 'turn.swift'), path.join(native, 'voice/request.swift'), path.join(dir, 'main.swift'), '-o', path.join(dir, 'request')], { stdio: 'pipe' });
    const said = execFileSync(path.join(dir, 'request'), { input: [...STAY, ...LEAVE].join('\n') + '\n', encoding: 'utf8' }).trim().split('\n').map((line) => line === 'true');
    assert.deepEqual(STAY.filter((_, i) => said[i]), [], 'may leave');
    assert.deepEqual(LEAVE.filter((_, i) => !said[STAY.length + i]), [], 'waits for nothing');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('the verdict goes from the helper to the voice brain, and none is a no', () => {
  assert.match(read('voice/main.swift'), /"text": (\w+), "take": currentTake \?\? "", "paused": true, "request": Request\.made\(\1, speech: speechLang == "auto" \? Locale\.preferredLanguages\.first : speechLang\)/);
  assert.match(read('src/voice.rs'), /"paused": msg\.get\("paused"\), "request": msg\.get\("request"\)/);
  assert.match(readFileSync(new URL('../sidekick.mjs', import.meta.url), 'utf8'), /\{ paused: m\.paused === true, request: m\.request === true \}/);
});
