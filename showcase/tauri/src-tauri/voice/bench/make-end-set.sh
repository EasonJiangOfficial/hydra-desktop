#!/bin/bash
# Synthesized speech for roamies-voice --bench-end <dir>: whole sentences and sentences with a thinking pause inside.
# dev-*: the set the rules were written against. held-*: other sentences and other voices, only for reporting.
set -euo pipefail
out="${1:?usage: make-end-set.sh <dir>}"
mkdir -p "$out"
make() { # set voices... -- lines
  local set="$1" i=0; shift
  local voices=()
  while [ "$1" != "--" ]; do voices+=("$1"); shift; done
  shift
  for text in "$@"; do
    local v="${voices[$((i % ${#voices[@]}))]}" kind=whole
    case "$text" in *slnc*) kind=pause ;; esac
    i=$((i + 1))
    local f; f=$(printf '%s-%s-%02d.wav' "$set" "$kind" "$i")
    [ -s "$out/$f" ] || perl -e 'alarm 30; exec @ARGV' say -v "$v" -r 185 --file-format=WAVE --data-format=LEI16@22050 -o "$out/$f" "$text" || { rm -f "$out/$f"; echo "skipped $f" >&2; }
  done
}
P="[[slnc 800]]"
make dev Samantha Karen Moira Rishi -- \
  "Open Safari." "What time is it?" "Go to Entertainment." "Close that tab." "How are you doing today?" "Yes." \
  "Tell me something about whales." "Minimize Discord." "What's on my calendar tomorrow?" "Play some music." "I had a long day at work." "Thanks." \
  "Open Safari and $P go to YouTube." "Remind me to $P call the dentist tomorrow." "I want to $P find a good place for dinner." "Can you find the $P notes from last week?" \
  "Send a message to $P my sister." "Um $P what is the weather like?" "Search for $P cheap flights to Denver." "So I was thinking $P maybe we should leave earlier."
make held Daniel Tessa "Reed (English (US))" "Shelley (English (US))" -- \
  "Open the Notes app." "Who won the game last night?" "Switch to the money page." "Pause the video." "Can you hear me?" "No." \
  "Give me a tip for sleeping better." "Hide this window." "How much did I spend this week?" "Scroll down." "My sister is visiting on Friday." "Okay." \
  "Turn on the lights and $P close the blinds." "Add milk to $P my shopping list." "Show me the $P photos from the beach." "I need you to $P write a short email." \
  "Tell me about $P the history of jazz." "Well $P how long does it take to boil an egg?" "What happens if $P I cancel the order?" "I liked the first one $P but the color was wrong."
P="[[slnc 1000]]" Q="[[slnc 600]]"
make final Junior Kathy Ralph "Eddy (English (UK))" "Flo (English (US))" -- \
  "Launch Spotify." "Which team is playing tonight?" "Go back to Home." "Mute the sound." "Do you know any jokes?" "Yeah." \
  "Tell me a story about a dragon." "Close this window." "When is my next meeting?" "I finished the report this morning." "Stop." "The kitchen light is broken." \
  "Open Mail and $Q find the last invoice." "Move my meeting to $P three o'clock." "Give me $Q a recipe for pancakes." "Could you $P check the weather in Paris?" \
  "I was wondering $Q if we have any milk left." "Put a note on $P my calendar for Monday." "How long $Q is the flight to Tokyo?" "My favorite color is blue $P and hers is green."
