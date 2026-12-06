import { type RouteSectionProps, createRouter, useNavigate } from "@solidjs/router";
import type { Status } from "@contract";
import { render } from "@solidjs/web";
import { For, Show, createSignal, onSettled } from "solid-js";
import { api, hasToken } from "./api";
import { AppContext, type AppState } from "./app-context";
import { ErrorText, errorMessage } from "./components/ui";
import { basename, tildify } from "./format";
import { FindPage } from "./pages/Find";
import { HistoryPage } from "./pages/History";
import { HomePage } from "./pages/Home";
import { PlacesPage } from "./pages/Places";
import { PlanPage } from "./pages/Plan";
import { RulesPage } from "./pages/Rules";
import { SensitivePage } from "./pages/Sensitive";
import { SettingsPage } from "./pages/Settings";
import { SetupLayout } from "./pages/Setup";
import { type Theme, setTheme, theme } from "./theme";
import "./styles.css";

const STATUS_EVERY_MS = 5000;

function Layout(props: RouteSectionProps) {
  const [status, setStatus] = createSignal<Status>();
  const [statusError, setStatusError] = createSignal<string>();
  // A failed call keeps the last status and shows its message above the page.
  const loadStatus = async () => {
    try {
      const next = await api.status();
      setStatusError(undefined);
      // The same object when nothing changed, so lists (and a question that is open) stay as they are.
      setStatus((last) => (last && JSON.stringify(last) === JSON.stringify(next) ? last : next));
    } catch (err) {
      setStatusError(errorMessage(err));
    }
  };

  // The agent changes plans through the CLI, so look again: every few seconds while the page is
  // visible, and when the user comes back to it.
  onSettled(() => {
    const visible = () => document.visibilityState === "visible";
    let timer: ReturnType<typeof setTimeout>;
    const tick = async () => {
      if (visible()) await loadStatus();
      timer = setTimeout(tick, STATUS_EVERY_MS);
    };
    void loadStatus();
    timer = setTimeout(tick, STATUS_EVERY_MS);
    const onVisible = () => visible() && void loadStatus();
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  });

  const app: AppState = {
    status,
    refreshStatus: () => void loadStatus(),
    tildify: (p) => tildify(p, status()?.userHome ?? ""),
  };
  const openPlans = () => status()?.openPlans.length ?? 0;
  // The plan pages belong to "Plans" in the menu.
  const onPlans = () => props.location.pathname === "/" || props.location.pathname.startsWith("/plans/");
  return (
    <AppContext value={app}>
      <div class="app">
        <aside class="sidebar">
          <div class="brand">
            <Logo />
            <span>tidybot</span>
          </div>
          <nav>
            <a href="/" class={{ active: onPlans() }}>
              <Icon name="plans" />
              Plans
              <Show when={openPlans()}>
                <span class="badge" title={`${openPlans()} waiting for review`}>
                  {openPlans()}
                </span>
              </Show>
            </a>
            <a href="/history">
              <Icon name="history" />
              History
            </a>
            <a href="/find">
              <Icon name="find" />
              Find
            </a>
            <a href="/setup">
              <Icon name="setup" />
              Setup
            </a>
          </nav>
          <div class="sidebar-foot">
            <Show when={status()?.project}>
              {(project) => (
                <div class="muted project" title={project()}>
                  Project <b>{basename(project())}</b>
                </div>
              )}
            </Show>
            <div class="foot-row">
              <ThemeSwitch />
              <a class="repo-link" href="https://github.com/mondaychen/tidybot" target="_blank" rel="noreferrer" title="tidybot on GitHub" aria-label="tidybot on GitHub">
                <svg viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
                  <path d="M8 0c4.42 0 8 3.58 8 8a8.013 8.013 0 0 1-5.45 7.59c-.4.08-.55-.17-.55-.38 0-.27.01-1.13.01-2.2 0-.75-.25-1.23-.54-1.48 1.78-.2 3.65-.88 3.65-3.95 0-.88-.31-1.59-.82-2.15.08-.2.36-1.02-.08-2.12 0 0-.67-.22-2.2.82-.64-.18-1.32-.27-2-.27-.68 0-1.36.09-2 .27-1.53-1.03-2.2-.82-2.2-.82-.44 1.1-.16 1.92-.08 2.12-.51.56-.82 1.28-.82 2.15 0 3.06 1.86 3.75 3.64 3.95-.23.2-.44.55-.51 1.07-.46.21-1.61.55-2.33-.66-.15-.24-.6-.83-1.23-.82-.67.01-.27.38.01.53.34.19.73.9.82 1.13.16.45.68 1.31 2.69.94 0 .67.01 1.3.01 1.49 0 .21-.15.45-.55.38A7.995 7.995 0 0 1 0 8c0-4.42 3.58-8 8-8Z" />
                </svg>
              </a>
            </div>
          </div>
        </aside>
        <div class="content">
          <Show when={(status()?.interrupted.length ?? 0) > 0 && props.location.pathname !== "/"}>
            <p class="warning">
              Some moves were cut off. Nothing can move or be undone until you check them.{" "}
              <a class="button" href="/">
                Check them
              </a>
            </p>
          </Show>
          <main>
            <ErrorText error={statusError()} />
            {/* With no status at all, the pages have nothing to show but "Loading…". */}
            <Show when={!statusError() || status()}>{props.children}</Show>
          </main>
        </div>
      </div>
    </AppContext>
  );
}

const ICONS = {
  plans: (
    <>
      <path d="M2.5 9.5 4.4 3.7a1 1 0 0 1 1-.7h5.2a1 1 0 0 1 1 .7l1.9 5.8V12a1 1 0 0 1-1 1h-9a1 1 0 0 1-1-1z" />
      <path d="M2.5 9.5h3l.7 1.5h3.6l.7-1.5h3" />
    </>
  ),
  history: (
    <>
      <circle cx="8" cy="8" r="5.5" />
      <path d="M8 5v3.2l2 1.3" />
    </>
  ),
  find: (
    <>
      <circle cx="7" cy="7" r="4.2" />
      <path d="m10.2 10.2 3.3 3.3" />
    </>
  ),
  setup: (
    <>
      <path d="M2.5 5h6m3 0h2m-11 6h2m3 0h6" />
      <circle cx="10" cy="5" r="1.5" />
      <circle cx="6" cy="11" r="1.5" />
    </>
  ),
  light: (
    <>
      <circle cx="8" cy="8" r="2.8" />
      <path d="M8 1.8v1.4m0 9.6v1.4M1.8 8h1.4m9.6 0h1.4M3.6 3.6l1 1m6.8 6.8 1 1m0-8.8-1 1m-6.8 6.8-1 1" />
    </>
  ),
  dark: <path d="M13.2 9.6A5.5 5.5 0 0 1 6.4 2.8a5.5 5.5 0 1 0 6.8 6.8z" />,
  system: (
    <>
      <rect x="2" y="3" width="12" height="8.2" rx="1.2" />
      <path d="M6 13.5h4M8 11.2v2.3" />
    </>
  ),
};

const THEMES: { value: Theme; label: string; icon: keyof typeof ICONS }[] = [
  { value: "light", label: "Light", icon: "light" },
  { value: "dark", label: "Dark", icon: "dark" },
  { value: "system", label: "Same as the system", icon: "system" },
];

/** Light, dark, or the same as the system. Saved in this browser. */
function ThemeSwitch() {
  return (
    <div class="theme-switch" role="group" aria-label="Theme">
      <For each={THEMES}>
        {(t) => (
          <button type="button" title={t.label} aria-label={t.label} aria-pressed={theme() === t.value ? "true" : "false"} onClick={() => setTheme(t.value)}>
            <Icon name={t.icon} />
          </button>
        )}
      </For>
    </div>
  );
}

/** A menu icon, drawn as a line in the color of the text around it. */
function Icon(props: { name: keyof typeof ICONS }) {
  return (
    <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
      {ICONS[props.name]}
    </svg>
  );
}

function Logo() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <defs>
        <linearGradient id="logo-fill" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stop-color="#4aa3ff" />
          <stop offset="1" stop-color="#0a6cf0" />
        </linearGradient>
      </defs>
      <rect width="24" height="24" fill="url(#logo-fill)" />
      <path d="M12 8.5V6" fill="none" stroke="#fff" stroke-width="1.6" stroke-linecap="round" />
      <circle cx="12" cy="5.4" r="1.3" fill="#fff" />
      <rect x="3.4" y="11.6" width="2" height="3.8" rx="1" fill="#fff" />
      <rect x="18.6" y="11.6" width="2" height="3.8" rx="1" fill="#fff" />
      <rect x="6" y="8.5" width="12" height="10" rx="3.2" fill="#fff" />
      <circle cx="9.7" cy="12.8" r="1.35" fill="#0a6cf0" />
      <circle cx="14.3" cy="12.8" r="1.35" fill="#0a6cf0" />
      <path d="M10.2 15.9h3.6" fill="none" stroke="#0a6cf0" stroke-width="1.2" stroke-linecap="round" />
    </svg>
  );
}

function NoToken() {
  return (
    <main class="alone">
      <section class="box">
        <h1 class="brand">
          <Logo />
          <span>tidybot</span>
        </h1>
        <p>
          This page needs the session key. Open the link that <code>tidybot ui</code> printed in your terminal.
        </p>
      </section>
    </main>
  );
}

const root = document.getElementById("app");
if (!root) throw new Error("#app is missing from index.html");

/** `/setup` shows its first tab. */
function SetupStart() {
  useNavigate()("/setup/places", { replace: true });
  return null;
}

function NoPage() {
  return (
    <p>
      No such page.{" "}
      <a class="button" href="/">
        Back to plans
      </a>
    </p>
  );
}

const Router = createRouter({
  routes: [
    { path: "/", component: HomePage },
    { path: "/plans/:id", component: PlanPage },
    { path: "/history", component: HistoryPage },
    { path: "/find", component: FindPage },
    {
      path: "/setup",
      component: SetupLayout,
      children: [
        { path: "/", component: SetupStart },
        { path: "/places", component: PlacesPage },
        { path: "/naming", component: RulesPage },
        { path: "/sensitive", component: SensitivePage },
        { path: "/more", component: SettingsPage },
      ],
    },
    { path: "*", component: NoPage },
  ],
});

render(
  () => (
    <Show when={hasToken()} fallback={<NoToken />}>
      <Router>{(props) => <Layout {...props} />}</Router>
    </Show>
  ),
  root,
);
