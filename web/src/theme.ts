import { createSignal } from "solid-js";

/** What the user picked in the sidebar. "system" follows the light or dark setting of the system. */
export type Theme = "light" | "dark" | "system";

/** The same key as in public/theme.js, which sets the theme before the first paint. */
const KEY = "tidybot.theme";
const systemDark = window.matchMedia("(prefers-color-scheme: dark)");

/** The user's pick, from this browser. Storage can be off (private windows), so it can fail. */
function load(): Theme {
  try {
    const v = localStorage.getItem(KEY);
    return v === "light" || v === "dark" ? v : "system";
  } catch {
    return "system";
  }
}

let picked = load();
const [theme, setPicked] = createSignal<Theme>(picked);
export { theme };

/**
 * The CSS reads data-theme on <html>: "light" or "dark", never "system". It reads `picked`, not the
 * signal: a signal that was just set still gives its old value until Solid flushes.
 */
function apply(): void {
  const t = picked;
  const dark = t === "dark" || (t === "system" && systemDark.matches);
  document.documentElement.dataset.theme = dark ? "dark" : "light";
}

export function setTheme(t: Theme): void {
  picked = t;
  setPicked(t);
  try {
    if (t === "system") localStorage.removeItem(KEY);
    else localStorage.setItem(KEY, t);
  } catch {
    // Not saved: the theme changes for this page, and the next page starts with the system's.
  }
  apply();
}

apply();
// With "system", the page changes when the system does (at sunset, say).
systemDark.addEventListener("change", apply);
