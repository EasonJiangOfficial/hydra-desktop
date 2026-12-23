const PCM = 'AAAA';

/** Google hearing the microphone, with its events in the order recorded from gemini-live-1 on 2026-12-23. */
export function google() {
  const links = [];
  let n = 0;
  class Socket {
    constructor() { Object.assign(this, { got: [], open: true }); links.push(this); setTimeout(() => this.onopen?.(), 1); }
    emit(event) { if (this.open) this.onmessage?.({ data: JSON.stringify(event) }); }
    close(code = 1000, reason = '') { if (!this.open) return; this.open = false; setTimeout(() => this.onclose?.({ code, reason }), 0); }
    send(raw) {
      const event = JSON.parse(raw);
      this.got.push(event);
      if (event.event_type === 'interaction.create') setTimeout(() => this.emit({ event_type: 'interaction.created', interaction_id: `v1_${links.length}` }), 1);
      if (event.event_type === 'interaction.connect') setTimeout(() => this.emit({ event_type: 'interaction.connected' }), 1);
      if (event.event_type === 'function_result') { this.results = [...(this.results ?? []), event]; this.onresult?.(event); }
      if (event.event_type === 'input') this.words = [...(this.words ?? []), event.content[0].text];
    }
    status(status) { this.emit({ event_type: 'interaction.status_update', status }); }
    /** They begin to speak, and what Google understood once they pause. */
    starts() { this.user = `u${++n}`; this.status('in_progress'); this.emit({ event_type: 'output.transcript.start', transcript_id: this.user, source: 'user' }); }
    hears(text) { this.emit({ event_type: 'output.transcript.delta', transcript_id: this.user, transcription_type: 'final', text }); this.emit({ event_type: 'output.transcript.stop', transcript_id: this.user }); }
    says(text) { const id = `m${++n}`; this.emit({ event_type: 'output.audio.start' }); this.emit({ event_type: 'output.transcript.start', transcript_id: id, source: 'model' }); this.emit({ event_type: 'output.transcript.delta', transcript_id: id, transcription_type: 'final', text }); this.emit({ event_type: 'output.audio.append', data: PCM }); }
    ends() { this.emit({ event_type: 'output.audio.stop' }); this.status('idle'); }
    calls(name, args, call_id = `c${++n}`) { this.emit({ event_type: 'function_call', call_id, name, arguments: args }); this.status('requires_action'); return call_id; }
    result() { return new Promise((done) => { this.onresult = done; }); }
    get frames() { return this.got.filter((e) => e.event_type === 'input.audio.append').length; }
  }
  return { links, Socket };
}
