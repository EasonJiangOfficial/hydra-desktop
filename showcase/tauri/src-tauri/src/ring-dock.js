((travelling) => {
  const selector = '[data-testid="agent-orb"] canvas[data-slot="orb"]';
  if (typeof travelling === 'boolean') {
    const attribute = 'data-hydra-ring-cursor';
    if (travelling && !document.getElementById(attribute)) {
      const style = document.createElement('style');
      style.id = attribute;
      style.textContent = `html[${attribute}] ${selector} { visibility: hidden !important; }`;
      document.head.appendChild(style);
    }
    document.documentElement.toggleAttribute(attribute, travelling);
    return null;
  }
  const center = element => {
    if (element.checkVisibility && !element.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) return null;
    const {left, top, width, height} = element.getBoundingClientRect();
    const x = left + width / 2, y = top + height / 2;
    return width > 0 && height > 0 && x >= 0 && y >= 0 && x < innerWidth && y < innerHeight ? [x, y] : null;
  };
  for (const orb of document.querySelectorAll(selector)) {
    const dock = center(orb);
    if (!dock) continue;
    if (typeof travelling !== 'string') return [...dock, devicePixelRatio];
    const path = travelling.split(/[?#]/)[0];
    let best = null, matched = 0;
    for (const item of document.querySelectorAll('[data-nav]')) {
      const href = item.dataset.nav.split(/[?#]/)[0];
      if (href.length <= matched || !(path === href || path.startsWith(href + '/'))) continue;
      const target = center(item);
      if (target) { best = target; matched = href.length; }
    }
    return best ? [...dock, devicePixelRatio, ...best] : null;
  }
  return null;
})
