import type { PlanSummary } from "@contract";
import { For, Loading, Show, createMemo } from "solid-js";
import { api } from "../api";
import { useApp } from "../app-context";
import { PlanFacts, UndoPlan } from "../components/plan-facts";
import { Recovery } from "../components/recovery";
import { Loaded } from "../components/ui";
import { basename, planStatus } from "../format";

/** The start page: what needs the user now (plans to review, cut-off moves), and the last plan applied. */
export function HomePage() {
  const app = useApp();
  return (
    <Loaded value={app.status()}>
      {(s) => (
        <>
          <Recovery />
          <Show when={s().places === 0}>
            <section class="box attention">
              <h2>Set up places first</h2>
              <p>
                Places are the folders your files go to. Ask your agent to set up tidybot (<code>tidybot guide onboard</code>), or add places yourself.
              </p>
              <a class="button" href="/setup/places">
                Add places
              </a>
            </section>
          </Show>

          <h1>Plans to review</h1>
          <Show
            when={s().openPlans.length}
            fallback={
              <p class="empty">
                Nothing to review. Ask your agent to tidy a folder, such as <em>"tidy my Downloads"</em>. Its plan shows up here, and nothing moves until you
                apply it.
              </p>
            }
          >
            <div class="cards">
              <For each={s().openPlans}>
                {(p) => (
                  <a class="card" href={`/plans/${p.id}`}>
                    <strong>Tidy {basename(p.source)}</strong>
                    <PlanFacts plan={p} />
                    <span class="go">
                      <svg viewBox="0 0 10 10" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                        <path d="m3.5 1.5 3.5 3.5-3.5 3.5" />
                      </svg>
                    </span>
                  </a>
                )}
              </For>
            </div>
          </Show>

          <LastApplied />
        </>
      )}
    </Loaded>
  );
}

/** The plan applied last, with the same facts and undo as on History and on the plan's page. */
function LastApplied() {
  const app = useApp();
  // Reloads when the status changes: after an apply or an undo.
  const plans = createMemo(() => {
    app.status();
    return api.plans.list({ all: true });
  });
  const last = createMemo(() =>
    plans().reduce<PlanSummary | undefined>(
      (best, p) => (p.appliedAt && (!best?.appliedAt || p.appliedAt > best.appliedAt) ? p : best),
      undefined,
    ),
  );
  // Its own boundary, so the page shows before the list of plans arrives.
  return (
    <Loading>
      <Show when={last()}>
        {(p) => (
          <>
          <div class="head section-head">
            <h2>Last applied</h2>
            <a class="button quiet" href="/history">
              Show past plans
            </a>
          </div>
          <section class="box">
            <div class="head">
              <h2>
                Tidy {basename(p().source)} <span class="tag">{planStatus(p())}</span>
              </h2>
              <a class="button" href={`/plans/${p().id}`}>
                Details
              </a>
            </div>
            <PlanFacts plan={p()} />
            <div class="row">
              <UndoPlan planId={p().id} counts={p().counts} onUndone={app.refreshStatus} />
            </div>
          </section>
          </>
        )}
      </Show>
    </Loading>
  );
}
