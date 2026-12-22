# Handoff: Hydra voice agent in the Mac app

Branch `claude/voice-overhaul`, local commits only. Nothing is pushed or installed.

## State on 2026-12-22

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

- "Great, send it" is asked again: two words beside the action break the one-extra-word rule.
- A single changing text beside a button (a song title, "Recording 0:09") is still refused, because nothing else names the row.
- A risky press takes about one second longer to ask, because the row is read twice.
- Left as they were, as the brief says: bare six-digit numbers are held, the Chinese, Japanese and Korean refusal parts, and
  the yes that clears on a retry.
- The rings visualizer and the sounds are the owner's choice. Do not change them.

## Remaining

- Independent recheck of the six commits above.
- The web side of the contract (`claude/hydra-elevate`).
- A build and an install, only when the owner asks. The Swift hands helper changed, so the build must rebuild it.
- Try on the installed app: a real crash while a mail is being sent, then "try again".
- Running the tests: scoped with a temporary `HOME`; everything with `npm test` in `showcase/tauri/sidecar`, which stops at the
  first failing file. `startupcue` can fail on timing when the Mac is very busy.
