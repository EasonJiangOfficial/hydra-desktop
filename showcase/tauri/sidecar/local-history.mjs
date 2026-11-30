// Hydra's canonical chat is authoritative when a message has been deleted. A local session can
// contain provider-only state (tool outputs, summaries, attachments) derived from an older version.
export function matchesLocalHistory(stamp, history, pairBinding) {
  return !!stamp && !!history && stamp.pairBinding === pairBinding
    && stamp.threadId === history.threadId && stamp.historyRevision === history.historyRevision;
}

export function replaceLocalHistory(session, history, pairBinding) {
  session.messages = history.history.flatMap(({ role, text }) => {
    if (!text.trim()) return [];
    return [role === 'user' ? { role, content: text } : { role, content: [{ type: 'text', text }] }];
  });
  session.sharedHistory = { pairBinding, threadId: history.threadId, historyRevision: history.historyRevision };
  delete session.contextFold;
  delete session.contextUsage;
}
