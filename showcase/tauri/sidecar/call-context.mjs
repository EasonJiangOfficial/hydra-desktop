import { credentialTurn } from './hardlimits-core.mjs';
import { secretSaid } from './leaves-mac.mjs';

export const safe = text => !!text && text.length <= 512 && !credentialTurn(text) && !secretSaid(text);
export function callContext() {
  let owner, playback, pending, turns = [];
  const clear = () => {
    owner?.signal.removeEventListener('abort', clear);
    owner = playback = pending = null;
    turns = [];
  };
  function bind(pair, signal, provider, model) {
    if (!pair || signal.aborted) return;
    if (owner?.pair !== pair || owner.signal !== signal || owner.provider !== provider || owner.model !== model) {
      clear();
      owner = { pair, signal, provider, model };
      signal.addEventListener('abort', clear, {once:true});
    }
    const active = owner;
    const previous = pending;
    return {
      begin(text) {
        if (owner === active) pending = safe(text) ? text : null;
      },
      read(text) {
        if (owner !== active) return '';
        const addition = previous && /^(?:and|also|plus|as well as)\b/i.test(text);
        const context = addition ? [...turns, {question:previous, interrupted:true}] : turns;
        return context.length ? JSON.stringify(context) : '';
      },
      recent() {
        return owner === active ? turns.map(({question,reply,app,interrupted}) => ({question,reply,...(app && {app}),...(interrupted && {interrupted})})) : [];
      },
      app() {
        return owner === active ? turns.at(-1)?.app : undefined;
      },
      record(text, reply, id, app) {
        if (owner !== active) return;
        pending = null;
        playback = null;
        if (!safe(text) || !safe(reply)) return;
        playback = id;
        turns = [...turns.slice(-5), {question:text.slice(0,512),reply:reply.slice(0,256), ...(safe(app) && {app})}];
      },
    };
  }
  function interrupt(id, heard) {
    const turn = turns.at(-1);
    if (turn && id && id === playback) {
      playback = null;
      turn.reply = heard && turn.reply.startsWith(heard) ? heard : '';
      turn.interrupted = true;
    }
  }
  function forget(texts) {
    if (texts.includes(pending)) pending = null;
    turns = turns.filter(({question}) => !texts.some(text => text.startsWith(question)));
  }
  return {clear,bind,interrupt,forget};
}
