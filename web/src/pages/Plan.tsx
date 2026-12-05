import type { ApplyPreview, ApplyResult, ItemState, PlaceInfo, Plan, PlanContext, PlanItem } from "@contract";
import { useParams } from "@solidjs/router";
import { For, Show, createEffect, createMemo, createProjection, createSignal, onSettled, refresh } from "solid-js";
import { api } from "../api";
import { useApp } from "../app-context";
import { ReopenPlan, UndoPlan } from "../components/plan-facts";
import { ApplyResultView } from "../components/results";
import { ConfirmButton, ErrorText, Loaded, PathText, createAction, errorMessage } from "../components/ui";
import { basename, countsText, dateTime, describeTrash, isDone, listing, planStatus, plural, relative, when } from "../format";
import { Desk, type DeskHandle } from "../plan/Desk";
import { type PickAt, Picker } from "../plan/Picker";
import { type Drawer, KEEP, TRASH, askOf, drawerOf, drawers, isMine, isUndecided, moveTo, nameOf, tint } from "../plan/model";
import "../plan/plan.css";

export function PlanPage() {
  const params = useParams<{ id: string }>();
  const app = useApp();
  // Writable: a change sends back the new plan, which shows at once.
  const [plan, setPlan] = createSignal(() => api.plans.get({ id: params.id }));
  const places = createMemo(() => api.places.list());

  /** After a change: show the plan the server sent back, and update the counts in the header. */
  const updated = (p: Plan) => {
    setPlan(p);
    app.refreshStatus();
  };
  /** After an undo, which changes the history but not the plan file: get the plan's new counts. */
  const reload = () => {
    void refresh(plan);
    app.refreshStatus();
  };

  return <Loaded value={plan()}>{(p) => <PlanView plan={p()} places={places().places} onChange={updated} onReload={reload} />}</Loaded>;
}

/** What a file was before a change, to undo it. Copied, because the plan's items change in place. */
const stateOf = (item: PlanItem): ItemState => ({
  file: item.file,
  place: item.place,
  destination: item.destination,
  delete: item.delete,
  newName: item.newName,
  status: item.status === "skipped" ? "skipped" : "pending",
  note: item.note,
});

function PlanView(props: { plan: Plan; places: PlaceInfo[]; onChange: (plan: Plan) => void; onReload: () => void }) {
  const app = useApp();
  // A store matched by file keeps each row when the plan reloads.
  const state = createProjection(() => structuredClone(props.plan), null, { key: "file" });
  const plan = () => state;
  const editable = () => plan().state === "open" && !plan().discarded;
  const src = () => basename(plan().source);
  const trash = () => app.status()?.trash ?? { enabled: false as const, reason: "unknown" };
  const trashTarget = () => {
    const t = trash();
    return t.enabled ? (t.target === "system" ? "System Trash" : app.tildify(t.target)) : "off";
  };
  const shelf = createMemo(() => drawers(plan(), props.places, { tildify: app.tildify, trashTarget: trashTarget(), open: plan().state === "open" }));
  const drawer = (key: string) => shelf().find((d) => d.key === key);

  let desk: DeskHandle | undefined;
  /** Select mode: clicks select files, and the bar moves them together. It stays on until "Done". */
  const [selecting, setSelecting] = createSignal(false);
  const [selected, setSelected] = createSignal<ReadonlySet<string>>(new Set());
  const [recent, setRecent] = createSignal<string[]>([]);
  const [picking, setPicking] = createSignal<{ files: string[]; at: PickAt }>();
  const [toast, setToast] = createSignal<{ text: string; undo?: () => void }>();
  const [error, setError] = createSignal<string>();
  const [busy, setBusy] = createSignal(false);
  const [finish, setFinish] = createSignal<{ result: ApplyResult; decided: number }>();
  /** Files the user decided, counted before apply. */
  let decided = 0;

  // Files that left the plan, or can no longer change, leave the selection.
  createEffect(
    () => ({ ok: new Set(plan().items.filter((i) => editable() && !isDone(i)).map((i) => i.file)), selected: selected() }),
    ({ ok, selected }) => {
      if ([...selected].some((f) => !ok.has(f))) setSelected(new Set([...selected].filter((f) => ok.has(f))));
    },
  );
  // Select mode starts and stops with no file selected. A plan that can no longer change has no select mode.
  const selectMode = (on: boolean) => {
    setSelected(new Set<string>());
    setPicking(undefined);
    setSelecting(on);
  };
  createEffect(editable, (ok) => {
    if (!ok && selecting()) selectMode(false);
  });
  const select = (files: string[], mode: "toggle" | "add" | "only") => {
    const next = new Set(mode === "only" ? [] : selected());
    for (const f of files) {
      if (mode === "toggle" && next.has(f)) next.delete(f);
      else next.add(f);
    }
    setSelected(next);
  };

  let toastTimer: ReturnType<typeof setTimeout> | undefined;
  const say = (text: string, undo?: () => void) => {
    clearTimeout(toastTimer);
    setToast({ text, undo });
    toastTimer = setTimeout(() => setToast(undefined), 6000);
  };
  onSettled(() => () => clearTimeout(toastTimer));

  /** Call the server; on success show the new plan. Errors show in the bar. */
  const call = async (fn: () => Promise<Plan>): Promise<boolean> => {
    setBusy(true);
    setError(undefined);
    try {
      props.onChange(await fn());
      return true;
    } catch (err) {
      setError(errorMessage(err));
      return false;
    } finally {
      setBusy(false);
    }
  };
  const send = (files: string[], key: string) => {
    const m = moveTo(key);
    return "skip" in m ? api.plans.skip({ planId: plan().id, files }) : api.plans.retarget({ planId: plan().id, files, target: m.target });
  };
  const where = (key: string) => (key === KEEP ? `stays in ${src()}` : key === TRASH ? "deleted" : `→ ${drawer(key)?.name ?? key.replace(/^(place|path):/, "")}`);

  const move = async (items: PlanItem[], key: string): Promise<boolean> => {
    if (!items.length) return true;
    const before = items.map(stateOf);
    const undoable = items.every((i) => i.status === "pending" || i.status === "skipped");
    const files = items.map((i) => i.file);
    const held = items.length === 1 ? desk?.holdAsk(files[0] as string, key) : undefined;
    const ok = await call(async () => {
      const p = await send(files, key);
      await held?.ready;
      return p;
    });
    held?.done(ok);
    if (!ok) return false;
    if (key !== KEEP) setRecent([key, ...recent().filter((k) => k !== key)].slice(0, 3));
    setSelected(new Set<string>());
    const what = items.length === 1 ? nameOf(items[0] as PlanItem) : plural(items.length, "file");
    say(`${what} ${where(key)}`, undoable ? () => void restore(before) : undefined);
    if (!held && items.length === 1) desk?.flash(files[0] as string);
    return true;
  };
  /** Undo a change: each file gets back where it went, its name, and whether it needs your call. */
  const restore = async (before: ItemState[]) => {
    setToast(undefined);
    if (!(await call(() => api.plans.restore({ planId: plan().id, items: before })))) return;
    say(before.length === 1 ? `${basename(before[0]?.file ?? "")}: undone` : `${plural(before.length, "file")}: undone`);
  };
  const rename = async (item: PlanItem, name: string | null) => {
    const before = [stateOf(item)];
    const undoable = item.status === "pending" || item.status === "skipped";
    // The server can change the name (the extension stays, some characters can't be in a name): show the name it kept.
    let kept = name;
    const held = desk?.holdAsk(item.file);
    const ok = await call(async () => {
      const p = await api.plans.retarget({ planId: plan().id, files: [item.file], target: { name } });
      const now = p.items.find((i) => i.file === item.file);
      if (now) kept = nameOf(now);
      await held?.ready;
      return p;
    });
    held?.done(ok);
    if (ok) {
      say(name ? `Renamed to ${kept}` : `${basename(item.file)} keeps its name`, undoable ? () => void restore(before) : undefined);
      if (!held) desk?.flash(item.file);
    }
    return ok;
  };
  const putBack = async (item: PlanItem) => {
    setBusy(true);
    setError(undefined);
    try {
      const r = await api.history.undo({ ids: [item.operationId ?? ""] });
      const failed = r.failed[0];
      if (failed) throw new Error(failed.error);
      say(`Put back ${basename(item.file)}`);
      props.onReload();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };
  const discard = createAction(() => api.plans.discard({ planId: plan().id }), props.onChange);

  const byFile = createMemo(() => new Map(plan().items.map((i) => [i.file, i])));
  const pickFiles = () => (picking()?.files ?? []).flatMap((f) => byFile().get(f) ?? []);

  // ---------------------------------------------------------------- apply

  const [confirming, setConfirming] = createSignal<ApplyPreview>();
  const preview = createAction(() => api.plans.preview({ planId: plan().id }), setConfirming);
  // The question shows the plan as it was when it opened. A change to the plan closes it.
  const planned = createMemo(() => JSON.stringify(plan().items.map((i) => [i.file, i.status, i.destination, i.delete, i.newName])));
  createEffect(planned, () => setConfirming(undefined), { defer: true });
  const apply = createAction(
    async () => {
      const p = confirming();
      decided = plan().items.filter(isMine).length;
      setConfirming(undefined);
      setPicking(undefined);
      try {
        // The files fly while the server moves them. A file with the same name as one that is already
        // there gets a number: that is the choice with a ring ("Keep both").
        const [done] = await Promise.all([api.plans.apply({ planId: plan().id, onConflict: "rename", revision: p?.revision }), desk?.flow()]);
        return done;
      } catch (err) {
        desk?.settle();
        if ((err as { code?: unknown }).code === "plan_changed") props.onReload();
        throw err;
      }
    },
    ({ result, plan: next }) => {
      setFinish({ result, decided });
      props.onChange(next);
    },
  );

  const asks = () => plan().items.filter((i) => editable() && askOf(i)).length;
  /** Asks with no ring: if you don't answer, nothing is decided and the file stays. */
  const undecided = () => plan().items.filter((i) => editable() && isUndecided(askOf(i))).length;
  const places = () => shelf().filter((d) => d.key !== KEEP && d.key !== TRASH && d.count > 0);
  /** The files that "Select all" selects: the ones the list shows, if they can change. */
  const selectable = () =>
    (desk?.matching() ?? []).filter((f) => {
      const item = byFile().get(f);
      return !!item && !isDone(item);
    });
  const toApply = () => plan().counts.toMove + plan().counts.toDelete + plan().items.filter((i) => askOf(i) === "clash").length;

  /** In select mode, "Move to…" in the bar opens the picker for all the selected files. */
  const changeSelection = (e: MouseEvent) => {
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
    setPicking({ files: [...selected()], at: { x: r.left, y: r.top - 420 } });
  };

  return (
    <div class="plan-page">
      <a class="back button quiet" href="/">
        <svg viewBox="0 0 10 10" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <path d="M6.5 1.5 3 5l3.5 3.5" />
        </svg>
        Plans
      </a>
      <div class="plan-top">
        <h1>
          Tidy {src()} <span class={`tag ${plan().state}`}>{planStatus(plan())}</span>
        </h1>
        <span class="plan-facts">
          <Show when={plan().state === "open"} fallback={countsText(plan().counts)}>
            <b>{plural(plan().counts.total, "file")}</b> · <b>{plural(places().length, "place")}</b>
            <Show when={plan().counts.toDelete}> · <b>{plan().counts.toDelete}</b> to delete</Show>
          </Show>
        </span>
      </div>
      <div class="muted small plan-meta">
        <PathText path={plan().source} /> · proposed <time title={dateTime(plan().createdAt)}>{when(plan().createdAt)}</time>
        <Show when={plan().appliedAt}>
          {(at) => (
            <>
              {" "}
              · applied <time title={dateTime(at())}>{when(at())}</time>
            </>
          )}
        </Show>{" "}
        · plan <code>{plan().id}</code>
        <Show when={plan().reopenedFrom}>
          {(from) => (
            <>
              {" "}
              · reopened from <a href={`/plans/${from()}`}>{from()}</a>
            </>
          )}
        </Show>
        <Show when={plan().context}>{(ctx) => <AgentContext context={ctx()} />}</Show>
      </div>

      <Show when={plan().discarded}>
        <p class="box">This plan was discarded. Nothing in it moves.</p>
      </Show>
      <Show when={!editable() && !finish()}>
        <div class="row">
          <UndoPlan planId={plan().id} counts={plan().counts} onUndone={props.onReload} />
          <ReopenPlan plan={plan()} onReopened={props.onReload} />
        </div>
        <ErrorText error={error()} />
      </Show>

      <Desk
        plan={plan()}
        places={props.places}
        drawers={shelf()}
        editable={editable()}
        busy={busy() || apply.pending()}
        trash={trash()}
        selecting={selecting()}
        onSelecting={selectMode}
        selected={selected()}
        onSelect={select}
        recent={recent()}
        ref={(h) => (desk = h)}
        actions={{
          move,
          rename,
          putBack: (item) => void putBack(item),
          pick: (files, at) => setPicking({ files: files.map((f) => f.file), at }),
        }}
        overlay={
          <Show when={finish()}>
            {(f) => <Finish result={f().result} decided={f().decided} plan={plan()} drawers={shelf()} onUndone={props.onReload} onClose={() => setFinish(undefined)} />}
          </Show>
        }
      />

      <Show when={picking() && pickFiles().length}>
        <Picker
          files={pickFiles()}
          at={picking()?.at ?? { x: 0, y: 0 }}
          places={props.places}
          recent={recent()}
          trash={trash()}
          source={plan().source}
          tildify={app.tildify}
          onMove={(key) => void move(pickFiles(), key)}
          onRename={(name) => rename(pickFiles()[0] as PlanItem, name)}
          onClose={() => setPicking(undefined)}
        />
      </Show>

      <Show when={toast()}>
        {(t) => (
          <div class="toast" role="status">
            <span>{t().text}</span>
            <Show when={t().undo}>
              <button type="button" class="link" disabled={busy()} onClick={() => t().undo?.()}>
                Undo
              </button>
            </Show>
          </div>
        )}
      </Show>

      <Show when={editable() || apply.pending()}>
        <div class="bar desk-bar">
          <Show when={confirming()}>
            {(p) => (
              <ConfirmApply
                preview={p()}
                plan={plan()}
                asks={asks()}
                busy={apply.pending()}
                onApply={() => void apply.run()}
                onCancel={() => setConfirming(undefined)}
              />
            )}
          </Show>
          <div class="bar-row">
            <Show when={selecting() && !apply.pending()}>
              <button type="button" class="primary big" disabled={busy() || !selected().size} onClick={changeSelection}>
                Move to…
              </button>
            </Show>
            <div class="status" aria-live="polite">
              <Show
                when={error() ?? preview.error() ?? apply.error() ?? discard.error()}
                fallback={
                  <Show
                    when={selecting()}
                    fallback={
                      <Show
                        when={!apply.pending()}
                        fallback={<b>Tidying up…</b>}
                      >
                        <Show
                          when={asks()}
                          fallback={
                            <>
                              <span class="dot ok" />
                              <b>All decided.</b>{" "}
                              {toApply() ? `${plural(plan().counts.toMove, "file")} go to ${plural(places().length, "place")}${plan().counts.toDelete ? `, ${plan().counts.toDelete} to delete` : ""}.` : `Nothing moves: every file stays in ${src()}.`}
                            </>
                          }
                        >
                          <span class="dot" />
                          <b>
                            {asks()} {asks() === 1 ? "needs" : "need"} your call.
                          </b>{" "}
                          {undecided() === 0
                            ? "If you don't answer, tidybot uses the choice with a ring."
                            : undecided() === asks()
                              ? `If you don't answer, ${asks() === 1 ? "it stays" : "they stay"} where ${asks() === 1 ? "it is" : "they are"} for now.`
                              : "If you don't answer, tidybot uses the ring. Files with no ring stay."}
                        </Show>
                      </Show>
                    }
                  >
                    <Show when={selected().size} fallback={<b>Click files to select them. Shift-click selects a range.</b>}>
                      <b>{plural(selected().size, "file")} selected.</b>
                    </Show>{" "}
                    <Show when={selectable().some((f) => !selected().has(f))}>
                      <button type="button" class="link" onClick={() => select(selectable(), "add")}>
                        {selectable().length === plan().items.length ? "Select all" : `Select all ${selectable().length} found`}
                      </button>{" "}
                    </Show>
                    <Show when={selected().size}>
                      <button type="button" class="link" onClick={() => setSelected(new Set<string>())}>
                        Clear
                      </button>
                    </Show>
                  </Show>
                }
              >
                {(message) => (
                  <span class="error-line" role="alert">
                    {message()}
                  </span>
                )}
              </Show>
            </div>
            <span class="keys" aria-hidden="true">
              <kbd>/</kbd>
              <span>Find</span>
            </span>
            <Show when={selecting() && !apply.pending()}>
              <button type="button" class="big" onClick={() => selectMode(false)}>
                Done
              </button>
            </Show>
            <Show when={!selecting() && !confirming() && !apply.pending()}>
              <ConfirmButton label="Discard plan" class="link" question="Discard this plan? Nothing moves." confirmLabel="Discard" disabled={discard.pending()} onConfirm={() => void discard.run()} />
              <button
                type="button"
                class="primary big"
                disabled={preview.pending() || busy() || !toApply()}
                onClick={() => {
                  apply.clearError();
                  setError(undefined);
                  // By default, Tidy up applies at once. The question shows only when the setting asks for it.
                  void (app.status()?.confirmApply ? preview.run() : apply.run());
                }}
              >
                Tidy up
              </button>
            </Show>
          </div>
        </div>
      </Show>
    </div>
  );
}

/**
 * What the agent knew when it made the plan: the settings, rules and places of that time. An icon
 * says what it is when the pointer is on it; a click opens the whole of it in a dialog.
 */
function AgentContext(props: { context: PlanContext }) {
  let dialog!: HTMLDialogElement;
  const c = () => props.context;
  const TITLE = "What the agent knew when it made this plan";
  return (
    <span class="agent-ctx">
      <button type="button" class="link icon" aria-label={TITLE} aria-haspopup="dialog" onClick={() => dialog.showModal()}>
        <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" aria-hidden="true">
          <circle cx="8" cy="8" r="6.2" />
          <path d="M8 7.2v4M8 4.9v.1" />
        </svg>
      </button>
      <span class="ctx-tip" role="tooltip" aria-hidden="true">
        {TITLE}
      </span>
      {/* A click on the backdrop (outside the dialog's box) closes it, as Escape does. */}
      <dialog ref={dialog} class="ctx-dialog" aria-labelledby="agent-ctx-title" onClick={(e) => e.target === dialog && dialog.close()}>
        <div class="head ctx-head">
          <h2 id="agent-ctx-title">{TITLE}</h2>
          <button type="button" class="link" onClick={() => dialog.close()}>
            Close
          </button>
        </div>
        <div class="ctx-body">
          <p class="muted small">Recorded {dateTime(c().recordedAt)}. Your settings may be different now.</p>
          <dl>
            <dt>Renaming</dt>
            <dd>{c().rename}</dd>
            <Show when={c().naming}>
              <dt>Naming style</dt>
              <dd>{c().naming}</dd>
            </Show>
            <Show when={c().extensionCase === "lower"}>
              <dt>Extensions</dt>
              <dd>in lowercase</dd>
            </Show>
          </dl>
          <Show when={c().rules.length}>
            <h3>Rules</h3>
            <ul>
              <For each={c().rules}>{(r) => <li>{r}</li>}</For>
            </ul>
          </Show>
          {/* Plans from before v0.1.0 kept the places under another name, so they can have none here. */}
          <Show when={c().places?.length}>
            <h3>Places</h3>
            <ul>
              <For each={c().places}>
                {(pl) => (
                  <li>
                    <b>{pl.name}</b> → <PathText path={pl.path} />
                    <Show when={pl.rule}>
                      <div class="muted">{pl.rule}</div>
                    </Show>
                  </li>
                )}
              </For>
            </ul>
          </Show>
        </div>
      </dialog>
    </span>
  );
}

/**
 * The second step of apply: what happens, as the server sees the plan now. Its revision goes with
 * the apply, so a plan that the agent changed in the meantime is not applied.
 */
function ConfirmApply(props: { preview: ApplyPreview; plan: Plan; asks: number; busy: boolean; onApply: () => void; onCancel: () => void }) {
  /** Asks with a ring, and files that stay because nobody decided: no place, or can't move. */
  const ringed = () => props.asks - noPlace() - stay();
  const noPlace = () => props.plan.items.filter((i) => askOf(i) === "none").length;
  const folders = () => new Set(props.preview.wouldMove.map((m) => m.to.replace(/[\\/][^\\/]*$/, ""))).size;
  const label = () =>
    listing([props.preview.wouldMove.length ? `Move ${plural(props.preview.wouldMove.length, "file")}` : "", props.preview.wouldTrash.length ? `delete ${props.preview.wouldTrash.length}` : ""].filter(Boolean)) || "Tidy up";
  const stay = () => props.plan.items.filter((i) => askOf(i) === "problem").length;
  return (
    <div class="sheet">
      <h2>Tidy up now?</h2>
      <ul class="plain">
        <Show when={props.preview.wouldMove.length}>
          <li>
            {plural(props.preview.wouldMove.length, "file")} move to {plural(folders(), "folder")}.
          </li>
        </Show>
        <Show when={props.preview.wouldTrash.length}>
          <li>
            {plural(props.preview.wouldTrash.length, "file")} {props.preview.wouldTrash.length === 1 ? "is" : "are"} deleted ({describeTrash(props.preview.trash)}).
          </li>
        </Show>
        <Show when={ringed() > 0}>
          <li>
            {plural(ringed(), "file")} that {ringed() === 1 ? "needs" : "need"} your call {ringed() === 1 ? "gets" : "get"} the choice with a ring.
          </li>
        </Show>
        <Show when={noPlace()}>
          <li>
            {plural(noPlace(), "file")} with no place {noPlace() === 1 ? "stays where it is" : "stay where they are"}. Nothing is decided about {noPlace() === 1 ? "it" : "them"}.
          </li>
        </Show>
        <Show when={stay()}>
          <li>
            {plural(stay(), "file")} that can't move {stay() === 1 ? "stays where it is" : "stay where they are"}.
          </li>
        </Show>
        <li class="muted">If a file with the same name is already there, the moved file gets a number, as in “photo (1).jpg”.</li>
      </ul>
      <details>
        <summary>Show every file</summary>
        <ul class="plain small">
          <For each={props.preview.wouldMove}>
            {(m) => (
              <li>
                <code>{relative(m.file, props.plan.source)}</code> → <PathText path={m.to} />
              </li>
            )}
          </For>
          <For each={props.preview.wouldTrash}>
            {(f) => (
              <li>
                <code>{relative(f, props.plan.source)}</code> → trash
              </li>
            )}
          </For>
        </ul>
      </details>
      <div class="row end">
        <button type="button" disabled={props.busy} onClick={() => props.onCancel()}>
          Cancel
        </button>
        <button type="button" class="primary" disabled={props.busy} onClick={() => props.onApply()}>
          {props.busy ? "Working…" : label()}
        </button>
      </div>
    </div>
  );
}

/** The end card: how many files went where. Put them all back, or close it to see the plan. */
function Finish(props: { result: ApplyResult; decided: number; plan: Plan; drawers: Drawer[]; onUndone: () => void; onClose: () => void }) {
  const src = () => basename(props.plan.source);
  const moved = () => props.result.moved.length;
  const deleted = () => props.result.trashed.length;
  const failed = () => props.result.failed.length;
  const stayed = () => props.plan.items.filter((i) => drawerOf(i) === KEEP).length - failed();
  const went = () => props.drawers.filter((d) => d.key !== KEEP && d.count > 0).sort((a, b) => b.count - a.count);
  const strip = () => went().slice(0, went().length > 8 ? 7 : 8);
  const more = () => went().slice(strip().length);
  const places = () => went().filter((d) => d.key !== TRASH).length;
  return (
    <section class="finish" role="status">
      <div class="eyebrow">Plan applied</div>
      <h2>{failed() || stayed() > 0 ? `${plural(moved() + deleted(), "file")} tidied.` : `${src()} is clear.`}</h2>
      <p>
        <b>{moved()}</b> {moved() === 1 ? "file" : "files"} went to <b>{places()}</b> {places() === 1 ? "place" : "places"}
        <Show when={deleted()}>
          {" "}
          and <b>{deleted()}</b> went to the trash
        </Show>
        .
        <Show when={stayed() > 0}>
          {" "}
          {plural(stayed(), "file")} stayed in {src()}.
        </Show>
        <Show when={props.decided}>
          {" "}
          You decided <b>{props.decided}</b>; the agent did the rest.
        </Show>
      </p>
      <div class="strip">
        {/* By key: the drawers are made again each time the plan changes. */}
        <For each={strip()} keyed={(d) => d.key}>
          {(d) => (
            <div class="place" style={tint(d())}>
              <b>{d().count}</b>
              <span>{d().name}</span>
            </div>
          )}
        </For>
        <Show when={more().length}>
          <div style={{ "--pc": "var(--faint)" }}>
            <b>{more().reduce((s, d) => s + d.count, 0)}</b>
            <span>+{more().length} more</span>
          </div>
        </Show>
      </div>
      <Show when={failed()}>
        <ApplyResultView result={props.result} />
      </Show>
      <div class="actions">
        <button type="button" class="primary" onClick={() => props.onClose()}>
          Done
        </button>
        <UndoPlan planId={props.plan.id} counts={props.plan.counts} onUndone={props.onUndone} />
        <span class="spacer" />
        <a class="button quiet" href="/">
          Back to plans
        </a>
      </div>
    </section>
  );
}
