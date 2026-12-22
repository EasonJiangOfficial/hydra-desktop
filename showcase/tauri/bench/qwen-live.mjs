import { liveReply } from '../sidecar/live-reply.mjs';
import { createLocalWarm, streamOllama } from '../sidecar/ollama-live.mjs';
import { MAC_QWEN_MODEL } from '../sidecar/vps-model.mjs';

const asks = {
  reply: ['Good morning', 'How many legs does a spider have', 'What should I cook tonight', 'Why do cats purr', 'How do I rename a file', 'You are funny', 'I am nervous about my test', 'What is the tallest mountain', 'Cuéntame algo interesante', 'Never mind', 'Say something nice', 'Is coffee bad for you'],
  screen: ['Open Discord', 'Close this window', 'Click on the first result', 'Go back a page', 'Show me the desktop', 'Look at my screen and tell me what is there', 'Press enter', 'Maximize Safari', 'Go to Fish Audio', 'Type my name in that box', 'Cierra esta ventana', 'Pause the video'],
  tools: ['How much money do I have', 'Did Leo write back', 'Email Sam the plan', 'Will it rain tomorrow', 'What is Tesla stock at', 'Move my meeting to Friday', 'Buy more paper towels', 'Who won the game last night', 'Save this as a note', 'What are my tasks today', 'What did I tell you about my sister', 'Cancel my gym membership'],
};
const warm = createLocalWarm();
let started = performance.now();
await warm.whenReady(MAC_QWEN_MODEL, { onLoading: (line) => console.log(line) });
console.log('ready after', Math.round(performance.now() - started), 'ms');
const times = [], wrong = [];
for (const [kind, lines] of Object.entries(asks)) for (const text of lines) {
  started = performance.now();
  const got = await liveReply({ model: { provider: 'local', model: MAC_QWEN_MODEL, local: true }, text, stream: streamOllama });
  times.push(performance.now() - started);
  if (got.kind !== kind) wrong.push(`${kind}: ${text} -> ${got.kind} ${got.reply ?? ''}`);
}
times.sort((a, b) => a - b);
const at = (p) => Math.round(times[Math.min(times.length - 1, Math.floor(times.length * p))]);
console.log(`${times.length - wrong.length}/${times.length} right, p50 ${at(0.5)} ms, p75 ${at(0.75)} ms, max ${at(1)} ms`);
for (const line of wrong) console.log(line);
