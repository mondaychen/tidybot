// Sets the theme before the first paint, so a dark page doesn't show light first.
// It is a file and not an inline script: the page's content security policy allows only files from
// its own origin. It is a classic script and not a module, so it runs before the page is drawn.
// src/theme.ts does the same after this, and keeps it current. Keep the two in step.
(function () {
  var pick;
  try {
    pick = localStorage.getItem("tidybot.theme");
  } catch (e) {
    // Storage can be off (private windows): follow the system.
  }
  var dark = pick === "dark" || (pick !== "light" && matchMedia("(prefers-color-scheme: dark)").matches);
  document.documentElement.dataset.theme = dark ? "dark" : "light";
})();
