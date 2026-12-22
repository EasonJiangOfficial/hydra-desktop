# Voice: what the Mac app sends and what the web app must do

The Mac app owns the voice state. The web orb and its sounds in the Mac app's window follow it. The one list of states is
`VOICE_STATES` in `showcase/tauri/sidecar/turnstate.mjs`; `src-tauri/src/hydra.rs` has the same list, and
`test/turnstate.test.mjs` fails if they differ. The web copy needs the same kind of test against `docs/voice-web-fixture.json`.

## New field: `voice`

Added to `HydraDesktopState` (docs/BRIDGE.md). It arrives through the existing `subscribe` and `snapshot`.

```ts
type VoiceState = 'asleep' | 'woke' | 'idle' | 'hearing' | 'thinking' | 'working' | 'speaking' | 'interrupted' | 'asking' | 'done' | 'failed';
voice?: { state: VoiceState; seq: number; at: number; ms?: number; error?: string; hearing?: true } | null;
```

- `seq` goes up by one per change and starts again at 1 when the Mac app restarts. Skip a snapshot only when both `seq`
  and `at` equal the last one applied. A lower `seq`, or the same `seq` with another `at`, means the Mac app restarted:
  accept it.
- `at` is `Date.now()` on the Mac.
- `ms` is there only for a short state (a flash). The Mac sends the next state itself when it ends; the web runs no timer.
- `error` is there only with `failed`: eight hex digits, FNV-1a (32 bit) over the UTF-8 bytes of the failure's line, trimmed.
  Work out the same over `state.error`; when they are equal it is the same failure and the orb shakes once.
  `Hydra could not send the mail.` gives `855d12db`. `errorId` in `turnstate.mjs` is the code to match.
- `hearing: true` is there only with `asking`, while the person is talking. It changes the level the rings follow and nothing else.
  Each change of it is a new `seq` with the same state.
- After a page reload the page's `voice-state` call (made by its first `subscribe`) is answered with the current `voice`. `at` is
  still the time that state began, so the skip rule and the ten-second rule for the wake burst both keep working.
- Absent, null (an older app) or a state not in the list (a newer app): keep the look the old fields give, `state`, `wake` and `woke`.
- It carries no words.
- The phone does not receive `voice`. It travels through `window.hydraDesktop`, which exists only in the Mac app's window,
  and nothing sends it over the relay. A phone or a normal browser has no `voice` (the "absent" case above): its orb keeps
  following that device's own chat, and work done on the Mac reaches it as messages in the shared thread.

## What the page shows

No look is added, removed or restyled. The page keeps two things apart: its own state, and what it hands the orb. They differ only
for `asking`. The ring draws "needs" only for the status `listening` or `asleep`, but the rest of the page must treat a waiting
question as busy, so the page state is `thinking` and the orb alone gets `listening`.

### The page's own state

`desktopState` and `phase` are the exact values to store in the controller. An open call and a muted voice change nothing here:
the Mac sends `hearing` for the whole time an open call waits for words, and a turn started while muted never gets to `speaking`.
A voice that was already on its way when Hydra was muted plays without sound, and the states follow it to its end.
"Either" means the row holds for both.

| `voice.state` | Call open | Muted | Deafened | `desktopState` | Phase | Visible word | Live line |
|---|---|---|---|---|---|---|---|
| `asleep` | either | either | no | asleep | idle | Asleep | Asleep |
| `woke` | either | either | no | listening | idle | Listening | Awake |
| `idle` | either | either | no | listening | idle | Listening | Listening |
| `hearing` | either | either | no | listening | idle | Listening | Listening |
| `thinking` | either | either | no | thinking | thinking | (a thinking word) | Thinking |
| `working` | either | either | no | thinking | checking | (a thinking word) | Working |
| `speaking` | either | either | no | speaking | speaking | Speaking | Speaking |
| `interrupted` | either | either | no | listening | idle | Listening | Listening |
| `asking` | either | either | no | thinking | idle | Waiting for you | Waiting for you |
| `asking` + `hearing` | either | either | no | thinking | idle | Waiting for you | Waiting for you |
| `done` | either | either | no | listening | idle | Listening | Done |
| `failed` | either | either | no | listening | idle | Listening | That didn't work |
| `asleep` | either | either | yes | asleep | idle | Asleep | Asleep |
| `woke` | either | either | yes | listening | idle | Deafened | Deafened |
| `idle` | either | either | yes | listening | idle | Deafened | Deafened |
| `hearing` | either | either | yes | listening | idle | Deafened | Deafened |
| `thinking` | either | either | yes | thinking | thinking | (a thinking word) | Thinking |
| `working` | either | either | yes | thinking | checking | (a thinking word) | Working |
| `speaking` | either | either | yes | speaking | speaking | Speaking | Speaking |
| `interrupted` | either | either | yes | listening | idle | Deafened | Deafened |
| `asking` | either | either | yes | thinking | idle | Waiting for you | Waiting for you |
| `asking` + `hearing` | either | either | yes | thinking | idle | Waiting for you | Waiting for you |
| `done` | either | either | yes | listening | idle | Deafened | Deafened |
| `failed` | either | either | yes | listening | idle | Deafened | Deafened |

- **Visible word** is today's: `statusWord` for `asleep`, `listening` and `speaking`, and the changing Hydra word for `thinking`. While
  `wake` is `'phrase'`, "Listening" reads Say “Hey Hydra” as today, in the word and in the live line of `idle`. Only `asking` is new:
  it says "Waiting for you" in the card, the pill and the panel, and no Hydra word runs.
- **From `desktopState` follow, with today's code unchanged:** Stop shows for `thinking` and `speaking`; approvals are fetched, a closed
  panel opens for a new one, and the home phrases hide for `thinking` and `speaking` (while Hydra speaks, its words stand there instead); retry and message deletion are off for `thinking` and
  `speaking`. So `asking` has Stop, fetches approvals, opens the panel, and allows neither retry nor deletion.
- **Which one wins.** The Mac's state wins while it is `thinking`, `working`, `speaking` or `asking`. In every other state
  (`asleep`, `woke`, `idle`, `hearing`, `interrupted`, `done`, `failed`) a typed chat running in the page (`turning`, or its reply
  being spoken by the page) wins and shows as it does today, so its Stop stays while a call is open.
- **Deafened** (`deafened: true`) keeps today's look and today's word: the plain waiting ring and "Deafened" where the page would say
  "Listening", no wake burst, no microphone level. Work, speech and questions show as usual.

### What the orb gets

| `voice.state` | Deafened | `status` | `takeOpen` | `needsYou` | Ring look | Level |
|---|---|---|---|---|---|---|
| `asleep` | no | asleep | no | no | asleep | none |
| `woke` | no | listening | no | no | waiting | `micLevel` |
| `idle` | no | listening | no | no | waiting | `micLevel` |
| `hearing` | no | listening | yes | no | listening | `micLevel` |
| `thinking` | no | thinking | no | no | thinking | none |
| `working` | no | thinking | no | no | working | none |
| `speaking` | no | speaking | no | no | talking | `outputLevel` |
| `interrupted` | no | listening | yes | no | listening | `micLevel` |
| `asking` | no | listening | no | yes | needs | `outputLevel` |
| `asking` + `hearing` | no | listening | no | yes | needs | `micLevel` |
| `done` | no | listening | no | no | waiting | `micLevel` |
| `failed` | no | listening | no | no | waiting | `micLevel` |
| `asleep` | yes | asleep | no | no | asleep | none |
| `woke` | yes | listening | no | no | waiting | none |
| `idle` | yes | listening | no | no | waiting | none |
| `hearing` | yes | listening | no | no | waiting | none |
| `thinking` | yes | thinking | no | no | thinking | none |
| `working` | yes | thinking | no | no | working | none |
| `speaking` | yes | speaking | no | no | talking | `outputLevel` |
| `interrupted` | yes | listening | no | no | waiting | none |
| `asking` | yes | listening | no | yes | needs | `outputLevel` |
| `asking` + `hearing` | yes | listening | no | yes | needs | none |
| `done` | yes | listening | no | no | waiting | none |
| `failed` | yes | listening | no | no | waiting | none |

- `phase` is the one from the first table. Set all of them on every change. The ring look is what `ringStateOf` in
  `src/components/agent/rings/engine.ts` returns for them.
- After a tool the ring stays on working through `thinking` until Hydra speaks, listens or asks: that is the web's own latch, keep it.
- **Wake burst.** `woke` sets `wokeAt` to `at`, under today's rules (not deafened, not older than ten seconds, never in the future);
  `asleep` clears it. The old `woke` field is ignored whenever `voice` is present. The Mac still sends it, for older pages. One wake, one burst.
- **Done.** `done` sets `doneAt` to `at`. The page's own `doneAt` (a fresh activity row in `refresh`) stays exactly as today for a chat typed in the
  page. It is left out only in the three refreshes that work on the Mac starts: the two in `onSnapshot` and the approval poll. Those still
  add their rows to `activitySeen`, so a later refresh does not take them for new.
- **Failed.** The orb shakes at `at`. The page keeps the id of the last failure it shook for, `voice.error` or the id of `state.error`,
  whichever came first, and does not shake for the same id again. It forgets the id at the next `heard` or the next request, whichever is
  first: a new non-empty `heard`, `voice.state` `hearing` or `thinking`, or a chat sent from the page. On a Mac the `heard` field is always
  null (the Mac prints no words), so there it is `hearing` that ends it.

### One live region

The live line is a new, visually hidden `<p aria-live="polite" data-testid="agent-voice-line">`, there only while `voice` is. Change
its text only when it differs. While it is there nothing else announces the voice: the state word (`status-word.tsx:28`, `role="status"`, which is
live by itself) gets `aria-live="off"`, and `Live` in `agent-card.tsx:32` loses its `aria-live`, because Hydra says that reply aloud.
Without `voice` both stay as today. A Mac issue or "Connecting…" is not a voice state: while one shows, the state word is live and the line is empty.

## When each state comes and goes

| `voice.state` | Starts when | Ends when | `ms` | Sound |
|---|---|---|---|---|
| `asleep` | sleep word, Stop, or 5 quiet minutes | any wake | | none |
| `woke` | clap, phrase, tap or shortcut while asleep | after its time | 600 | wake chime, played by the Mac |
| `idle` | awake with nothing running | anything below | | none |
| `hearing` | the microphone take opens | the sentence ends | | none |
| `thinking` | a request starts | first tool, first sound, or the end; when the end comes before the voice, once it plays or is known not to come | | the Mac's soft pending sound |
| `working` | a tool starts | the tool ends | | the spoken line that says what it is doing |
| `speaking` | first sound plays | last sound has played | | Hydra's voice |
| `interrupted` | the person talks over the voice | after its time, then `hearing` | 400 | the voice stops; no extra sound |
| `asking` | a yes or no is needed, also while the question is being spoken | it is answered or withdrawn | | the question, spoken |
| `done` | a request that did something ends well | after its time | 900 | the spoken result; no extra sound |
| `failed` | a request ends with a reason | after its time | 1600 | the spoken reason |

When two apply, the first in this order wins: asleep, asking, hearing, speaking, working, thinking, idle. `woke` and
`interrupted` also show over `hearing`, never over `asking`: talking over the question only adds `hearing: true`. `done` and `failed` wait until the voice has finished and show only over `idle`.

An answer that only talked ends in `idle`, not `done`.

### Endings that get lost

| What went wrong | Limit | What the Mac does |
|---|---|---|
| The microphone take never reports back | 65 s from its start or first words | back to what was running |
| An open call with nobody talking | no limit | stays `hearing`; the next words need no wake word |
| The voice stays held after the person stopped talking | 4 s | the voice goes on |
| The last sound never reports back | 12 s after it should have ended | `idle`, or what is still running |
| A finished request's voice never comes and never reports back | 45 s after the request, or after its last sound | `thinking` ends |
| The Mac slept during a turn | a clock jump over 30 s | the turn ends and says so |
| The voice helper died | when the new one is ready | `hearing` ends; a held voice and a voice still to come go on |
| The app crashed or restarted itself during a request | told once, if under 10 minutes old | says the request was cut off; "I was restarted before I finished your last request." It repeats the request only when nothing in it could be part of a number, code or password; otherwise no word of it is saved on disk or said. Quitting Hydra on purpose says nothing |

`docs/VoiceState.tla` is the checked model.

### Fixture

`docs/voice-web-fixture.json` is the shared test data. Copy the file as it is and test the web code against it; do not retype it.

- `cases`: one per table row. Give the page `voice` and `deafened`, once for each value of `muted`, and compare `want`: `desktopState`, `phase`, what the orb
  gets (`orbStatus`, `takeOpen`, `needsYou`), the `ring` it draws, the `level` it follows, the visible `word`, the live `line`, and whether Stop shows
  (`stop`), approvals are fetched, home phrases show, retry and `delete` are allowed.
- `replay`: snapshots in order, with the `ring` after each. Every state, the working latch, `hearing` going on and off during a question, both kinds of
  restart, a reload and a state from a newer app.
- `errorIds`: failure lines and their ids.

`test/turnstate.test.mjs` here checks the tables above against `cases`, and runs both lists through the web's real functions.

## Changes for the web app

1. **Follow `voice`.** Parse it in `components/agent/desktop.ts` with the exact state list, safe integers, and `hearing` only as `true` with `asking`. In
   `components/agent/controller.ts`, `onSnapshot` takes `desktopState` from the first table instead of `state`. While `voice` is there it is the only
   source, and these places set the same things another way today:
   - `syncOrbSignals` works out `takeOpen` from `desktopState`; with `voice` it comes from the second table.
   - `phaseOf` never returns `'checking'` for Mac work and returns `'thinking'` for any busy Mac; with `voice` the phase comes from the first table.
   - `sync` lets a typed chat win over a Mac that is thinking; see "Which one wins".
   - `level` gives 0 for `thinking`; for `asking` it is `outputLevel`, or `micLevel` while `hearing`.
   - `Orb` in `agent-card.tsx:161` gets `status` straight from `state.status`, `needsYou` from `state.confirm`, and `getErrorAt` from `state.error` alone. It takes
     the second table's `status` and `needsYou` (or a `state.confirm`, as today), and the failure rule above.
   - `useHydraWord(state.status === "thinking")` in `agent-card.tsx:356` and `orb-pill.tsx:45` must not run for `asking`.
   - `refresh` sets `doneAt`, and `onSnapshot` sets `wokeAt` from the old `woke`; see "Done" and "Wake burst".
2. **Do not print the person's words.** `Live` in `components/agent/agent-card.tsx` shows `state.heard` under the orb.
   Remove that paragraph, with or without `voice`. Keep `heard` in the state: Chat still uses it.
3. **Two tests change**, because they expect those words in the card:
   - `e2e/desktop-bridge.spec.ts:75` expects `agent-heard` to read "Open planning". It should push `voice: { state: "speaking", seq: 1, at: Date.now() }` with the same
     message, and expect `agent-heard` to have count 0, `agent-reply` to contain "Opening Planning." and `agent-voice-line` to read "Speaking".
   - `e2e/agent.spec.ts:479` expects `agent-heard` to read "What did I spend on food this week?". It should expect count 0, and keep the next line, `agent-reply` with
     "You spent $212 on food this week.". Its preset has no `voice`, so it should also expect `agent-voice-line` to have count 0: this is the older-app case.
4. **Phone: the logo must not open the keyboard. Done in the web code** (`claude/hydra-elevate` at 7737661c): holding or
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
- A social security number as 3-2-4, or over up to three turns after its label. Without a label: nine digits with nothing else in the sentence, or cut 3-2-4 over the turns.

Amounts, dates, times, ranges, counts and phone numbers are not held, and are never joined with another sentence's.

## Settings the Mac app reads

- `liveModel` in the Mac app's own config: `''` (off, the default), `'gpt-realtime-2.1-mini'` or `'gpt-realtime-2.1'`. Set
  from the Mac with the menu action `livemodel:<name>`. The web app does not send it, because it spends money.
- Talk-over (`barge`) is on by default on a new install. A Mac where it is off stays off, whoever turned it off: Hydra
  says once that the switch is "Interrupt by talking" in the Listening settings. Only that switch changes it.
