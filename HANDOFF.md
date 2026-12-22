# Handoff: Hydra voice agent in the Mac app

Branch `claude/voice-overhaul`, local commits only. Nothing is pushed or installed.

## State on 2026-12-22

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

## Decisions

- When rows can't be told apart, or a list has more than about 200 rows, any change beside the button means no press. Two
  identical "Timer" rows with running clocks are therefore never pressed. Safety over fewer questions, as the brief says.
- "Great, send it" is asked again: two words beside the action break the one-extra-word rule.
- A single changing text beside a button (a song title, "Recording 0:09") is still refused, because nothing else names the row.
- A risky press takes about one second longer to ask, because the row is read twice.
- Left as they were, as the brief says: bare six-digit numbers are held, the Chinese, Japanese and Korean refusal parts, and
  the yes that clears on a retry.
- The rings visualizer and the sounds are the owner's choice. Do not change them.

## Remaining

- Independent recheck of the round 6 commits and of the four commits after `680b00e`.
- The web side of the contract (`claude/hydra-elevate`).
- A build and an install, only when the owner asks. The Swift hands helper changed, so the build must rebuild it.
- Try on the installed app: a real crash while a mail is being sent, then "try again".
- Running the tests: scoped with a temporary `HOME`; everything with `npm test` in `showcase/tauri/sidecar`, which stops at the
  first failing file. `startupcue` can fail on timing when the Mac is very busy.
