(() => {
  if (window.top !== window || location.origin !== "__HYDRA_ORIGIN__") return;
  const chrome = new CSSStyleSheet();
  chrome.replaceSync(`
    :root:has([data-shell="next"]) {
      --island-header-h: 40px;
      --rail-w: 94px;
    }
    [data-island-controls] [data-island-toggle="island"] {
      order: 1;
      margin-inline-end: var(--island-inset);
    }
  `);
  document.adoptedStyleSheets = [...document.adoptedStyleSheets, chrome];
})();
