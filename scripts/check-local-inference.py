#!/usr/bin/env python3
"""Run one bounded text prompt against the VPS's private Ollama service."""

import json
import subprocess
import sys
from urllib.request import ProxyHandler, Request, build_opener

BASE_URL = "http://127.0.0.1:11434"
SERVICE = "hydra-local-inference.service"
OTHER_SERVICES = ("hydra-brain.service", "coturn.service")
CLIENT = build_opener(ProxyHandler({}))


def get_json(path, payload=None):
    request = Request(BASE_URL + path)
    if payload is not None:
        request.add_header("Content-Type", "application/json")
        request.data = json.dumps(payload).encode()
    with CLIENT.open(request, timeout=90) as response:
        return json.load(response)


def active_pids():
    pids = []
    for service in OTHER_SERVICES:
        state = subprocess.check_output(
            ["systemctl", "show", "-p", "ActiveState", "-p", "MainPID", service], text=True
        )
        properties = dict(line.split("=", 1) for line in state.splitlines())
        pid = int(properties["MainPID"])
        if properties["ActiveState"] != "active" or pid <= 0:
            raise SystemExit(f"{service} is unavailable")
        pids.append(pid)
    return pids


def main(model, digest, expected_version):
    pids_before = active_pids()
    listeners = subprocess.check_output(["ss", "-H", "-ltn", "sport = :11434"], text=True)
    if [line.split()[3] for line in listeners.splitlines()] != ["127.0.0.1:11434"]:
        raise SystemExit("Expected exactly one local listener at 127.0.0.1:11434")

    version = get_json("/api/version")["version"]
    if f"v{version}" != expected_version:
        raise SystemExit(f"Expected Ollama {expected_version}, got {version}")
    installed = get_json("/api/tags")["models"]
    if not any(entry["name"] == model and entry["digest"] == digest for entry in installed):
        raise SystemExit(f"Expected {model} with manifest {digest}")

    result = get_json("/api/chat", {
        "model": model,
        "messages": [{"role": "user", "content": "In one short sentence, explain why the sky looks blue."}],
        "stream": False,
        "think": False,
        "keep_alive": 0,
        "options": {"num_ctx": 2048, "num_predict": 48, "num_thread": 1, "temperature": 0},
    })
    content = result.get("message", {}).get("content", "").strip()
    tokens = result.get("eval_count", 0)
    nanoseconds = result.get("eval_duration", 0)
    if result.get("done") is not True or not content or tokens <= 0 or nanoseconds <= 0:
        raise SystemExit("Ollama returned no completed, measurable text reply")
    if pids_before != active_pids():
        raise SystemExit("A co-hosted service restarted during inference")

    print(f"Ollama {version}; {model} ({digest[:12]})", flush=True)
    print(content, flush=True)
    print(f"{tokens} output tokens at {tokens * 1e9 / nanoseconds:.2f} tokens/s", flush=True)
    print(f"Load {result['load_duration'] / 1e9:.2f}s; total {result['total_duration'] / 1e9:.2f}s", flush=True)
    print("Hydra brain and coturn stayed active with the same PIDs", flush=True)
    subprocess.run(["systemctl", "show", "-p", "MemoryCurrent", "-p", "MemoryPeak", "-p", "CPUQuotaPerSecUSec", SERVICE], check=True)


if __name__ == "__main__":
    main(*sys.argv[1:])
