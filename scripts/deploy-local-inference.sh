#!/usr/bin/env bash
# Run on Hydra's Linux VPS. --check only benchmarks the existing service.
set -euo pipefail

source_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
service=hydra-local-inference.service
unit_path="/etc/systemd/system/$service"
install_dir=/opt/hydra-local-inference
version=v0.40.19
asset=ollama-linux-amd64.tar.zst
asset_sha=8eb99f9dd91c82f4c51a2c891415bfbdf07bd43f627d82514c47dfd613d2070f
model=huihui_ai/qwen3.5-abliterated:4B
model_sha=9acbd90c2645120ea1e4a5fe7ec9c4fe000e547ccebc8a24f950315d582003e6
base_url=http://127.0.0.1:11434

fail() { printf '%s\n' "$*" >&2; exit 1; }
check() { python3 "$source_dir/check-local-inference.py" "$model" "$model_sha" "$version"; }

if [[ $# == 1 && $1 == --check ]]; then check; exit; fi
[[ $# == 0 ]] || fail "Usage: bash deploy-local-inference.sh [--check]"
[[ $EUID == 0 && $(uname -s) == Linux && $(uname -m) == x86_64 ]] || fail "Run as root on the x86-64 Hydra VPS"
for dependency in curl zstd sha256sum tar ss python3 flock systemd-analyze; do
  command -v "$dependency" >/dev/null || fail "Missing prerequisite: $dependency"
done
[[ $(stat -fc %T /sys/fs/cgroup) == cgroup2fs ]] || fail "Expected cgroup v2 for resource limits"
for controller in cpu memory; do
  grep -qw "$controller" /sys/fs/cgroup/cgroup.controllers || fail "Missing cgroup controller: $controller"
done
[[ $(nproc) -ge 2 ]] || fail "Expected at least two available CPU cores"
[[ $(awk '/^MemAvailable:/ {print $2}' /proc/meminfo) -ge 6291456 ]] || fail "Need 6 GiB of available RAM before provisioning"
for volume in /opt /var/lib; do
  [[ $(df -Pm "$volume" | awk 'NR == 2 {print $4}') -ge 8192 ]] || fail "Need 8 GiB of free disk space under $volume"
done
for existing_service in hydra-brain.service coturn.service; do
  systemctl is-active --quiet "$existing_service" || fail "$existing_service must be active before provisioning"
done

exec 9>/run/lock/hydra-local-inference.lock
flock -n 9 || fail "Another local inference install is running"

if [[ -e $unit_path ]]; then
  cmp -s "$source_dir/$service" "$unit_path" || fail "Existing unit differs: $unit_path"
elif systemctl cat "$service" >/dev/null 2>&1; then
  fail "An existing $service was found outside $unit_path"
fi
[[ -z $(systemctl show -p DropInPaths --value "$service") ]] || fail "Unexpected systemd drop-in for $service"
if systemctl is-active --quiet "$service"; then
  check
  exit
fi
[[ -z $(ss -H -ltn 'sport = :11434') ]] || fail "Port 11434 is already in use"

manifest_url="https://registry.ollama.ai/v2/${model%:*}/manifests/${model##*:}"
manifest_sha=$(curl --fail --silent --show-error --location --max-time 20 "$manifest_url" | sha256sum)
[[ ${manifest_sha%% *} == "$model_sha" ]] || fail "Model registry manifest differs from the pinned digest"

install -d -m 0755 "$install_dir"
stage=$(mktemp -d "$install_dir/.stage.XXXXXXXX")
started=0
cleanup() {
  local status=$?
  if [[ $status != 0 && $started == 1 ]]; then systemctl stop "$service" || true; fi
  rm -rf -- "$stage"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

if [[ -e $install_dir/current || -L $install_dir/current ]]; then
  [[ $(readlink "$install_dir/current") == "$version" && -x $install_dir/current/bin/ollama ]] || fail "Existing runtime differs from the pinned release"
else
  if [[ ! -e $install_dir/$version ]]; then
    curl --fail --silent --show-error --location --retry 2 --max-time 900 \
      -o "$stage/$asset" "https://github.com/ollama/ollama/releases/download/$version/$asset"
    (cd "$stage" && printf '%s  %s\n' "$asset_sha" "$asset" | sha256sum --check)
    mkdir "$stage/release"
    tar --zstd --extract --file="$stage/$asset" --directory="$stage/release" --no-same-owner --no-same-permissions
    rm -- "$stage/$asset"
    [[ -x $stage/release/bin/ollama ]] || fail "Expected bin/ollama in the release archive"
    mv "$stage/release" "$install_dir/$version"
  fi
  [[ -x $install_dir/$version/bin/ollama ]] || fail "Pinned runtime directory is incomplete"
  ln -s "$version" "$install_dir/current"
fi

systemd-analyze verify "$source_dir/$service"
install -m 0644 "$source_dir/$service" "$unit_path"
systemctl daemon-reload
started=1
systemctl start "$service"
for attempt in {1..15}; do
  if curl --noproxy '*' --fail --silent --max-time 1 "$base_url/api/version"; then break; fi
  [[ $attempt != 15 ]] || fail "Ollama did not become ready"
  sleep 1
done
printf '\n'
pid=$(systemctl show -p MainPID --value "$service")
startup_logs=$(journalctl --no-pager -n 80 "_SYSTEMD_UNIT=$service" "_PID=$pid")
[[ $startup_logs == *'Ollama cloud disabled: true'* ]] || fail "Could not verify Ollama's local-only startup"

OLLAMA_HOST="$base_url" timeout --foreground 15m "$install_dir/current/bin/ollama" pull "$model"
check
systemctl enable "$service"
