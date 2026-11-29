// Native speech and follow-up ownership for the authenticated Mac Chat bridge.
export function createChatVoice({ speak, stopVoice, playbackId, canSpeak, canListen, openTake, cancelTake, makeScope, send, mark, now = Date.now }) {
  let entry = null;
  const owners = new Map();
  const publish = (changes) => {
    entry.view = { ...entry.view, ...changes };
    send(entry.view);
  };
  const closeTake = () => {
    if (entry.scope || entry.take) cancelTake({ capture: entry.scope, take: entry.take });
    entry.scope = null;
    entry.take = null;
  };
  const cut = () => {
    entry.stopped = true;
    if (entry.voice && playbackId() === entry.voice.id) stopVoice();
    if (entry.view.playing) publish({ playing: false });
  };

  return {
    begin(id) {
      if (entry?.id === id) return;
      if (entry) { closeTake(); cut(); }
      entry = { id, view: { id }, voice: null, ended: false, stopped: false, scope: null, take: null, doneMark: null, approvals: [{ at: 0, scope: null }] };
      send(entry.view);
    },
    setApproval(id, scope) {
      if (entry?.id !== id || entry.approvals.at(-1)?.scope === scope) return;
      entry.approvals.push({ at: now(), scope });
      if (entry.approvals.length > 32) entry.approvals.shift();
    },
    end(id) {
      if (entry?.id !== id || entry.ended) return;
      entry.ended = true;
      entry.voice?.end();
    },
    queue(id, text) {
      if (entry?.id !== id || entry.ended || entry.stopped || entry.view.unavailable) return;
      if (!canSpeak()) { publish({ unavailable: true }); return; }
      if (!entry.voice) {
        entry.voice = speak();
        if (!entry.voice) { publish({ unavailable: true }); return; }
        owners.set(entry.voice.id, id);
        if (owners.size > 32) owners.delete(owners.keys().next().value);
      }
      entry.voice.say(text);
    },
    stop(id, listen) {
      if (entry?.id !== id) return;
      if (listen && (entry.scope || entry.take || entry.view.interrupted)) return;
      closeTake();
      cut();
      if (!listen) return;
      publish({ interrupted: true, interruptedAt: now(), approvalScope: entry.approvals.at(-1)?.scope ?? null });
      if (!canListen()) { publish({ unavailable: true }); return; }
      entry.scope = makeScope();
      if (!openTake(entry.scope)) { entry.scope = null; publish({ unavailable: true }); }
    },
    reset() {
      if (!entry) return;
      closeTake();
      cut();
      entry = null;
      send(null);
    },
    dropCapture() { if (entry) closeTake(); },
    sayFailed() {
      if (entry?.voice && playbackId() === entry.voice.id && !entry.stopped) {
        cut();
        publish({ unavailable: true });
      }
    },
    output(msg) {
      if (msg.stop && entry?.voice && !entry.stopped) {
        entry.stopped = true;
        if (entry.view.playing) publish({ playing: false });
      } else if (entry?.voice && entry.voice.id === msg.id && !entry.stopped) {
        if (msg.pcm && !entry.view.playing) publish({ playing: true });
        if (msg.end) {
          if (!entry.view.playing) { publish({ unavailable: true }); return; }
          entry.doneMark = msg.id + 'chat';
          mark(msg.id, entry.doneMark);
        }
      }
    },
    played(value) {
      if (entry?.doneMark && entry.doneMark === value && entry.view.playing) publish({ playing: false });
    },
    listenFailed(capture) {
      if (entry?.scope !== capture || !capture) return;
      entry.scope = null;
      publish({ unavailable: true });
    },
    // undefined is ordinary native orb input. false is retired Chat input, which must be discarded.
    claim({ via, playback, capture, take, capturedAt }) {
      if (via === 'chat_speech') {
        if (!capture || entry?.scope !== capture || !take || entry.take) return false;
      } else {
        if (via !== 'barge_name' || !owners.has(playback)) return undefined;
        if (!take || entry?.voice?.id !== playback || entry.stopped || entry.take || !canListen()) return false;
        cut();
        const knownTime = Number.isSafeInteger(capturedAt) && capturedAt > 0 && capturedAt <= now();
        // A newer web approval message can arrive before the helper's already-open take reaches the sidecar.
        const approval = knownTime ? entry.approvals.findLast(({ at }) => at < capturedAt) : null;
        publish({
          interrupted: true, approvalScope: approval?.scope ?? null,
          ...(knownTime ? { interruptedAt: capturedAt } : {}),
        });
      }
      entry.take = take;
      return true;
    },
    heard(take, text) {
      if (entry?.take !== take || !take || entry.view.heard) return;
      publish({ heard: { take, text } });
    },
    finishTake(take) {
      if (entry?.take !== take || !take) return;
      entry.scope = null;
      entry.take = null;
    },
    snapshot: () => entry?.view ?? null,
  };
}
