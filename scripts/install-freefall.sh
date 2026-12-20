#!/bin/bash
set -euo pipefail
umask 077
test "$(uname -s)" = Darwin
revision=67d375713405aab12cea4bc5eadab121d822af71
dest="$HOME/Library/Application Support/Hydra/Freefall/${revision:0:8}"
if [[ ! -e "$dest" ]]; then
  source_dir="$(mktemp -d)"
  trap 'rm -rf -- "$source_dir"' EXIT
  git -C "$source_dir" init -q
  git -C "$source_dir" fetch -q --depth 1 https://github.com/walidboulanouar/freefall.git "$revision"
  git -C "$source_dir" checkout -q --detach "$revision"
  test "$(git -C "$source_dir" rev-parse HEAD)" = "$revision"
  uv venv --python 3.14 "$dest"
  uv pip install --python "$dest/bin/python" "$source_dir"
fi
uv pip check --python "$dest/bin/python"
"$dest/bin/python" -I -B -c 'from freefall.audio.utterance import clean_transcript
from freefall.instant import match
from freefall.brain import Brain, BrainConfig
from freefall.decide.local import LocalDecider
from freefall.safety.gate import SafetyGate
assert match(clean_transcript("next tab")).keys == ("control", "tab")'
"$dest/bin/freefall" --version
