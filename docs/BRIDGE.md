# window.hydraDesktop

Hydra Desktop's main window loads the Hydra web app. On Hydra's own origin (https://hydra-olive-one.vercel.app) the
app adds one object, so the web sidebar orb (Hydra PLAN U13) can mirror and drive the native Hydra Agent, and the window's Set up this Mac
screen can pair the Mac, sign in with Claude and ask for macOS permissions (version 3, W3 bridge v3). The page gets no other
access to the app: every Tauri command is refused from this window.

A Mac pairing change retires the running voice helper and drops any queued output from it. The shell acknowledges the
reset even during onboarding. If voice was enabled, the shell starts a fresh helper with empty recognition and audio
buffers. Older bundled helpers without take IDs can publish a transcript only after their replacement reports a new
listening state. An unchanged pairing keeps the existing helper.

```ts
type Perm = 'granted' | 'denied' | 'not_determined';
type UiAction = { kind: 'navigate'; href: string; soft?: true } | { kind: 'openPanel'; param: string; value: string }
  | { kind: 'setScope'; scope: string } | { kind: 'highlight'; selector: string } | { kind: 'refresh' };
type LocalModel = { id: string; name: string; selected: boolean; state: 'ready' | 'waking' | 'off' };
interface HydraDesktopState {
  state: 'Asleep' | 'Listening' | 'Thinking' | 'Speaking';
  wake: 'phrase' | 'off'; // version 3, added: 'phrase' while awake and idle, when only the key phrase listens (say
                          // "Hey Hydra" first; nothing else is answered); 'off' otherwise. A real take is
                          // state 'Listening' with wake 'off'. Absent from an older app: treat as 'off'.
  micLevel: number;    // 0..1, the owner's microphone while he talks (0 otherwise)
  outputLevel: number; // 0..1, Hydra's voice while it speaks (0 otherwise)
  contextRevision?: number; // the local voice session's context or fold changed
  detached: boolean;   // version 2: true when the orb floats on the desktop instead of living in this window
  muted: boolean;      // version 3: Hydra's voice is silent (replies still stream as text)
  paused?: boolean;    // legacy voice control; current builds leave it false
  deafened?: boolean;  // microphone input is off, including background wake, even across launches
  stopRevision?: number; // native Stop event. Current page stops its own live Chat request once per new value
  reply: { id: string; text: string; final: boolean } | null; // version 3: the reply being written and spoken (null once the owner talks again)
  heard: { text: string; final: boolean } | null;              // version 3: the owner's words as recognised
  chatSpeech?: {
    id: number;
    playing?: boolean;
    interrupted?: true;
    interruptedAt?: number;
    approvalScope?: string | null;
    heard?: { take: string; text: string };
    unavailable?: true;
  } | null;
  voice?: { state: string; seq: number; at: number; ms?: number; error?: string; hearing?: true } | null; // the voice state, one of eleven, with its
                       // events and timings in docs/voice-web-contract.md. Carries no words. Absent from an older app.
  localModel?: LocalModel | null; // This Mac's own model, see below. Absent or null until the Mac has said, and always from an older app
  ui: (UiAction & { at: number }) | null;                       // version 3: the Mac agent moves the window (check isSafePath)
  bands?: number[];    // version 3, added (W5): 24 values 0..1, Hydra's voice while it speaks, the mic while a take
                       // listens, at most 30 a second; all 0 when it stops. Absent from an older app.
  woke?: { at: number; from: 'clap' | 'phrase' }; // build 4, added: Hydra just woke to a double clap or the key phrase
                       // (at: Date.now() on the Mac). The snapshot keeps the last one, so play the wake burst once per
                       // new `at` (and skip one older than ~10 s on the first snapshot). Never sent for a web, orb or
                       // panel wake. Absent from an older app.
}
type OrbDockAnchor = { screenX: number; screenY: number; offsetX: number; offsetY: number; width: number; height: number; dpr: number };
interface HydraDesktop {
  version: 3;
  readonly desktopSettings?: boolean; // available on Mac builds with the bundled This Mac sheet
  readonly state: HydraDesktopState['state'];
  readonly micLevel: number;
  readonly outputLevel: number;
  readonly detached: boolean;
  snapshot(): HydraDesktopState;
  subscribe(fn: (s: HydraDesktopState) => void): () => void; // called at once, then on every change
  nativeContext?(): Promise<unknown>; // numeric usage and fold status for the local voice session
  wake(): void; sleep(): void; attach(): void;
  beginChatTurn?(): number; endChatTurn?(id: number): void; // embedded Chat activity, independent of voice controls
  chatSpeechVersion?: 1;
  queueChatSpeech?(id: number, text: string): void;
  stopChatSpeech?(id: number, listen: boolean): void;
  setChatSpeechApproval?(id: number, scope: string | null): void;
  detach(drag?: { x: number; y: number; dragging: true; dock?: OrbDockAnchor | null }): void; // build 4, added: drag (the pointer's screen point, in
                       // points, from a press-and-drag on the web orb past ~6 px) brings the desktop orb out under the
                       // cursor; it rides the cursor until the button is let go. An older app ignores drag (plain detach).
  listen?(): void;     // build 4, added: an orb tap. Asleep it wakes Hydra (which listens at once); during a take it sends
                       // what was heard (like a second tap on a mic button; Esc still drops a take); otherwise it opens
                       // one, with the listen chime. Absent from an older app (keep sleep()).
  stop(): void; // ends the current turn, silences speech and puts Hydra to sleep
  setMuted(muted: boolean): void; // speech only
  setDeafened?(deafened: boolean): void; // microphone only
  pause?(): void; resume?(): void; // older windows: pause stops and sleeps, resume has no effect
  setup(): Promise<{ paired: boolean; claude: 'signed_in' | 'signed_out'; permissions: { mic: Perm; accessibility: Perm; screen: Perm }; version: string }>;
  pair(code: string): Promise<{ ok: true } | { ok: false; error: string }>; // the one-time code from POST /api/agent/devices/pair
  signInClaude(): Promise<{ ok: true } | { ok: false; error: string }>;
  signInChatGPT?(): Promise<{ ok: true } | { ok: false; error: string }>; // from Settings, uses Hydra's own ChatGPT sign-in
  requestPermission(kind: 'mic' | 'accessibility' | 'screen'): Promise<Perm>; // the prompt or Settings; the new state (2 min max)
  localModel?(): Promise<LocalModel>; // Mac only. Absent from an older app and on other systems: show nothing
  useLocalModel?(on: boolean): Promise<{ ok: true } | { ok: false; message: string }>;
  unpair(): Promise<void>; // forgets the device key here (the web revokes it on the server, after asking)
  refreshSettings?(): void; // version 3, added (W5): the agent settings changed (PATCH /api/agent/state); the Mac reads
                            // them again now instead of at its next 60 s read
  rememberNotificationTestPreview?(id: string): Promise<{ saved: boolean }>;
  notificationDeliveryStatus?(): Promise<{ status: "ready" | "permission_pending" | "permission_denied" | "unpaired" | "unavailable" }>;
  testNotificationSound?(testId?: string): Promise<{ status: 'played' | 'muted' | 'unavailable' }>;
  page?(pathname: string, windowUi?: 1): void; // AC7. Pass an empty string to clear the last pathname.
}
declare global { interface Window { hydraDesktop?: HydraDesktop } }
```

The same updates also fire as a `hydradesktop` event on `window` (`event.detail` is the state). Detect it with
`if (window.hydraDesktop)`; in a normal browser (the phone) it is absent.

The chat reads `nativeContext()` when its Context popover opens and again when `contextRevision` changes. The active
paired Mac returns counts for its local voice session using `desktopContextSchema` from the shared relay contract.
The embedded chat's typed relay turn has its own context report. Native context reads send no request to a model.

A local layout tool can read the Hydra window's current pathname through the existing private sidecar/window exchange.
It checks the page at tool invocation, omits the query and fragment, and sends the pathname only to Hydra's layout API
as the explicit target. The path does not enter the native prompt or survive the local request.
A layout action originating from a paired relay turn reaches only the turn's original Hydra surface. Its active claim
is attached outside the model's tool arguments and checked again before dispatch. The response uses existing Navigate
and Highlight actions in order. Refreshes of the tool list run at pairing, on wake, and every ten minutes.
Routine runners declare `routineModels: 1` and report which model, effort and billing route an accepted claim uses.
A negotiated Default reads the model and Routine effort together through the scoped settings endpoint before running.
If an established Default fallback changes the model, the receipt also carries the requested model and reason. An
older server can continue sending Default routines without the new receipt fields.

## This Mac's own model

`localModel()` and `useLocalModel(on)` let a page offer the model that runs on this Mac beside the account's models.
`docs/fixtures/local-model.json` is the shared fixture: Hydra's web app keeps an identical copy and both sides test it.

- `id` and `name` come from the Mac. Show `name`; never write either into the page.
- `selected`: voice and Ask on this Mac use it now. `state`:
  - `ready`: its server answered and has the model.
  - `waking`: no answer yet, or the model is still loading. The Mac keeps asking in the background. A slow answer is
    always `waking`, never `off`.
  - `off`: the server refused the connection, or it answered without the model.
- `useLocalModel(true)` picks it. While it is `waking` the pick is taken at once (`ok: true`) and works when it answers.
  While it is `off` nothing changes and `message` says what to do, in plain words the page can show as they are.
- `useLocalModel(false)` goes back to the account's model, also when the account's model is the one it had before.
- Picking the choice that is already in use answers `ok: true` and changes nothing.
- A picked model is never swapped for another when its server closes: it stays `selected` with `state: 'off'`.
- Every change arrives in the snapshot as `localModel`. The first one comes after `subscribe`.

## Attached and detached (version 2)

- **Attached** (the default, remembered across restarts): no orb floats on the desktop. The web app draws the orb in
  its sidebar from this state. Voice, the triggers (double clap, the key phrase), interrupting by talking and Mac
  control all keep working. While the Hydra window is hidden or minimised, the menu bar icon shows the state in one
  ink: asleep the rings are faint, thinking they are dashed, speaking they are bolder; listening is the plain mark.
  Drawings that point at things on the screen still use the transparent overlay.
- **Detached**: the desktop orb, docked bottom right (48 px by default), draggable, never following the cursor.
- Switch with `detach()` / `attach()`, the menu bar icon's menu (Detach Orb / Attach Orb), the panel's Agent page
  (Detached orb), or a right-click on the floating orb (Attach to Hydra). `detached` follows every switch.
- Drag to detach (build 4): `detach({ x, y, dragging: true })` sends `hydra-desktop://detach?drag=1&x=<x>&y=<y>`
  (whole points; a missing or non-finite point is a plain detach). The desktop orb appears under the cursor on the
  cursor's screen and follows it; the shell watches the left button and, when it is let go, the orb settles there and
  that spot is its new dock. The Mac bridge also accepts `&dock=<screenX>,<screenY>,<offsetX>,<offsetY>,<width>,<height>,<dpr>`.
  The pointer-down screen point is in macOS points. The button's top-left offset from that point and its size
  are in CSS pixels. The shell uses the view's backing scale and the page's device pixel ratio to account for zoom.
  Release over that button while Hydra is visible to reattach. Release on the rest of the window or the desktop to float there. An empty or invalid `dock` value leaves Attach as the way back.
  Older web clients omit `dock` and use the whole window as their return target. Older shells and other platforms
  keep their whole-window behavior. A click on the floating orb (moved less than 6 px) still acts: asleep it wakes
  Hydra, awake it is `listen()`.

## How it works

The overlay (`showcase/roamies/host.js`) sends the state to the shell (`orb_state`), which evaluates
`__hydraDesktopPush(state)` in the main window (`showcase/tauri/src-tauri/src/hydra.rs`), only while that window shows
Hydra's own origin. `wake()`, `sleep()`, `detach()` and `attach()` navigate to `hydra-desktop://<command>`, which the
window's navigation handler catches and cancels; it acts only while the window's top page is Hydra's own origin.

Version 3: every call is still a top-level `location.href` navigation to `hydra-desktop://` (CSP doesn't govern
those; Hydra's `frame-src` would block a frame, so never add the scheme to any CSP). The calls go through a queue,
one at a time: the next only once the navigation handler has caught the last (it pushes `{ ack: id }`), or after
500 ms, so calls made one after another never replace each other. Every call carries the
per-launch token and a request id (`id=<n>`, starting at a random point on each page load); the answer comes back as `__hydraDesktopPush({ res: { id, result } })`, which resolves
that call and is not merged into the state. `setup` and `requestPermission` are answered by the shell (permissions)
and the sidecar (pairing, Claude); `pair`, `signInClaude` and `unpair` by the sidecar. The pairing code is letters,
digits and dashes (6 to 20); the device key it is traded for goes to the Keychain only and never to the page.

Call `testNotificationSound()` synchronously from the trusted click on Settings → Send a test. On an unpaired or older
Mac, the focused window uses the bundled cue at the live Sound and volume settings, inside a five-second window.
`played` means the player completed successfully. `muted` means the local settings silence it. A Mac with paired native
delivery defers the preview and returns the legacy `unavailable` status. On a successful test insert, both existing
and newer Settings emit `hydra:notification-test-sent`; newer Macs recognize that event on the Settings page and
request a native pull. When a preview was played locally, newer Settings persist its exact UUID in the native
receipt ledger before the POST. The Mac also imports the shipped WebKit preview keys for cached Settings clients.
If the Mac claims a test while the cached client's POST is still in flight, native checks the exact key in the
same-origin WebKit store before spending a cue. A successful cached-client preview can have no observable receipt.
For up to one hour, a test-only batch with an unidentified UUID may show its banner silently in that case.
This can also affect another bare legacy test with no distinguishing receipt. Current Settings supplies the exact
request UUID to the trusted preflight and sends the same UUID to the server. Ordinary notifications and identified
current tests remain eligible. The receipt suppresses a repeated cue for the exact row if the Mac is paired later.
The optional `notificationDeliveryStatus()` reports the authenticated pull and local permission independently
from test creation. It does not promise an OS banner or sound played.

Settings that only this Mac has, one part at a time, macOS only. Each member is absent in an older app, so test for it.
`macVoice()` answers `{ voice: "google"|"mac", key, saved, asking, thinking, answers, mac }`. `key` is a state and never
the key: `missing`, `testing`, `untested`, `works`, `refused`, `billing`, `limit`, `no_model`, `offline` or `unreadable`. `answers` names
who answers while the picked voice can't, `mac` says why this Mac's own voice isn't ready, `asking` means macOS is asking
about the saved key. `setMacVoice(change)` takes one of `{ do: "voice"|"thinking", value }`, `{ do: "key", value }`,
`{ do: "test" }`, `{ do: "remove" }`, `{ do: "allow" }` and answers with the same view, or `{ ok: false }`. Both work only
while the window shows Hydra's own `/settings`, and nothing changes while Phone View is controlling the Mac.
A key is never in an address, a snapshot, an answer or a log. The page keeps it in a private slot under the call's id. The
app takes it from there once, with the launch token, after checking the page again, and hands it to the sidecar on stdin.
A refused key leaves the saved one in use. So does one Google could not be asked about: the answer then says `unchecked`, once. With no key before it
it is saved and `untested`. `macRev` in a snapshot changes when any of this moved: read again.

`openAgent: { id, at }` in a snapshot means the menu bar asked for that agent's conversation. `agentTalk(id)` answers
`{ id, name, rings, jobs }`: what the agent was asked and answered, newest last, with its three rings for a face. Reading
marks its finished work as seen and clears `openAgent`. It never answers a question. `agentsRev` changes when work moved.

On `/settings`, render the `button[data-hydra-desktop-settings]` only when `window.hydraDesktop.desktopSettings === true`.
A trusted activation opens the bundled This Mac sheet attached to the main macOS window. Closing it returns focus to
the Settings page. The hosted page gets no commands, settings values, credentials or Phone View status from the sheet.

Hydra's Appearance setting exposes two optional macOS bridge members. A valid `window.hydraDesktop.appearance`
supplies the native startup value (`"light"` or `"dark"`) when the page has no saved appearance. The hosted app calls
`window.hydraDesktop.setAppearance(mode)` with its applied value at boot and after a change. The existing
first-party navigation bridge accepts only these two values. Mac windows then share a local mirror for startup,
including offline launch. Clients without those members keep their own appearance. The detached orb follows
the system appearance because its canvas is transparent and sits on the wallpaper.

Phone View uses the same Mac preference for the sheet and the tray. Turning it off stops the current view before
saving. A local revocation marker can keep it off if the settings file is read-only. Starting from a saved opt-in
requires an intact primary settings file, no revocation marker, and a successful write and readback. When neither
location can be written, both local controls show that the opt-out was not saved and offer Retry saving Off. If both
locations are repaired after Hydra closes, it cannot recover a revocation that had nowhere to be recorded.

The embedded Chat composer may call `beginChatTurn()` when it sends a request and `endChatTurn(id)` when the stream
settles. The marker carries only a page request ID. A start wakes the idle orb silently and holds idle sleep until the
matching end. An end for an older request leaves the current request active. If the page disappears, the hold expires
after six minutes. Typed requests and attachments still go through the web turn endpoint, and the voice controls are
independent of these markers.

With chatSpeechVersion 1, embedded Chat sends bounded reply text with its current activity ID. The native app renders
the audio using its selected voice. Ending the stream flushes speech. Replacing or stopping the managed reply retires
its audio. A named interruption or a scoped tap cuts only that reply and returns any final words to its Chat stream
through the sticky chatSpeech snapshot. The web app sends its visible approval scope before capture and rechecks
it when final words arrive. The helper must have received that scope before the recognizer starts. A changed or
unconfirmed scope returns no approval binding and still delivers the words. Only the native app plays managed Chat
speech. Deafen prevents capture without muting
speech. A take always requires the Mac's existing microphone and speech permissions.

## App window actions

A page that supports extended actions can call `page?.(pathname, 1)` with the current Hydra pathname.
The shell checks the token, app origin, current pathname and route limits. The page calls `page?.('', 1)`
on an excluded route so the sidecar clears its previous context. Context contains only the accepted
pathname. Queries, fragments, page titles and player state stay out of the bridge report.

The numeric `1` advertises support for soft navigation, refresh and the extended panels in this document.
A full document load resets the advertisement. The bridge also sends an opaque document ID with the report.
The sidecar captures the reported document and pathname when it first sends a tool call and keeps them through
approval. The shell delivers actions for that operation only while that document and its app subscription still
match. Soft navigation can carry its own dependent panel, scope, highlight and refresh to its destination. The
window adapter keeps legacy hard navigation available.

Before releasing a relay schema change, set `HYDRA_WEB_CHECKOUT` to a trusted local Hydra web checkout that
already contains the approved commit. Set `HYDRA_WEB_RELAY_COMMIT` to its full commit SHA. The normal sidecar
test command runs parity before the suite.

```sh
cd showcase/tauri/sidecar
HYDRA_WEB_CHECKOUT=/absolute/path/to/Hydra HYDRA_WEB_RELAY_COMMIT='<full-web-commit>' npm test
```

The sidecar suite can run without the companion checkout. Release QA needs the companion path for parity.
Run only the parity check from the Desktop checkout root with the following command.

```sh
node showcase/tauri/sidecar/test/relay-schema-parity.mjs /absolute/path/to/Hydra '<full-web-commit>'
```

The verifier reads the exact web schema Git blob from that checkout and compares it byte for byte with
`relayschema.mjs`. A missing blob or a difference fails the check. Keep the web repository separate from
the public Desktop checkout. When the accepted Web contract changes, copy the schema from its exact approved
commit before rerunning the check.

## Voice (W5 voice contract)

- Settings: the Mac reads `GET /api/agent/state` (device key) at start, when `refreshSettings()` is called and every
  60 s: the wake phrase and sleep word go to the voice helper; the model and effort run its local voice turns and the
  turns relayed from the web, the phone and routines (effort_routine for a routine, effort_live otherwise).
- Wake: while the microphone is enabled and Hydra is undeafened, the phrase wakes it from sleep too, and its take goes on at once; after every spoken answer a follow-up window
  (about 8 s) listens without the phrase. The pill beside the cursor shows only for a take from the talk keys.
- Build 4: every wake listens at once, with no spoken greeting: a double clap, an orb tap, `wake()`, the panel or the
  menu bar plays the wake chime and opens a take within about 300 ms (it hears nothing for 8 s: Hydra stays awake and
  idle, no error). The phrase's own take opens with the listen chime. Chimes play in the Mac's voice helper: the
  listen chime only for a take the owner started (clap, phrase, talk
  keys, an orb tap), never for an auto-listen follow-up, an area snap or barge-in. Nothing else makes a sound unless
  the owner caused it (heard, the sleep word, the end of his own tool turn, the sound switch, the pen snap).
- Build 4: while a spoken turn works (thinking or running tools) a soft pending sound loops (2.4 s, quiet), fading in
  after 0.6 s, ducking under the progress lines and fading out in 150 ms when the answer starts, an ask is said, the
  owner talks or the turn ends. The desktop orb then shows its pending look (a calm band orbiting on that pulse);
  listening it leans in and ripples with the owner's voice; talking it pushes out on Hydra's syllables. The web orb
  gets the same `state` values as before (Listening, Thinking, Speaking, Asleep).
- While Hydra works on a turn, every take (the phrase, a double clap, the talk keys, talking over it) adds its words to
  the running turn; its voice holds while the owner talks and goes on after, and a take that hears nothing leaves the
  turn as it was. Only Stop and sleep end a turn; while one runs, the sleep word needs its exact words. Talking over
  Hydra after the turn, while it still speaks, stops the voice at once; the next turn knows what was heard.
- A spoken turn says an opener at about 1.1 s, then a progress line each time about 5.5 s pass with nothing new (never
  the same twice in a row, never over the owner, an ask or the answer). The lines, which the web's `words.ts` keeps
  too: `Checking it now.`, `Looking at it now.`, `Almost there.`, `Still on it.`, `One more second.`,
  `Still checking.`, `Nearly there.`, `Still working on it.` (sidecar `speaker.mjs` PROGRESS).
- An Allow ask in a spoken turn is said aloud ("Can I open ui.elevenlabs.io? Say yes or no."); a clear spoken yes or no
  answers it. After 60 s with no answer Hydra says "I didn't hear a yes, so I skipped opening it." and the tool gets a
  no. A turn that ends without an answer says why in one short line, on screen always and aloud in a spoken turn.
- Hydra's voice on the Mac is Fish through `/api/voice/tts` (device key), played by the voice helper in the same
  voice-processing engine as the mic (the echo canceller's reference). While Hydra's native voice speaks, saying
  “Hydra” stops the rest of the reply and opens a take. You can continue in the same sentence or wait a moment before
  speaking. Other words interrupt only when Interrupt by talking is on. macOS echo cancellation may briefly lower
  other apps' audio while Hydra speaks and while you answer. Tap the orb to interrupt when the Mac cannot use local
  recognition with echo cancellation, or while Hydra is saying its own name. Hydra never mutes the Mac.
- `reply.text` is only the final answer (words before a tool are left out), without emote tags like `[wave]`.

`wake` is additive: `state` keeps its four values, so a page that reads only `state` works as before. A page that
knows `wake` shows the idle Mac as waiting for the key phrase (Say "Hey Hydra") instead of listening.
