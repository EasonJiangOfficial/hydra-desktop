// A stand-in worker for test/approve-everything.test.mjs: asks each question in FAKE_ASKS with exactly the marks given there.
import fs from 'node:fs';
const waiting = new Map(), got = {};
process.on('message', async (m) => {
  if (m?.t === 'reply') return void waiting.get(m.id)?.(m.value ?? null);
  if (m?.t !== 'start') return;
  for (const [id, marks] of Object.entries(JSON.parse(process.env.FAKE_ASKS))) got[id] = await new Promise((done) => { waiting.set(id, done); process.send({ t: 'ask', id, question: id, always: true, ...marks }); });
  fs.writeFileSync(process.env.FAKE_LOG3, JSON.stringify(got));
  process.send({ t: 'finish', result: { outcome: 'Asked.', report: '', files: [] } });
  process.send({ t: 'end', ok: true }, () => process.exit(0));
});
process.send({ t: 'beat' });
