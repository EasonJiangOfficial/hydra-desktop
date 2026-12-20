(() => {
  const orb = [...document.querySelectorAll('[data-testid="agent-orb"] canvas[data-slot="orb"]')]
    .find(node => node.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }));
  if (!orb) return null;
  const {left, top, width, height} = orb.getBoundingClientRect();
  const x = left + width / 2, y = top + height / 2;
  if (x < 0 || y < 0 || x >= innerWidth || y >= innerHeight) return null;
  return [x, y, devicePixelRatio];
})()
