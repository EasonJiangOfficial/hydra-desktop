import { internalHref } from './relayschema.mjs';
import { isRelativeWindowAction, requiresWindowUi, toUiAction } from './hydramcp.mjs';

/** The optional route report carries the pathname and an opaque identity for the app document. */
export function createHydraPage() {
  let current = null, documentId = null, revision = 0;
  return {
    report(path, windowUi, id) {
      const next = typeof path === 'string' && !/[?#]/.test(path) && internalHref.safeParse(path).success ? path : null;
      const nextId = windowUi === undefined ? documentId
        : windowUi === true && typeof id === 'string' && /^[0-9a-f]{32}$/.test(id) ? id : null;
      if (current !== next || documentId !== nextId) revision += 1;
      current = next;
      documentId = nextId;
    },
    acceptsWindowUi: () => documentId !== null,
    documentId: () => documentId,
    route: () => current,
    target: () => current && documentId ? { documentId, path: current, revision } : null,
    context() { return current ? `- Hydra window: ${current}\n` : ''; },
  };
}

/** The stamped bridge push used by the desktop window's existing agent controller. */
export function createWindowUi({ show, push, page, now = Date.now }) {
  let at = 0;
  const send = (raw, sequence, delivery) => {
    const action = toUiAction(raw);
    if (!action || (delivery && !delivery.isCurrent()) || (requiresWindowUi(action) && !page.acceptsWindowUi())) return false;
    const stamp = Math.max(now(), at + 1);
    const start = delivery?.start;
    let uiFence = start && { documentId: start.documentId, path: start.path };
    if (action.kind === 'navigate' && action.soft === true) {
      const path = page.route();
      if (!path || !sequence) return false;
      uiFence = { documentId: page.documentId(), path, anchor: stamp };
    } else if (isRelativeWindowAction(action) || (action.kind === 'refresh' && delivery)) {
      const anchor = delivery?.anchor() ?? (isRelativeWindowAction(action) ? sequence?.desktopAnchor() : undefined);
      if (anchor) {
        if (anchor.fence.documentId !== page.documentId() || ![anchor.fence.path, anchor.destination].includes(page.route())) {
          sequence?.invalidateNavigation();
          return false;
        }
        uiFence = anchor.fence;
      }
    }
    if (requiresWindowUi(action) && !uiFence) {
      const target = page.target();
      if (!target) return false;
      uiFence = { documentId: target.documentId, path: target.path };
    }
    if (action.kind === 'navigate' || (action.kind === 'openPanel' && !uiFence?.anchor)) show();
    // The page deduplicates pushes by this stamp, including several actions in one tool result.
    at = stamp;
    push({ ui: { ...action, at }, ...(uiFence && { uiFence }) });
    if (action.kind === 'navigate' && action.soft) {
      const anchor = { fence: uiFence, destination: new URL(action.href, 'https://hydra.invalid').pathname };
      sequence.bindDesktopAnchor(anchor);
      delivery?.bindNavigation(anchor);
    }
    return true;
  };
  // Each RPC result keeps the target captured before its first call, including an approved replay.
  send.captureDelivery = () => {
    const start = page.target();
    let navigation;
    return {
      start,
      anchor: () => navigation,
      bindNavigation: (anchor) => { navigation = anchor; },
      isCurrent() {
        const current = page.target();
        if (!start || !current) return start === current;
        return start.documentId === current.documentId && (
          start.revision === current.revision ||
          (navigation && current.revision === start.revision + 1 && current.path === navigation.destination)
        );
      },
    };
  };
  return send;
}
