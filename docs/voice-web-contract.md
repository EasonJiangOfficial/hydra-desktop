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

| `voice.state` | Starts when | Ends when | `ms` | Existing ring look | Existing input to set | Sound |
|---|---|---|---|---|---|---|
| `asleep` | sleep word, Stop, or 5 quiet minutes | any wake | | asleep | `status: 'asleep'` | none |
| `woke` | clap, phrase, tap or shortcut while asleep | after its time | 600 | wake burst | `wokeAt: at` | wake chime, played by the Mac |
| `idle` | awake with nothing running | anything below | | waiting | `status: 'listening'`, `takeOpen: false` | none |
| `hearing` | the microphone take opens | the sentence ends | | listening, moved by `micLevel` | `status: 'listening'`, `takeOpen: true` | none |
| `thinking` | a request starts | first tool, first sound, end | | thinking | `status: 'thinking'`, thinking phase | the Mac's soft pending sound |
| `working` | a tool starts | the tool ends | | working | `status: 'thinking'`, tool phase | the spoken line that says what it is doing |
| `speaking` | first sound plays | last sound has played | | talking, moved by `outputLevel` | `status: 'speaking'` | Hydra's voice |
| `interrupted` | the person talks over the voice | after its time, then `hearing` | 400 | listening | same as `hearing` | the voice stops; no extra sound |
| `asking` | a yes or no is needed | it is answered or withdrawn | | needs | `needsYou: true` | the question, spoken |
| `done` | a request that did something ends well | after its time | 900 | done | `doneAt: at` | the spoken result; no extra sound |
| `failed` | a request ends with a reason | after its time | 1600 | error shake | `errorAt: at` | the spoken reason |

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
   table. In `components/agent/desktop.ts`, parse it with the exact state list and safe integers.
2. **Do not print the person's words.** `Live` in `components/agent/agent-card.tsx` shows `state.heard` under the orb.
   Remove that paragraph. Keep `heard` in the state: Chat still uses it. Keep an `aria-live` line with the state in
   words ("Listening", "Working") for screen readers.
3. **Phone: the logo must not open the keyboard. Done in the web code** (`claude/hydra-elevate` at 7737661c): holding or
   pulling the orb opens the panel without focus (`components/agent/use-chat-pull.ts`). Keep it that way. Check on a real phone; this was read from the code, not reproduced.

The rings orb and the cursor visual stay exactly as they are.

Nothing changes on the relay, in a table or in a permission.

## Settings the Mac app reads

- `liveModel` in the Mac app's own config: `''` (off, the default), `'gpt-realtime-2.1-mini'` or `'gpt-realtime-2.1'`. Set
  from the Mac with the menu action `livemodel:<name>`. The web app does not send it, because it spends money.
- Talk-over (`barge`) is on by default on a new install. A Mac where it is off stays off, whoever turned it off: Hydra
  says once that the switch is "Interrupt by talking" in the Listening settings. Only that switch changes it.
