((travelling) => {
  const selector = '[data-testid="agent-orb"] canvas[data-slot="orb"]';
  const attribute = 'data-hydra-ring-cursor';
  if (typeof travelling === 'boolean') {
    if (travelling && !document.getElementById(attribute)) {
      const style = document.createElement('style');
      style.id = attribute;
      style.textContent = `html[${attribute}] ${selector} { visibility: hidden !important; }`;
      document.head.appendChild(style);
    }
    document.documentElement.toggleAttribute(attribute, travelling);
    return null;
  }
  const center = (element, dock = false) => {
    const hiddenByFlight = dock && document.documentElement.hasAttribute(attribute);
    const visible = hiddenByFlight ? element.parentElement : element;
    if (!visible || (visible.checkVisibility && !visible.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }))) return null;
    const {left, top, width, height} = element.getBoundingClientRect();
    const x = left + width / 2, y = top + height / 2;
    if (!(width > 0 && height > 0 && x >= 0 && y >= 0 && x < innerWidth && y < innerHeight)) return null;
    // Hydra Web's orb-math.ts and rings/engine.ts draw the rings inside a padded canvas.
    return dock ? [x, y, devicePixelRatio, Math.min(width, height) * 2 * 0.38] : [x, y];
  };
  for (const orb of document.querySelectorAll(selector)) {
    const dock = center(orb, true);
    if (!dock) continue;
    if (typeof travelling !== 'string') return dock;
    const path = travelling.split(/[?#]/)[0];
    let best = null, matched = 0;
    for (const item of document.querySelectorAll('[data-nav]')) {
      const href = item.dataset.nav.split(/[?#]/)[0];
      if (href.length <= matched || !(path === href || path.startsWith(href + '/'))) continue;
      const target = center(item);
      if (target) { best = target; matched = href.length; }
    }
    return best ? [...dock, ...best] : null;
  }
  return null;
})
