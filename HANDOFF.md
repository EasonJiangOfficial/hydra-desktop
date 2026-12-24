# Handoff: Hydra voice agent in the Mac app

Branch `claude/voice-live` (from `claude/voice-overhaul` at `a265cec`), local commits only. Nothing is pushed or installed.

## Voice: one brain, slice 1 (2026-12-22, evening)

Brief: `~/HydraDev/briefs/2026-12-22-voice-one-brain.md`. Proof and numbers: `~/HydraDev/proof/2026-12-22-voice-live/README.md`.

- Every spoken sentence goes to one conversation with one model that holds the real controls. The phrase lists, the lane that had
  no tools, its reply filters and the Freefall planner are gone. Stop is the only word handled on the Mac.
- `voice-brain.mjs` is the loop: thinking starts on the words so far, tools and speech wait until the sentence is final, the next service takes
  over when one is down. `voice-models.mjs` runs a turn on ChatGPT, Claude, an API key or Ollama. `voice-tools.mjs` is the set of controls.
  `voice-context.mjs` follows the screen through the helper's `watch`. `hands/windows.swift` holds the window, tab, menu and media commands,
  and each reads its result back from the Mac.
- The guards stay around the tools. `saidIt` in the tool context means the person just asked by voice: a normal close or quit goes ahead and
  the app's own "Save changes?" is said, and reading the window does not ask. Money, sign-ins, secrets, deleting and sending ask as before.
- Moving the mouse stops only clicking and typing, and nothing is said.
- A hosted chat model (Qwen on the VPS) can't act, so voice uses the connected sign-ins while it is chosen. A model on this Mac stays alone.

Slice 2, Gemini Live 1 (`gemini-live.mjs`), words only since 2026-12-22 (night): Google gets the words this Mac heard and answers with its own voice.
No microphone sound leaves. `cloudgate.mjs` is the one seam where "what leaves the Mac" is decided: the socket to Google, the full agent and the
text models can only be opened there, and every text is read for secrets on the way out (`test/cloudgate.test.mjs` fails when another file does it).
If the owner ever wants sound to go too (a model that hears tone and can correct a mishearing), it comes back there, behind their yes. Why it went:
Apple's recogniser gives no times for words while they are spoken, and a word it skipped leaves no mark, so nobody can show that a piece of sound
holds only checked words. Unfinished words go early only for a plain request (`mayLeaveUnfinished`). Each sentence is judged once, when it is said
(`judge` in `sidekick.mjs`), not when its turn comes. The break-it test (`no secret said aloud`, `test/gptroute.test.mjs`) plays made-up hostile calls;
`LEAK_SEED` and `LEAK_ROUNDS` play one again. It can't catch a secret with nothing around it that says so.
Google leads when its key works. Behind it stands the picked model: This Mac's own, or a sign-in with a plan. A model paid by use is never started
because Google's free limit ran out. The screen lines are sent before the sentence. What it says after an action that worked is dropped unless the
call said `then_answer`. The key is in the Keychain (`gemini-live`), its row is on the Speaking page. Free Google keys: Google may use what is sent.

The voice helper runs only for the app (`voice/launch.swift`): any other parent, option or a missing pipe ends it before it watches a key or the
microphone. Never run it by hand in a normal start. Its `--test-...` modes still work.

Everything on the Mac by voice (owner, 2026-12-22: "Yes, voice should be able to change everything", which replaces the rule against the Mac's
volume and media keys): `hands/mac.swift` is the one file that writes them, called only by `voice-tools.mjs`. Tools: `mac` (volume, mute, sound
devices, microphone, brightness, dark mode, Wi-Fi), `media`, `menu_bar` (Control Center by name: Focus, Bluetooth), `mac_settings` (any page of
System Settings, then `press`), `hydra_setting` (`hydra-settings.mjs`: the settings page's own actions). Talking, listening and waking still never
write a sound setting (`nosystemmute.test.mjs`). Once a window or web page was read in the same request, a louder volume or any other setting
needs a yes that Approve all can't give (`macsound.test.mjs`). Wi-Fi off and "Allow file edits and commands" on ask once. By hand only: keys,
sign-ins, Phone View, Approve all.

Hydra's own tools by voice (`voice-hydra.mjs`): the live model gets 17 of the server's tools directly, the server's own words and schemas without
patterns, and the rest it may use through `hydra_find` and `hydra_do`. The file holds only the permission, by name. What isn't named, a new server tool
too, goes to the full agent, which keeps money, mail, messages and Activity. The server's gate asks for deletes as before, and `hydra_undo` finds the exact
Activity entry or undoes nothing. This Mac turns titles into ids (the plan is read when they start to speak, and stays here) and "tomorrow 15:00" into
a time, because Gemini counts days in UTC. The same change said twice in one request is made once: Gemini repeats calls. A call with Gemini's leaked
thinking in a field (`<ctrl94>`) is refused and repeated. After a window or web page was read, a change in Hydra needs a yes on this Mac.
A yes to a delete is still a click in Hydra: the server takes no spoken one. Proof: `ten.mjs` in the proof folder, against a stand-in server.

The first step is the action itself (`action-shortlist.mjs`, branch `claude/action-lookup-mac`, 2026-12-23). `runTurn` and `warmModel` pass every
request through `fitted`, which puts what the voice may do where that kind of model reads it best. Gemini Live: one line for each of the 59 behind
`hydra_do`, in that tool's own description, once, because a changed tool list opens a new session. ChatGPT and Claude: the same lines in the system
text (a tool description over 1,024 characters may be refused). The model on this Mac: 13 tools that never change, `hydra_find` and `hydra_do`, and up
to eight lines that fit the words, the page, the app and the last three actions, right before the words. It decides only what is written out:
permission, steps, asks and the yes are the same, and if it breaks the request goes as it was. What deletes is offered there only when nothing fits
better. `hydra_do` now refuses input with a missing or unknown field before anything is asked, and says what it needs.
`action-rank.mjs` and `action-words.mjs` are made from Hydra web by `node webcopies.mjs <web checkout> <full commit>`: change them there, never
here. `relay-schema-parity.mjs` compares them too, so the web branch `claude/action-lookup` has to be merged before a release.
Proof: `~/HydraDev/proof/2026-12-23-action-lookup-mac/README.md`. Played back, not live: no Gemini turn and no turn on this Mac's model was run.
`brainSystem` in `voice-brain.mjs` still says "hydra_find, then hydra_do"; it should say `hydra_do` in one call.

Open: slice 3 is OpenAI live.

## State before that, 2026-12-22

Round 9 (recheck 8 of `5ba791b`: 2 high, 3 medium, 4 low, one missing rule). See the commit that holds this text:

- One comparison, `covers` on a `Target` in `hands/main.swift`, decides every approved press, Return and `choose`. It replaces the
  same-place check, `becameOther`, the page-wide text and the digit stripping.
- The target is: the same element with its role and label, the words and numbers of its own row, card or dialog, the window title
  and the nearest heading, and for a pay button the nearest amounts. Nothing else on the page counts.
- The only change it forgives is a clock that moved no further than the time that passed plus 2 seconds.
- The question now names the heading: "Click "Delete" beside "report.pdf" under "Copies" in Files?".
- `buttonplace.test.mjs` fails, not skips, when the Mac helper is missing or older than its source.

Proof, old and new: `~/HydraDev/proof/2026-12-22-voice-fix9/`.

Round 7 (review of `680b00e`: 1 high, lows). See the commit that holds this text:

- High: after a yes a button is pressed only when nothing in its window changed and it is the same button in the same place, or
  when its row's words belong to that row alone, both when asked and just before the press. A list too long to read in full: same
  button, same row words, same row number and count, same neighbours. Anything else, and anything that could not be read, asks again.
- The question says which one when no words name the row: "Click "Remove", the 2nd one, beside "Timer", in X?".
- The row is read once more right before every press, typed text and click at a spot.
- A step with a yes that lands on another button, even a harmless one, asks again.
- Mute and a restart of the voice helper no longer end the wait for a late voice: Stop stays until the voice is done.

Proof, old and new: `~/HydraDev/proof/2026-12-22-voice-round7/`.

After round 6 (`680b00e`):

| Commit | What it does |
|---|---|
| `2e288e5` | A send, post, payment, delete or invite that waits for a yes, was declined, failed or has no clear answer is never called done or sent. One check, `outcomeOf` in `changing.mjs`, feeds the spoken line, the end-of-turn line, the crash record, the panel and the steps the web and phone see. A connected app's call is on the crash record from the yes on. |
| `44e2be8` | Merge of `claude/opus-56-mac` (`3aa0caa`). The default model stays Opus 5.5. The server's write receipt is passed on only when the write is done. |
| `2323cb2` | Freefall reads Claude replies again: the Opus branch added a `message_start` event that its transport refused. |
| `c9dcef9` | Each test file that runs the real Freefall has its own home. Freefall lets one agent act per home (`~/.freefall/acting.lock`). |

Left as it is: when Claude withdraws an answer while the waiting line is still being spoken, that line is cut off with it.
Only the prompt rule then makes Hydra say it again.

Proof, old and new: `~/HydraDev/proof/2026-12-22-voice-fix7/`.

Review 6 (of `c6a7bdd`) found 1 high and 5 low problems. All are fixed, each with a test, plus two small additions:

| Commit | What it does |
|---|---|
| `65c9b27` | High: a yes covers one table row. It is tied to the whole row and to how many rows hold the same words, counted when asked and again before the press. |
| `7d63289` | The five lows: refused step and backup model, crash while asking, old unfinished request, what was sent, "Please proceed". |
| `a1ed20c` | `voice.state` stays `thinking` until a late first sound plays or can't come. The contract's "Which one wins" is new; fields and fixture are the same. |

Proof, old and new: `~/HydraDev/proof/2026-12-22-voice-fix6/`.

Review 5 (of `4881d0b`) found 6 medium and 6 low problems. All 12 are fixed, each with a test:

| Commit | What it does |
|---|---|
| `d56f1d5` | `docs/voice-web-contract.md` and `docs/voice-web-fixture.json` are complete. The web side is built from them. |
| `d2c5e25` | A backup model never repeats a request whose send, change or delete had started. |
| `569dd52` | "Yes, send it" approves a connected app's send. A repeated "ja", "tak" and "أجل" are asked again. |
| `8719025` | A button beside a running clock or price can be pressed after one yes. The yes still covers only that row. |
| `fabccb7` | After a crash, "try again" means the request that was cut off. If a step had started, Hydra asks first. |
| `302ec8d` | A PIN after 暗証番号は or पिन है, and a spoken social security number with no name, stay on the Mac. |

Proof, old and new: `~/HydraDev/proof/2026-12-22-voice-fix5/`.

## A wrongly opened app goes again, however slowly it starts (2026-12-24)

"Open Chess ... never mind" left Chess open when its first window came after the look that is taken once the windows stand still: that window was
taken for the person's. A window can't tell whose it is, so windows no longer decide. `hands/placerules.swift` goes by the person's own input: how
many keys and clicks there were since the look before the act, and which app they can have gone to. Only counts, never which key or where. A key goes
to the app in front; a click too, unless the helper saw it land in another app, the Dock or Hydra. Any doubt (no count, another `watch` process, a
key while the app came forward, one more key or click just before the quit) leaves the app open. It also no longer quits one they typed or clicked in.
Known: pressing Escape twice as Stop, or going away from the new app by a shortcut, are keys in that app, so it stays open.
Whether Hydra started it is told by the process: its start (the earlier of the kernel's and Launch Services') has to be after the act began, and the
same before the quit. Not known: it stays. A list of open apps can't tell, because an app in the menu bar is in none (found in review of 60693e8).
An app that ran already is never quit and its window no longer closed; only what was in front comes back. A scroll counts for the app in front.
Logged, not fixed: text dictated or typed from the phone, or a file dropped in, may not count as use when it sends no key, click or scroll there.
Not tried on a real screen: that macOS names the app a click went to. If it doesn't, the app stays open. Test: `latewindow.test.mjs`.

Logged on 52bd151, not fixed:
- Naming Safari or a password app can send the rings to a bank page or a vault window. No title or text gets out.
- German nouns can draw the rings when the speech language is automatic.
- One short sentence with a fast model ended about 150 ms later than dc51dfa.

## Menu bar and Mac settings, slice 1 (2026-12-24)

Brief: `~/HydraDev/briefs/2026-12-24-menu-bar.md`. Table and pictures: `~/HydraDev/proof/2026-12-24-menu-bar/README.md`. Web side: `claude/mac-settings`.

- The Mac's menu is a real one on both clicks and holds no settings: Talk to Hydra, the agents, Open, Settings, Quit (`menubar.mjs`, `src/agent_menu.rs`).
  The faces come from `faces.mjs` for the menu and the web alike. Windows and Linux keep their panel and list (`trayItems`).
- The bridge got `macVoice`, `setMacVoice` and `agentTalk` (`docs/BRIDGE.md`), the first two only on Hydra's Settings page. A key is taken from the page
  once, over stdin, never in an address, and no answer, error or log holds it (`macvoice.mjs`).
- "Approve everything until I quit" is a switch in the Mac's own settings sheet, by a real click only.
- Next: slice 2 (Voice and sound, Look, the rest of AI and connections), slice 3 (Account, Approvals, Developer, Memory, Skills), then the old panel goes.
- A new Google key that could not be checked (offline, limited, failing) never replaces one that may work: `unchecked`. With none before it, it is
  saved as `untested`, also after a restart, until a test or a spoken answer works.
- "End Phone View" is the menu's first row, only while a phone session is live.
- Known: Cmd+, works from the menu only while it is open.
- Logged, not fixed: an app that relaunches itself and a clock set back (undo of an opened app), and the one-time id that changes on every panel refresh.

Slice 2 review of 2401200, fixed:
- A setting is answered as saved only after `settings.json` or `mcp.json` was really written. If the write fails, the old value is put back and the answer is `not_taken`. This covers every change in `macsettings.mjs`, adding and removing a server, and voice and thinking on the Voice card.
- `docs/fixtures/mac-settings.json` is one recorded answer plus every change and refusal. The web app keeps the same bytes and builds its fake Mac from them. Both tests hold the file's sum. Record with `HYDRA_RECORD=1`.
- Logged, not fixed: saving a Fish key turns "In writing" to "Out loud" without saying so; two keys submitted at the same instant drop the first (`handed.clear()` in `hydra.rs`); a Fish key whose settings write fails after the first check stays in the keychain.
- An app turned on, off or removed is answered once `mcp.json` holds it; only the connection itself runs on. A failed removal leaves the app connected and out of Recently deleted.
- Logged, not fixed: the undo can also put back a change made in the same moment; the Speech key's own settings save in `sidekick.mjs`; a double failure while removing a server.
- For slice 3: an account key (Grok, Kimi and so on) replaces a working one without being tested.

## Decisions

- One yes, one target: doubt always asks again. Do not add a special case beside `covers`; change the target instead.
- The same button is known by the number macOS gives it, which stays the same between runs of the helper. A new row with the same
  words has another number, so it asks again.
- Words or numbers in the button's own row that keep changing (a song title, a live price) ask again. Words elsewhere do not.
- A background app does not report its cursor, so Return uses the one field in the window that holds it. Without exactly one, Hydra
  does not press Return and asks the person to.
- Not compared: words above a button's own small group that are not a heading, not on its line, and not a lookalike's neighbours.
- "Great, send it" is asked again: two words beside the action break the one-extra-word rule.
- A risky press takes about one second longer to ask, because the row is read twice.
- Left as they were, as the brief says: bare six-digit numbers are held, the Chinese, Japanese and Korean refusal parts, and
  the yes that clears on a retry.
- The rings visualizer and the sounds are the owner's choice. Do not change them.

## Remaining

- Independent recheck of round 9.
- The web side of the contract (`claude/hydra-elevate`).
- A build and an install, only when the owner asks. The Swift hands helper changed, so the build must rebuild it.
- Try on the installed app: a real crash while a mail is being sent, then "try again".
- Running the tests: scoped with a temporary `HOME`; everything with `npm test` in `showcase/tauri/sidecar`, which stops at the
  first failing file. `startupcue` can fail on timing when the Mac is very busy.

Slice 3, decided by the lead on Dec 24:
- Models only this Mac has join the one Model row, in the Mac app only, before the old panel goes. Elsewhere the row still names the true current choice, not selectable.
- Account keys (Grok, Kimi and the rest, `apiKeyLogin`) are saved untested and replace a working key. Same fault as the Gemini one: test first, keep the working key.

The keychain drawing follows macOS 27.0's own dialog (`SecurityAgent.bundle` `ConfirmAccess.nib`, read as a file): Always Allow is leftmost, in line with the text, then Deny and Allow, with the password field above.
