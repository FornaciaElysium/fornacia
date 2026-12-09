// Runs before the first paint. On the marketing pages the wording starts hidden and the swarm of
// cursors builds it in (components/Swarm.tsx); the prerendered HTML must not flash first.
(function () {
  var d = document.documentElement;
  // same test as isAppPath in src/lib/seo.ts: /app and below, but not /apple
  if (/^\/app(\/|$)/i.test(location.pathname)) return;
  if (window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  d.classList.add("swarm-boot");
  // if the app never starts (blocked script, old browser), never leave the page blank
  setTimeout(function () {
    if (!window.__fx) d.classList.remove("swarm-boot");
  }, 4000);
})();
