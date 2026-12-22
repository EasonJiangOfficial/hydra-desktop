# Voice: what the Mac app sends and what the web app must do

The Mac app owns the voice state. The web orb and its sounds in the Mac app's window follow it. The one list of states is
`VOICE_STATES` in `showcase/tauri/sidecar/turnstate.mjs`; `src-tauri/src/hydra.rs` has the same list, and
`test/turnstate.test.mjs` fails if they differ. The web copy needs the same kind of test against the fixture below.

## New field: `voice`

Added to `HydraDesktopState` (docs/BRIDGE.md). It arrives through the existing `subscribe` and `snapshot`.

```ts
type VoiceState = 'asleep' | 'woke' | 'idle' | 'hearing' | 'thinking' | 'working' | 'speaking' | 'interrupted' | 'asking' | 'done' | 'failed';
voice?: { state: VoiceState; seq: number; at: number; ms?: number; error?: string } | null;
```

- `seq` goes up by one per change and starts again at 1 when the Mac app restarts. Skip a snapshot only when both `seq`
  and `at` equal the last one applied. A lower `seq`, or the same `seq` with another `at`, means the Mac app restarted:
  accept it.
- `at` is `Date.now()` on the Mac.
- `ms` is there only for a short state (a flash). The Mac sends the next state itself when it ends; the web runs no timer.
- `error` is there only with `failed`: eight hex digits, FNV-1a (32 bit) over the UTF-8 bytes of the failure's line, trimmed.
  Work out the same over `state.error`; when they are equal it is the same failure and the orb shakes once.
  `Hydra could not send the mail.` gives `855d12db`. `errorId` in `turnstate.mjs` is the code to match.
- Absent, null (an older app) or a state not in the list (a newer app): keep the look the old fields give, `state`, `wake` and `woke`.
- It carries no words.
- The phone does not receive `voice`. It travels through `window.hydraDesktop`, which exists only in the Mac app's window,
  and nothing sends it over the relay. A phone or a normal browser has no `voice` (the "absent" case above): its orb keeps
  following that device's own chat, and work done on the Mac reaches it as messages in the shared thread.

## What the page shows

No look is added, removed or restyled. The ring look is what `ringStateOf` in `src/components/agent/rings/engine.ts` returns for
`status`, `phase`, `takeOpen` and `needsYou`. Set all four on every change.

| `voice.state` | Ring look | `state.status` | Phase | `takeOpen` | `needsYou` | Level comes from | Screen-reader words | Chat counts it as running | Approvals fetched | Home phrases | And |
|---|---|---|---|---|---|---|---|---|---|---|---|
| `asleep` | asleep | asleep | idle | no | no | none | Asleep | no | no | shown | |
| `woke` | waiting | listening | idle | no | no | `micLevel` | Awake | no | no | shown | `wokeAt: at` (the wake burst) |
| `idle` | waiting | listening | idle | no | no | `micLevel` | Ready | no | no | shown | |
| `hearing` | listening | listening | idle | yes | no | `micLevel` | Listening | no | no | shown | |
| `thinking` | thinking | thinking | thinking | no | no | none | Thinking | yes | yes | hidden | |
| `working` | working | thinking | checking | no | no | none | Working | yes | yes | hidden | |
| `speaking` | talking | speaking | speaking | no | no | `outputLevel` | Speaking | yes | no | shown | |
| `interrupted` | listening | listening | idle | yes | no | `micLevel` | Listening | no | no | shown | |
| `asking` | needs | listening | idle | no | yes | `outputLevel` while it is over 0, else `micLevel` | Waiting for your yes or no | yes | yes | hidden | |
| `done` | waiting | listening | idle | no | no | `micLevel` | Done | no | no | shown | `doneAt: at` (the done look) |
| `failed` | waiting | listening | idle | no | no | `micLevel` | That didn't work | no | no | shown | `getErrorAt` returns `at` (the shake), unless `error` matches a `state.error` already shaken |

- **Which one wins.** The Mac's state wins whenever it is not `idle` or `asleep`. While it is `idle` or `asleep`, a typed chat
  running in the page (`turning`, or its reply being spoken by the page) wins and shows as it does today.
- **Deafened** (`deafened: true`): with `asleep`, `woke`, `idle`, `hearing` or `interrupted` use the `asleep` row with the words
  "Microphone off", and play no wake burst. The other states keep their row, with no microphone level.
- **The ring needs "listening" to ask.** It shows "needs" only with `status: 'listening'` or `'asleep'`, never while the status is
  still `'thinking'` or `'speaking'`. That is why Chat cannot tell from the status alone that `asking` is running.
- After a tool the ring stays on working through `thinking` until Hydra speaks or listens: that is the web's own latch, keep it.
- The words go in one `aria-live="polite"` line, changed only when they differ from what it says.

## When each state comes and goes

| `voice.state` | Starts when | Ends when | `ms` | Sound |
|---|---|---|---|---|
| `asleep` | sleep word, Stop, or 5 quiet minutes | any wake | | none |
| `woke` | clap, phrase, tap or shortcut while asleep | after its time | 600 | wake chime, played by the Mac |
| `idle` | awake with nothing running | anything below | | none |
| `hearing` | the microphone take opens | the sentence ends | | none |
| `thinking` | a request starts | first tool, first sound, end | | the Mac's soft pending sound |
| `working` | a tool starts | the tool ends | | the spoken line that says what it is doing |
| `speaking` | first sound plays | last sound has played | | Hydra's voice |
| `interrupted` | the person talks over the voice | after its time, then `hearing` | 400 | the voice stops; no extra sound |
| `asking` | a yes or no is needed, also while the question is being spoken | it is answered or withdrawn | | the question, spoken |
| `done` | a request that did something ends well | after its time | 900 | the spoken result; no extra sound |
| `failed` | a request ends with a reason | after its time | 1600 | the spoken reason |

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

Every state, the working latch, both kinds of restart and a state from a newer app. `ring` is what the orb shows after that
snapshot. The web parser test replays it in order, and so does `test/turnstate.test.mjs` here, with the web's real `ringStateOf`.

```json
[
  {"voice": {"state": "woke", "seq": 1, "at": 1766300000000, "ms": 600}, "ring": "waiting"},
  {"voice": {"state": "hearing", "seq": 2, "at": 1766300000600}, "ring": "listening"},
  {"voice": {"state": "thinking", "seq": 3, "at": 1766300002100}, "ring": "thinking"},
  {"voice": {"state": "working", "seq": 4, "at": 1766300002700}, "ring": "working"},
  {"voice": {"state": "thinking", "seq": 5, "at": 1766300003000}, "ring": "working", "why": "the web keeps its working look until Hydra speaks or listens"},
  {"voice": {"state": "asking", "seq": 6, "at": 1766300003400}, "ring": "needs"},
  {"voice": {"state": "working", "seq": 7, "at": 1766300005000}, "ring": "working"},
  {"voice": {"state": "speaking", "seq": 8, "at": 1766300006200}, "ring": "talking"},
  {"voice": {"state": "interrupted", "seq": 9, "at": 1766300007000, "ms": 400}, "ring": "listening"},
  {"voice": {"state": "hearing", "seq": 10, "at": 1766300007400}, "ring": "listening"},
  {"voice": {"state": "thinking", "seq": 11, "at": 1766300009000}, "ring": "thinking"},
  {"voice": {"state": "speaking", "seq": 12, "at": 1766300009900}, "ring": "talking"},
  {"voice": {"state": "done", "seq": 13, "at": 1766300011000, "ms": 900}, "ring": "waiting"},
  {"voice": {"state": "idle", "seq": 14, "at": 1766300011900}, "ring": "waiting"},
  {"voice": {"state": "thinking", "seq": 15, "at": 1766300020000}, "ring": "thinking"},
  {"voice": {"state": "failed", "seq": 16, "at": 1766300022000, "ms": 1600, "error": "855d12db"}, "ring": "waiting"},
  {"voice": {"state": "idle", "seq": 17, "at": 1766300023600}, "ring": "waiting"},
  {"voice": {"state": "asleep", "seq": 18, "at": 1766300090000}, "ring": "asleep"},
  {"voice": {"state": "hearing", "seq": 1, "at": 1766300100000}, "ring": "listening", "why": "the Mac app restarted: a lower seq"},
  {"voice": {"state": "idle", "seq": 1, "at": 1766300200000}, "ring": "waiting", "why": "it restarted again: the same seq, another at"},
  {"state": "Thinking", "voice": {"state": "dancing", "seq": 2, "at": 1766300201000}, "ring": "thinking", "why": "a state this page does not know: the old fields decide"},
  {"voice": {"state": "idle", "seq": 3, "at": 1766300202000}, "ring": "waiting"}
]
```

## Changes for the web app

1. **Follow `voice`.** In `components/agent/controller.ts`, where the desktop snapshot is merged, map `voice` as in the
   table. In `components/agent/desktop.ts`, parse it with the exact state list and safe integers. While `voice` is there it
   is the only source of these values, and eight places in today's code set them another way:
   - `syncOrbSignals` recomputes `takeOpen` from `desktopState` after every change, so it overwrites the table's value.
     With `voice` it takes `takeOpen` from the table.
   - `phaseOf` returns only idle, thinking or speaking for work the Mac runs, never `'checking'`. With `voice` the phase
     comes from the table, so a tool on the Mac shows as working.
   - The orb gets no `errorAt`: `agent-card.tsx` gives it `getErrorAt`, the time `state.error` last changed. For `failed`,
     `getErrorAt` returns `voice.at`, and a `state.error` whose id is `voice.error` does not shake it again, whichever came first.
   - `needsYou` is `!!state.confirm`. It becomes `!!state.confirm || voice.state === 'asking'`, with the row's status.
   - `poll` runs only while `desktopState` is `'thinking'`, so nothing is fetched while Hydra waits for a yes. With `voice` it follows
     the "Approvals fetched" column.
   - `running` in `agent-panel.tsx` (the Stop button) is `thinking` or `speaking`; it also counts `voice.state === 'asking'`.
     `shown` in `home-stage.tsx` hides the phrases only for `thinking`; it also hides them for `asking`.
   - `level` reads the microphone whenever the status is `listening`. For `asking` it reads `outputLevel` first, as in the table.
   - `refresh` sets its own `doneAt` when a fresh activity row arrives. With `voice` it does not, or "done" shows twice.
2. **Do not print the person's words.** `Live` in `components/agent/agent-card.tsx` shows `state.heard` under the orb.
   Remove that paragraph. Keep `heard` in the state: Chat still uses it. The `aria-live` line says the words in the table.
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
