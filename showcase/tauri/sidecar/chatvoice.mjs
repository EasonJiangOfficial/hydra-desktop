// Native speech and follow-up ownership for the authenticated Mac Chat bridge.
export function createChatVoice({ speak, stopVoice, playbackId, canSpeak, canListen, openTake, cancelTake, makeScope, send, mark, approvalChanged = () => {}, now = Date.now }) {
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
  const cut = (take) => {
    entry.stopped = true;
    if (entry.voice && playbackId() === entry.voice.id) {
      stopVoice(take ? { playback: entry.voice.id, take } : undefined);
    }
    if (entry.view.playing) publish({ playing: false });
  };

  return {
    begin(id) {
      if (entry?.id === id) return;
      if (entry) { closeTake(); cut(); }
      entry = { id, view: { id }, voice: null, ended: false, stopped: false, scope: null, take: null, doneMark: null, approval: null, approvalAck: null, takeApprovalAck: null, tapApprovalAck: null };
      approvalChanged(null);
      send(entry.view);
    },
    setApproval(id, scope) {
      if (entry?.id !== id || entry.approval === scope) return;
      entry.approval = scope;
      entry.approvalAck = scope === null ? null : makeScope();
      approvalChanged(entry.approvalAck);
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
      entry.tapApprovalAck = entry.approvalAck;
      publish({ interrupted: true, interruptedAt: now(), approvalScope: null });
      if (!canListen()) { publish({ unavailable: true }); return; }
      entry.scope = makeScope();
      if (!openTake(entry.scope)) { entry.scope = null; publish({ unavailable: true }); }
    },
    reset() {
      if (!entry) return;
      closeTake();
      cut();
      entry = null;
      approvalChanged(null);
      send(null);
    },
    dropCapture() { if (entry) closeTake(); },
    resendApproval() { approvalChanged(entry?.approvalAck ?? null); },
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
    claim({ via, playback, capture, take, capturedAt, chatApproval }) {
      const tap = via === 'chat_speech';
      if (tap) {
        if (!capture || entry?.scope !== capture || !take || entry.take) return false;
      } else {
        if ((via !== 'barge_name' && via !== 'barge_clap') || !owners.has(playback)) return undefined;
        if (!take || entry?.voice?.id !== playback || entry.stopped || entry.take || !canListen()) return false;
        cut(take);
      }
      entry.take = take;
      const eligible = chatApproval && chatApproval === entry.approvalAck && (!tap || chatApproval === entry.tapApprovalAck);
      entry.takeApprovalAck = eligible ? chatApproval : null;
      const startStamp = Number.isSafeInteger(capturedAt) && capturedAt > 0 && capturedAt <= now() ? { interruptedAt: capturedAt } : {};
      publish({ interrupted: true, approvalScope: eligible ? entry.approval : null, ...startStamp });
      return true;
    },
    heard(take, text) {
      if (entry?.take !== take || !take || entry.view.heard) return;
      const eligible = entry.takeApprovalAck && entry.takeApprovalAck === entry.approvalAck;
      publish({ approvalScope: eligible ? entry.approval : null, heard: { take, text } });
    },
    finishTake(take) {
      if (entry?.take !== take || !take) return;
      entry.scope = null;
      entry.take = null;
    },
    snapshot: () => entry?.view ?? null,
  };
}
