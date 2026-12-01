import type { RouteSectionProps } from "@solidjs/router";
import { Show } from "solid-js";
import { useApp } from "../app-context";
import { PathText } from "../components/ui";

/** Everything the user sets up once and changes rarely, under one menu item. */
export function SetupLayout(props: RouteSectionProps) {
  const app = useApp();
  return (
    <>
      <h1>Setup</h1>
      <Show when={app.status()?.project}>
        {(project) => (
          <p class="muted">
            You started tidybot in the project <PathText path={project()} />. Here, its places and settings are used in place of your global ones. Its rules and
            sensitive-file rules are added to the global ones.
          </p>
        )}
      </Show>
      <nav class="tabs">
        <a href="/setup/places">Places</a>
        <a href="/setup/naming">Naming and rules</a>
        <a href="/setup/sensitive">Sensitive files</a>
        <a href="/setup/more">More settings</a>
      </nav>
      {props.children}
    </>
  );
}
