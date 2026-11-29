import { internalHref } from './relayschema.mjs';
import { isRelativeWindowAction, requiresWindowUi, toUiAction } from './hydramcp.mjs';

/** The optional route report carries the pathname and an opaque identity for the app document. */
export function createHydraPage() {
  let current = null, documentId = null;
  return {
    report(path, windowUi, id) {
      current = typeof path === 'string' && !/[?#]/.test(path) && internalHref.safeParse(path).success ? path : null;
      if (windowUi !== undefined) {
        documentId = windowUi === true && typeof id === 'string' && /^[0-9a-f]{32}$/.test(id) ? id : null;
      }
    },
    acceptsWindowUi: () => documentId !== null,
    documentId: () => documentId,
    route: () => current,
    context() { return current ? `- Hydra window: ${current}\n` : ''; },
  };
}

/** The stamped bridge push used by the desktop window's existing agent controller. */
export function createWindowUi({ show, push, page, now = Date.now }) {
  let at = 0;
  return (raw, sequence) => {
    const action = toUiAction(raw);
    if (!action || (requiresWindowUi(action) && !page.acceptsWindowUi())) return false;
    const stamp = Math.max(now(), at + 1);
    let uiFence;
    if (action.kind === 'navigate' && action.soft === true) {
      const path = page.route();
      if (!path || !sequence) return false;
      uiFence = { documentId: page.documentId(), path, anchor: stamp };
    } else if (isRelativeWindowAction(action)) {
      uiFence = sequence?.desktopAnchor();
      if (uiFence && uiFence.documentId !== page.documentId()) return false;
    }
    if (action.kind === 'navigate' || (action.kind === 'openPanel' && !uiFence)) show();
    // The page deduplicates pushes by this stamp, including several actions in one tool result.
    at = stamp;
    push({ ui: { ...action, at }, ...(uiFence && { uiFence }) });
    if (action.kind === 'navigate' && uiFence) sequence.bindDesktopAnchor(uiFence);
    return true;
  };
}
