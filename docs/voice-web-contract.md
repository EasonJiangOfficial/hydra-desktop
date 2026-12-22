# Voice: what the Mac app sends and what the web app must do

The Mac app owns the voice state. The web orb and its sounds in the Mac app's window follow it. The one list of states is
`VOICE_STATES` in `showcase/tauri/sidecar/turnstate.mjs`; `src-tauri/src/hydra.rs` has the same list, and
`test/turnstate.test.mjs` fails if they differ. The web copy needs the same kind of test against the fixture below.

## New field: `voice`

Added to `HydraDesktopState` (docs/BRIDGE.md). It arrives through the existing `subscribe` and `snapshot`.

```ts
type VoiceState = 'asleep' | 'woke' | 'idle' | 'hearing' | 'thinking' | 'working' | 'speaking' | 'interrupted' | 'asking' | 'done' | 'failed';
voice?: { state: VoiceState; seq: number; at: number; ms?: number } | null;
```

- `seq` goes up by one per change and starts again at 1 when the Mac app restarts. Skip a snapshot only when both `seq`
  and `at` equal the last one applied. A lower `seq`, or the same `seq` with another `at`, means the Mac app restarted:
  accept it.
- `at` is `Date.now()` on the Mac.
- `ms` is there only for a short state (a flash). The Mac sends the next state itself when it ends; the web runs no timer.
- Absent or null (an older app): keep using `state`, `wake`, `woke` as today. An unknown state is ignored.
- It carries no words.
- The phone does not receive `voice`. It travels through `window.hydraDesktop`, which exists only in the Mac app's window,
  and nothing sends it over the relay. A phone or a normal browser has no `voice` (the "absent" case above): its orb keeps
  following that device's own chat, and work done on the Mac reaches it as messages in the shared thread.

## States

No look is added, removed or restyled. Each state picks one of the looks the rings already have in
`src/components/agent/rings/engine.ts`.

| `voice.state` | Starts when | Ends when | `ms` | Ring state | Set exactly this | And | Sound |
|---|---|---|---|---|---|---|---|
| `asleep` | sleep word, Stop, or 5 quiet minutes | any wake | | asleep | `{"status":"asleep","phase":"idle","takeOpen":false,"needsYou":false}` | | none |
| `woke` | clap, phrase, tap or shortcut while asleep | after its time | 600 | waiting | `{"status":"listening","phase":"idle","takeOpen":false,"needsYou":false}` | `wokeAt: at` (the wake burst) | wake chime, played by the Mac |
| `idle` | awake with nothing running | anything below | | waiting | `{"status":"listening","phase":"idle","takeOpen":false,"needsYou":false}` | | none |
| `hearing` | the microphone take opens | the sentence ends | | listening | `{"status":"listening","phase":"idle","takeOpen":true,"needsYou":false}` | level from `micLevel` | none |
| `thinking` | a request starts | first tool, first sound, end | | thinking | `{"status":"thinking","phase":"thinking","takeOpen":false,"needsYou":false}` | | the Mac's soft pending sound |
| `working` | a tool starts | the tool ends | | working | `{"status":"thinking","phase":"checking","takeOpen":false,"needsYou":false}` | | the spoken line that says what it is doing |
| `speaking` | first sound plays | last sound has played | | talking | `{"status":"speaking","phase":"speaking","takeOpen":false,"needsYou":false}` | level from `outputLevel` | Hydra's voice |
| `interrupted` | the person talks over the voice | after its time, then `hearing` | 400 | listening | `{"status":"listening","phase":"idle","takeOpen":true,"needsYou":false}` | | the voice stops; no extra sound |
| `asking` | a yes or no is needed | it is answered or withdrawn | | needs | `{"status":"listening","phase":"idle","takeOpen":false,"needsYou":true}` | also while the question is being spoken | the question, spoken |
| `done` | a request that did something ends well | after its time | 900 | waiting | `{"status":"listening","phase":"idle","takeOpen":false,"needsYou":false}` | `doneAt: at` (the done look) | the spoken result; no extra sound |
| `failed` | a request ends with a reason | after its time | 1600 | waiting | `{"status":"listening","phase":"idle","takeOpen":false,"needsYou":false}` | an error time of `at` (the shake) | the spoken reason |

Ring state is what `ringStateOf` in `rings/engine.ts` returns for that input. Set all four values on every change: the ring
shows "needs" only with `status: 'listening'` or `'asleep'`, never while the status is still `'thinking'` or `'speaking'`.
After a tool the ring stays on working through `thinking` until Hydra speaks or listens: that is the web's own latch, keep it.

When two apply, the first in this order wins: asleep, hearing, asking, speaking, working, thinking, idle. `woke` and
`interrupted` also show over `hearing`. `done` and `failed` wait until the voice has finished and show only over `idle`.

An answer that only talked ends in `idle`, not `done`.

### Endings that get lost

| What went wrong | Limit | What the Mac does |
|---|---|---|
| The microphone take never reports back | 65 s from its start or first words | back to what was running |
| An open call with nobody talking | no limit | stays `hearing`; the next words need no wake word |
| The voice stays held after the person stopped talking | 4 s | the voice goes on |
| The last sound never reports back | 12 s after it should have ended | `idle`, or what is still running |
| The Mac slept during a turn | a clock jump over 30 s | the turn ends and says so |
| The voice helper died | when the new one is ready | `hearing` ends; a held voice goes on |
| The app crashed or restarted itself during a request | told once, if under 10 minutes old | says the request was cut off; "I was restarted before I finished your last request." It repeats the request only when nothing in it could be part of a number, code or password; otherwise no word of it is saved on disk or said. Quitting Hydra on purpose says nothing |

`docs/VoiceState.tla` is the checked model.

### Fixture

One spoken request that uses one tool and is talked over at the end. The web parser test replays it.

```json
[
  { "voice": { "state": "woke", "seq": 1, "at": 1766300000000, "ms": 600 } },
  { "voice": { "state": "hearing", "seq": 2, "at": 1766300000600 } },
  { "voice": { "state": "thinking", "seq": 3, "at": 1766300002100 } },
  { "voice": { "state": "working", "seq": 4, "at": 1766300002700 } },
  { "voice": { "state": "speaking", "seq": 5, "at": 1766300003200 } },
  { "voice": { "state": "interrupted", "seq": 6, "at": 1766300004000, "ms": 400 } },
  { "voice": { "state": "hearing", "seq": 7, "at": 1766300004400 } }
]
```

## Changes for the web app

1. **Follow `voice`.** In `components/agent/controller.ts`, where the desktop snapshot is merged, map `voice` as in the
   table. In `components/agent/desktop.ts`, parse it with the exact state list and safe integers. While `voice` is there it
   is the only source of these values, and five places in today's code set them another way:
   - `syncOrbSignals` recomputes `takeOpen` from `desktopState` after every change, so it overwrites the table's value.
     With `voice` it takes `takeOpen` from the table.
   - `phaseOf` returns only idle, thinking or speaking for work the Mac runs, never `'checking'`. With `voice` the phase
     comes from the table, so a tool on the Mac shows as working.
   - The orb gets no `errorAt`: `agent-card.tsx` gives it `getErrorAt`, the time `state.error` last changed. For `failed`,
     `getErrorAt` returns `voice.at`, and the same failure arriving as `state.error` does not shake it again.
   - `needsYou` is `!!state.confirm`. It becomes `!!state.confirm || voice.state === 'asking'`, with the row's status.
   - `refresh` sets its own `doneAt` when a fresh activity row arrives. With `voice` it does not, or "done" shows twice.
2. **Do not print the person's words.** `Live` in `components/agent/agent-card.tsx` shows `state.heard` under the orb.
   Remove that paragraph. Keep `heard` in the state: Chat still uses it. Keep an `aria-live` line with the state in
   words ("Listening", "Working") for screen readers.
3. **Phone: the logo must not open the keyboard. Done in the web code** (`claude/hydra-elevate` at 7737661c): holding or
   pulling the orb opens the panel without focus (`components/agent/use-chat-pull.ts`). Keep it that way. Check on a real phone; this was read from the code, not reproduced.

The rings orb and the cursor visual stay exactly as they are.

Nothing changes on the relay, in a table or in a permission.

## What stays on the Mac

Card numbers, codes, PINs, passwords and social security numbers said aloud are kept from the cloud model by a check on the
words (`sidecar/leaves-mac.mjs`). It is a net for slips, not a vault: a secret said in a way the check does not know goes through. What it holds:

- A card number of 13 to 19 digits that passes the card checksum, in one go or over turns that say nothing but the number, cut where a
  card is cut (4-4-4-4 or 4-6-5) or with eight digits together.
- A number in the same sentence as a card, account, PIN, security code, one-time code or social security label, or in the next turn when
  the sentence gives it ("my pin is", "here's my card"). A question or a complaint ("where is my card") opens nothing.
- Six digits in one unbroken run with nothing that says what they count. A date is not one.
- A password after its label, in the same sentence or the next short turn, spelled out or not.
- A social security number as 3-2-4, or over up to three turns after its label.

Amounts, dates, times, ranges, counts and phone numbers are not held, and are never joined with another sentence's.

## Settings the Mac app reads

- `liveModel` in the Mac app's own config: `''` (off, the default), `'gpt-realtime-2.1-mini'` or `'gpt-realtime-2.1'`. Set
  from the Mac with the menu action `livemodel:<name>`. The web app does not send it, because it spends money.
- Talk-over (`barge`) is on by default on a new install. A Mac where it is off stays off, whoever turned it off: Hydra
  says once that the switch is "Interrupt by talking" in the Listening settings. Only that switch changes it.
