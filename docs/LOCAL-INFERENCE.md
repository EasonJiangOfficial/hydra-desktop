# Private inference on the Hydra VPS

The VPS runs `huihui_ai/qwen3.5-abliterated:4B` for local text inference. The Ollama API listens on `127.0.0.1:11434` on the VPS. The service starts at boot after a verified install. Its separate systemd user owns the model store, cloud features are disabled, and CPU and memory limits reserve resources for the brain and TURN relay.

## Provision or verify

Copy `deploy-local-inference.sh`, `check-local-inference.py`, and `hydra-local-inference.service` from `scripts/` to the same directory on the VPS. Run the installer from the host's authorized admin shell.

```sh
sudo bash deploy-local-inference.sh
```

The installer requires x86-64 Linux, cgroup v2 with CPU and memory controllers, two cores, 6 GiB of available RAM, and 8 GiB of free disk space under both `/opt` and `/var/lib`. It verifies the GitHub release archive and Ollama model manifest against the SHA-256 values in the script. Its files are confined to `/opt/hydra-local-inference`, `/var/lib/hydra-local-inference`, and its own systemd unit. A failed first run stops its unit. A retry can reuse the verified runtime and model blobs.

Run the benchmark from the same directory on the VPS.

```sh
bash deploy-local-inference.sh --check
systemctl is-active hydra-local-inference.service hydra-brain.service coturn.service
ss -H -ltn 'sport = :11434'
```

The benchmark checks the listener, runtime version, and model manifest, then submits one ordinary text prompt. It reports Ollama's generation rate, cold load time, service memory peak, and whether the brain and TURN relay kept their process IDs during the prompt. The memory peak is for the entire service cgroup since startup and may include cached files from the initial model download.

On the installed two-core VPS, the first run generated 29 tokens at 7.60 tokens/s and completed in 26.69 seconds. A second run after download generated 29 tokens at 6.89 tokens/s and completed in 12.76 seconds, including 6.84 seconds to load the model. Peak service memory was 4.00 GiB, with zero cgroup max and OOM events. The brain and TURN relay retained their process IDs throughout both runs.

The paired Linux worker unloads the model after each request by default. The worker's optional `HYDRA_VPS_QWEN_WARM_REUSE=1` setting requests 15 seconds of retention when Linux reports at least 2 GiB of available memory before the request. Missing memory data or less headroom before a request selects immediate unload. After a warm-enabled reply the worker rechecks host memory. If the reserve is gone, the reading fails, or the stream stopped, the worker asks Ollama to release the runner using a 350 ms cleanup deadline. Ollama's 15-second expiry still applies if cleanup misses. The inference service's model, concurrency, CPU and memory limits still apply. This can save a reload for a nearby follow-up. The first request after expiry still loads the model and generation uses the same single thread.

When that same option is enabled, a fresh explicit switch to Qwen can also load the model before the first prompt. The owner settings write opens a 15-second, single-delivery offer for the sole online, paired, preload-capable Qwen brain. Startup, settings reads, and unmarked model writes cannot create one. The worker checks the inference cgroup's actual memory ceiling and requires host `MemAvailable` to cover that ceiling plus 2 GiB. A missing reading or a ceiling above the supported 4608 MiB skips the load. These readings estimate headroom. The inference cgroup limit remains the hard cap.

The worker uses Ollama v0.40.19's empty-messages chat request with the same runner options as regular chat. Ollama loads the model and skips generation. A matching turn can take over an already-dispatched load, then sends its one ordinary chat request. The adopted wait uses up to 15 seconds or one quarter of the turn budget, whichever is smaller. If loading stalls, the worker cancels and drains the load request before sending the prompt with the remaining turn budget. Selecting another model, loss of the paired poll, or an idle offer's expiry stops optional loading or releases a loaded idle runner. The 15-second Ollama keep-alive is the fallback if explicit cleanup misses.

For an authorized rollout check, compare time to first nonempty text, Ollama model-load duration and total reply time for identical private synthetic chats. Run a cold request, a first prompt after a new pick has loaded the model, a repeat within 15 seconds of the previous reply, and a repeat after expiry. Check host memory, inference cgroup memory events, and the brain and TURN processes during each run. Removing the worker setting restores immediate unload on subsequent requests.

## Private access

Clients running on the VPS use `http://127.0.0.1:11434`. From another machine with existing authorized SSH access, run the tunnel in its own terminal.

```sh
ssh -N -o ExitOnForwardFailure=yes -L 127.0.0.1:11435:127.0.0.1:11434 your-existing-vps-ssh-target
```

From a second terminal on that machine, check the forwarded endpoint.

```sh
curl --fail http://127.0.0.1:11435/api/version
```

The API trusts clients that reach it. Keep both ends of the forwarding loopback-only and share access through existing VPS controls.

## Enable Qwen in Hydra

Deploy the Web relay schema and its queue migration before enabling the updated Hydra worker. Set `HYDRA_VPS_QWEN=1` in the existing `hydra-brain.service` environment on the VPS and restart that service through its normal deployment path. The worker advertises Qwen only after it finds the pinned model in Ollama. A paired worker can run Qwen while Claude is signed out. Ordinary Claude turns continue to use Claude-capable workers.

On Mac, open **Settings → This Mac → Model → Default model**. Choose **Qwen3.5 4B · This Mac** to run Desktop Ask and native voice transcripts with the matching Ollama model on this Mac. This connects the built-in loopback Ollama endpoint. If the model is missing, Hydra keeps the previous selection. A saved Mac selection stays local when Ollama goes offline. Reopen Ollama to resume. Web chat (including the embedded page), phone and routines keep their account settings. A later change of the account model replaces the native override.

Choose **Qwen3.5 4B · VPS** to switch back to the shared account model. Qwen accepts typed text and voice transcripts through the paired relay. Open a text-only conversation for Qwen and choose a different model for attachments or tool actions. Switching the local inference service off removes Qwen from the available choices. An existing Qwen selection stays visible as offline.

## Roll back

```sh
sudo systemctl disable --now hydra-local-inference.service
systemctl is-active hydra-brain.service coturn.service
ss -H -ltn 'sport = :11434'
```

The rollback leaves the release and model files in place for an authorized restart. Software and weight origins are [the pinned Ollama release](https://github.com/ollama/ollama/releases/tag/v0.40.19) and [the published model tag](https://ollama.com/huihui_ai/qwen3.5-abliterated:4B).
