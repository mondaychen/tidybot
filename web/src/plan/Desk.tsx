import type { PlaceInfo, Plan, PlanItem, TrashStatus } from "@contract";
import type { JSX } from "@solidjs/web";
import { For, Show, createEffect, createMemo, createSignal, onSettled } from "solid-js";
import { FileIcon } from "../components/file-icon";
import { basename, plural, relative } from "../format";
import {
  type Ask,
  type Drawer,
  KEEP,
  KIND_NAMES,
  PEEK,
  type Sort,
  SORTS,
  TRASH,
  type View,
  askOf,
  canRename,
  clashText,
  drawerOf,
  fileKind,
  hueOfKey,
  firstRows,
  isMine,
  isUndecided,
  loadView,
  matches,
  nameOf,
  numbered,
  paint,
  recentText,
  sameContent,
  saveView,
  targetOf,
  tint,
} from "./model";
import { NameEdit } from "./NameEdit";

/** A decision in "Your call" while it animates. */
export interface AskHold {
  /** The row is closed: show the new plan now. */
  ready: Promise<unknown>;
  /** The change is done (ok) or refused (the row comes back). */
  done: (ok: boolean) => void;
}

/** What the desk asks the page to do. Each resolves to false when the server refused it. */
export interface DeskActions {
  /** Send files to a drawer (a place, a folder, the trash, or "keep"). */
  move: (files: PlanItem[], key: string) => Promise<boolean>;
  rename: (item: PlanItem, name: string | null) => Promise<boolean>;
  putBack: (item: PlanItem) => void;
  /** Open the picker for these files. */
  pick: (files: PlanItem[], at: { x: number; y: number }) => void;
}

/** What the page can ask the desk to do. */
export interface DeskHandle {
  /** The files fly to their drawers. Resolves when they are there. */
  flow: () => Promise<void>;
  focusFind: () => void;
  /** Show where a changed file is now: scroll to it and make it glow. */
  flash: (file: string) => void;
  /**
   * Call before a change to a file in "Your call" (`key`: the place it goes to; none for a rename). If the file
   * has a row there, the row goes away with an animation and the list stays where it is. Undefined if there is no such row.
   */
  holdAsk: (file: string, key?: string) => AskHold | undefined;
  /** Stop the files flying, and show the plan as it is (apply failed). */
  settle: () => void;
  /** The files that the list shows now (all files, or the ones that Find finds), also those under "more files". */
  matching: () => string[];
}

interface Block {
  key: string;
  /** In the place view: the drawer. Otherwise a section (a file type, or all files). */
  drawer?: Drawer;
  title?: string;
  /** All matching files of the block, in order. */
  items: PlanItem[];
  /** The places of a section, biggest first. */
  to?: { drawer: Drawer; n: number }[];
  small?: boolean;
}

const MIN_DRAWER = 26;
const MAX_DRAWER = 64;

export function Desk(props: {
  plan: Plan;
  places: PlaceInfo[];
  drawers: Drawer[];
  /** False for an applied or discarded plan: nothing can change. */
  editable: boolean;
  busy: boolean;
  trash: TrashStatus;
  /** Select mode: a click on a row selects it, and the actions work on all the selected files. */
  selecting: boolean;
  onSelecting: (on: boolean) => void;
  selected: ReadonlySet<string>;
  onSelect: (files: string[], mode: "toggle" | "add" | "only") => void;
  /** Drawer keys used just now, newest first. Small drawers that were used stay in view. */
  recent: string[];
  actions: DeskActions;
  ref: (handle: DeskHandle) => void;
  /** Tidy up is done: the list shows only the files that stayed where they were, and `result` under them. */
  cleared: boolean;
  /** What Tidy up did. The list shows it while `cleared`. */
  result?: JSX.Element;
}) {
  let desk!: HTMLDivElement;
  let list!: HTMLDivElement;
  let cab!: HTMLElement;
  let src!: HTMLElement;
  let find!: HTMLInputElement;

  const saved = loadView();
  const [view, setView] = createSignal<View>(saved.view);
  const [sort, setSort] = createSignal<Sort>(saved.sort);
  createEffect(() => ({ view: view(), sort: sort() }), saveView);

  const [q, setQ] = createSignal("");
  const query = () => q().trim().toLowerCase();
  /** How many rows each group shows, after "show more". */
  const [shown, setShown] = createSignal<Record<string, number>>({});
  const [lit, setLit] = createSignal<ReadonlySet<string>>(new Set());
  const [hoverRow, setHoverRow] = createSignal<HTMLElement>();
  /** The light comes from one file, not from a drawer. In a list not grouped by place, it then lights only that file. */
  const [fromFile, setFromFile] = createSignal(false);
  const oneFile = () => view() !== "place" && fromFile();
  const [flowing, setFlowing] = createSignal(false);
  /** Drawer counts while files fly in. */
  const [ticks, setTicks] = createSignal<Record<string, number>>();
  const [cabHeight, setCabHeight] = createSignal(600);
  const [wide, setWide] = createSignal(true);
  const [flash, setFlash] = createSignal<string>();
  /** The file whose name is being typed in its row. */
  const [editing, setEditing] = createSignal<string>();

  const drawerByKey = createMemo(() => new Map(props.drawers.map((d) => [d.key, d])));
  const drawer = (key: string) => drawerByKey().get(key);
  /** A drawer's color, also for a place that this plan doesn't use yet. */
  const colorOf = (key: string) => drawer(key) ?? { hue: hueOfKey(key, props.places) };
  const ask = (i: PlanItem): Ask | null => (props.editable ? askOf(i) : null);

  // ---------------------------------------------------------------- the cabinet

  /** Places not used by this plan: a place to drop files that go somewhere new. */
  const otherPlaces = () => props.places.filter((p) => !drawer(`place:${p.name}`));
  const fit = createMemo(() => {
    const k = props.drawers.length;
    const gap = k > 12 ? 4 : 6;
    const avail = cabHeight() - 24 - 26 - (otherPlaces().length && props.editable ? 40 + gap : 0);
    const room = wide() ? Math.max(3, Math.floor(avail / (MIN_DRAWER + gap))) : Infinity;
    let shownDrawers = props.drawers;
    let hidden: Drawer[] = [];
    if (k > room) {
      const keep = new Set(
        [...props.drawers]
          .sort((a, b) => Number(props.recent.includes(b.key)) - Number(props.recent.includes(a.key)) || b.count - a.count)
          .slice(0, room - 1)
          .map((d) => d.key),
      );
      shownDrawers = props.drawers.filter((d) => keep.has(d.key));
      hidden = props.drawers.filter((d) => !keep.has(d.key));
    }
    const rows = shownDrawers.length + (hidden.length ? 1 : 0);
    const height = Math.max(MIN_DRAWER, Math.min(MAX_DRAWER, Math.floor((avail - gap * rows) / Math.max(1, rows))));
    return { shown: shownDrawers, hidden, gap, height };
  });
  const isHidden = (key: string) => fit().hidden.some((d) => d.key === key);
  /** The drawer element that holds a key: its own, or the one for small places. */
  const drawerEl = (key: string) => cab.querySelector<HTMLElement>(`.dr[data-key="${CSS.escape(isHidden(key) ? "_small" : key)}"]`);

  // ---------------------------------------------------------------- the list

  /** Problems and clashes first, then files with no place (the agent gave those to you), then guesses. */
  const ASK_ORDER: Record<Ask, number> = { problem: 0, clash: 1, none: 2, guess: 3 };
  const asks = createMemo(() =>
    props.plan.items.filter((i) => ask(i) && matches(i, query())).sort((a, b) => ASK_ORDER[ask(a) as Ask] - ASK_ORDER[ask(b) as Ask]),
  );
  const askCount = () => props.plan.items.filter((i) => ask(i)).length;
  /** "Your call" folded to its heading. Find opens it, so its matches show. */
  const [askFolded, setAskFolded] = createSignal(false);
  const rest = createMemo(() => props.plan.items.filter((i) => !ask(i)));

  /** The places that a file-type section's files go to, most files first. Declared before `blocks`, which runs at once and calls it. */
  const placesOf = (items: PlanItem[]) => {
    const c = new Map<string, number>();
    for (const i of items) c.set(drawerOf(i), (c.get(drawerOf(i)) ?? 0) + 1);
    return [...c].sort((a, b) => b[1] - a[1]).flatMap(([key, n]) => (drawer(key) ? [{ drawer: drawer(key) as Drawer, n }] : []));
  };
  const blocks = createMemo((): Block[] => {
    const cmp = SORTS[sort()];
    // Just after Tidy up, the files that went somewhere are gone from the list, as they are from the folder.
    const hits = rest().filter((i) => matches(i, query()) && (!props.cleared || drawerOf(i) === KEEP));
    if (view() === "none") return hits.length ? [{ key: "all", items: [...hits].sort(cmp) }] : [];
    if (view() === "type") {
      const by = new Map<string, PlanItem[]>();
      for (const i of hits) by.set(fileKind(nameOf(i)), [...(by.get(fileKind(nameOf(i))) ?? []), i]);
      return [...by]
        .sort((a, b) => b[1].length - a[1].length)
        .map(([kind, items]) => ({ key: `kind:${kind}`, title: KIND_NAMES[kind as keyof typeof KIND_NAMES], items: items.sort(cmp), to: placesOf(items) }));
    }
    const by = new Map<string, PlanItem[]>();
    for (const i of hits) by.set(drawerOf(i), [...(by.get(drawerOf(i)) ?? []), i]);
    // Places in a shared drawer come last, under one line that says why.
    const order = [...fit().shown, ...fit().hidden];
    return order.flatMap((d) => {
      const items = by.get(d.key);
      return items ? [{ key: d.key, drawer: d, items: items.sort(cmp), small: isHidden(d.key) }] : [];
    });
  });
  const blockOf = (key: string) => blocks().find((b) => b.key === key);
  const found = () => asks().length + blocks().reduce((s, b) => s + b.items.length, 0);

  /** How many rows a block shows now. */
  const limit = (b: Block) => {
    const opts = view() === "none" ? { find: !!query(), first: PEEK.none } : { find: !!query() };
    return Math.min(b.items.length, shown()[b.key] ?? firstRows(b.items.length, opts));
  };
  const step = () => (view() === "none" ? PEEK.noneStep : PEEK.step);
  const showMore = (b: Block) => setShown({ ...shown(), [b.key]: limit(b) + step() });

  const changeView = (v: View) => {
    setView(v);
    setShown({});
    list.scrollTop = 0;
  };
  // A memo, so the list goes back to the top only when the search itself changes.
  const searched = createMemo(query);
  createEffect(searched, () => void (list.scrollTop = 0), { defer: true });

  // ---------------------------------------------------------------- chutes

  interface Route {
    key: string;
    /** The drawer it goes to: its color, and lit with it. */
    to: string;
    d: string;
    n: number;
    /** `ask`: a dashed chute for an ask with a default; `undecided`: a dotted one for an ask without. */
    kind: "tube" | "ask" | "undecided";
    off: boolean;
    /** It came with the flow of Tidy up: it fades in. */
    came?: boolean;
  }
  /** In the flow of Tidy up: the chutes whose files left, and if each is a stub (its block was out of view). */
  const held = new Map<string, boolean>();
  /** In the flow of Tidy up, when the list has no blocks: where the chute of each place starts (no element: a stub). */
  let anchors: Map<string, { el: HTMLElement | null; n: number }> | undefined;
  const [routes, setRoutes] = createSignal<Route[]>([]);
  const [below, setBelow] = createSignal(0);
  const ends = () => {
    const s = desk.getBoundingClientRect();
    return { s, x0: src.getBoundingClientRect().right - s.left, x1: cab.getBoundingClientRect().left - s.left };
  };
  const path = (x0: number, x1: number, y0: number, y1: number) => {
    const dx = (x1 - x0) * 0.5;
    return `M${x0 + 10} ${y0} C${x0 + dx} ${y0}, ${x1 - dx} ${y1}, ${x1} ${y1}`;
  };
  const yOf = (el: Element, top: number) => {
    const r = el.getBoundingClientRect();
    return r.top - top + r.height / 2;
  };

  function measure() {
    // Just after Tidy up, only the files that stayed are in the list: a chute from them says nothing.
    if (!wide() || !desk || props.cleared) {
      setRoutes([]);
      setBelow(0);
      return;
    }
    const { s, x0, x1 } = ends();
    const L = list.getBoundingClientRect();
    const lo = L.top - s.top + 6;
    const hi = L.bottom - s.top - 6;
    // A drawer scrolled out of the cabinet gets its chute at the cabinet's edge.
    const C = cab.getBoundingClientRect();
    const out: Route[] = [];
    const add = (el: Element | null, to: string, n: number, kind: Route["kind"], hover = false) => {
      const target = drawerEl(to);
      if (!target) return;
      const y = el ? yOf(el, s.top) : 0;
      const y1 = Math.max(C.top - s.top + 14, Math.min(C.bottom - s.top - 14, yOf(target, s.top)));
      // In the flow of Tidy up, a chute stays a chute or a stub, as it was when its files left.
      const off = !el || ((kind === "tube" && !hover ? held.get(to) : undefined) ?? (y < lo || y > hi));
      if (hover && off) return;
      // A block out of view keeps a stub at its drawer.
      const d = off ? `M${x1 - 40} ${y1} L${x1} ${y1}` : path(x0, x1, Math.max(lo, Math.min(hi, y)), y1);
      out.push({ key: hover ? "_hover" : kind === "tube" ? to : `ask:${(el as HTMLElement).dataset.file}`, to, d, n, kind, off, came: kind === "tube" && !hover && !!anchors });
    };
    if (view() === "place") for (const el of list.querySelectorAll<HTMLElement>(".blk[data-key]")) add(el, el.dataset.key ?? "", blockOf(el.dataset.key ?? "")?.items.length ?? 1, "tube");
    // Without blocks, the list has chutes only in the flow of Tidy up: one from the first file of each place.
    else if (anchors) for (const [to, a] of anchors) add(a.el?.isConnected ? a.el : null, to, a.n, "tube");
    const h = hoverRow();
    if (view() !== "place" && h?.isConnected && !flowing()) add(h, h.dataset.key ?? "", 1, "tube", true);
    for (const el of list.querySelectorAll<HTMLElement>(".askrow[data-key]")) add(el, el.dataset.key ?? "", 1, el.classList.contains("undecided") ? "undecided" : "ask");
    setRoutes(out);
    setBelow(view() === "place" ? [...list.querySelectorAll(".blk[data-key]")].filter((el) => el.getBoundingClientRect().top > L.bottom - 20).length : 0);
  }
  let frame = 0;
  const remeasure = () => {
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(measure);
  };
  createEffect(() => [blocks(), asks(), shown(), fit(), hoverRow(), flowing(), askFolded(), props.cleared], remeasure);

  onSettled(() => {
    const ro = new ResizeObserver(() => {
      setWide(desk.clientWidth >= 860);
      setCabHeight(cab.clientHeight);
      remeasure();
    });
    ro.observe(desk);
    ro.observe(cab);
    props.ref({ flow, focusFind: () => find.focus(), flash: showFlash, holdAsk, settle, matching: () => [...asks(), ...blocks().flatMap((b) => b.items)].map((i) => i.file) });
    return () => {
      ro.disconnect();
      cancelAnimationFrame(frame);
    };
  });

  /** A chute's width grows with the number of files, slowly. */
  const width = (n: number) => 3 + 2.6 * Math.log2(n + 1);

  // ---------------------------------------------------------------- highlight

  /** Light the drawers with these keys, their chutes and their files. `file`: the light comes from one file. */
  const light = (keys: string[] | null, file = false) => {
    setFromFile(file);
    setLit(new Set(keys ?? []));
  };
  let dragging = false;
  const onPointerOver = (e: PointerEvent) => {
    if (dragging || flowing()) return;
    const t = e.target as HTMLElement;
    const sel = view() === "place" ? ".blk[data-key], .askrow[data-key], .dr[data-key]" : ".frow[data-key], .askrow[data-key], .dr[data-key]";
    const el = t.closest<HTMLElement>(sel);
    const row = el?.matches(".frow") ? el : undefined;
    if (row !== hoverRow()) setHoverRow(row);
    const key = el?.dataset.key;
    light(!key || key === "_all" ? null : key === "_small" ? fit().hidden.map((d) => d.key) : [key], !!el && !el.matches(".dr"));
  };
  const onPointerLeave = () => {
    if (dragging) return;
    light(null);
    setHoverRow(undefined);
  };

  /** Scroll the list to a drawer's files and light them. */
  const goTo = (key: string) => {
    const sel = `[data-key="${CSS.escape(key)}"]`;
    const el = list.querySelector(`.blk${sel}`) ?? list.querySelector(`.frow${sel}`) ?? list.querySelector(`.askrow${sel}`);
    el?.scrollIntoView({ block: "start", behavior: "smooth" });
    setTimeout(() => light([key]), 300);
  };
  const [smallMenu, setSmallMenu] = createSignal<{ x: number; y: number }>();

  // ---------------------------------------------------------------- rows: click, select, drag

  /** The files a row stands for: the selection when the row is in it, else the row's file. */
  const filesFor = (item: PlanItem) => (props.selected.has(item.file) ? props.plan.items.filter((i) => props.selected.has(i.file)) : [item]);
  let anchor: string | undefined;
  const visibleFiles = () => [...list.querySelectorAll<HTMLElement>("[data-file]")].map((el) => el.dataset.file ?? "");

  const pickAt = (item: PlanItem, el: Element, dx = 0) => {
    const r = el.getBoundingClientRect();
    props.actions.pick(filesFor(item), { x: r.right - 320 + dx, y: r.bottom + 4 });
  };

  /**
   * Select mode: select the file, or clear it. With `range` (Shift-click), select all the rows from the last
   * file clicked to this one. Returns true for a range, which only adds files.
   */
  const choose = (item: PlanItem, range: boolean): boolean => {
    if (range && anchor && anchor !== item.file) {
      const files = visibleFiles();
      const a = files.indexOf(anchor);
      const b = files.indexOf(item.file);
      if (a >= 0 && b >= 0) {
        props.onSelect(files.slice(Math.min(a, b), Math.max(a, b) + 1), "add");
        return true;
      }
    }
    anchor = item.file;
    props.onSelect([item.file], "toggle");
    return false;
  };
  // A new select mode starts from no file.
  createEffect(
    () => props.selecting,
    () => (anchor = undefined),
  );

  /** A click on a row. In select mode it selects. Otherwise a click on the name renames, and a click on a file's row opens the picker. */
  const rowClick = (item: PlanItem, e: MouseEvent, el: HTMLElement) => {
    if (!props.editable) return;
    if (props.selecting) return void choose(item, e.shiftKey);
    if (onName(e, el)) return startRename(item);
    if (el.matches(".frow")) pickAt(item, el);
  };
  /** The checkbox of a row in select mode. A Shift-click selects a range, so the box stays checked. */
  const Check = (cp: { item: PlanItem }) => (
    <input
      type="checkbox"
      class="sel-box"
      checked={props.selected.has(cp.item.file)}
      aria-label={`Select ${nameOf(cp.item)}`}
      disabled={props.busy}
      onClick={(e) => {
        if (choose(cp.item, e.shiftKey)) e.currentTarget.checked = true;
      }}
    />
  );
  /** The click was on a name that the user can change (see the `ren` class). */
  const onName = (e: MouseEvent, row: Element) => {
    const name = (e.target as Element | null)?.closest?.(".nm.ren");
    return !!name && row.contains(name);
  };

  const byFile = createMemo(() => new Map(props.plan.items.map((i) => [i.file, i])));
  /** A finger on a row: a tap opens the picker (or selects, in select mode), a swipe scrolls. Only a mouse or a pen drags. */
  let touched: HTMLElement | undefined;
  const onClick = (e: MouseEvent) => {
    const el = touched;
    touched = undefined;
    const item = el?.contains(e.target as Node) && !(e.target as HTMLElement).closest("button") ? byFile().get(el.dataset.file ?? "") : undefined;
    if (el && item) rowClick(item, e, el);
  };
  const onPointerDown = (e: PointerEvent) => {
    if (!props.editable || props.busy || flowing() || e.button !== 0) return;
    const t = e.target as HTMLElement;
    if (t.closest("button, input, select, a")) return;
    const rowEl = t.closest<HTMLElement>(".frow[data-file], .askrow[data-file]");
    const item = rowEl ? byFile().get(rowEl.dataset.file ?? "") : undefined;
    if (!rowEl || !item) return;
    if (e.pointerType === "touch") {
      touched = rowEl.matches(".frow") || props.selecting ? rowEl : undefined;
      return;
    }
    const files = filesFor(item);
    const sx = e.clientX;
    const sy = e.clientY;
    let ghost: HTMLElement | undefined;
    let over: string | undefined;
    const targetAt = (x: number, y: number) => {
      const hit = (el: Element) => {
        const r = el.getBoundingClientRect();
        return x >= r.left && x <= r.right && y >= r.top && y <= r.bottom;
      };
      for (const d of cab.querySelectorAll<HTMLElement>(".dr[data-key]")) if (hit(d)) return d.dataset.key;
      if (view() === "place") for (const b of list.querySelectorAll<HTMLElement>(".blk[data-key]")) if (hit(b)) return b.dataset.key;
      return undefined;
    };
    const setOver = (key: string | undefined) => {
      over = key;
      for (const el of desk.querySelectorAll(".drop")) el.classList.remove("drop");
      if (key) for (const el of desk.querySelectorAll(`[data-key="${CSS.escape(key)}"]:is(.dr, .blk)`)) el.classList.add("drop");
    };
    const move = (ev: PointerEvent) => {
      if (!ghost) {
        if (Math.hypot(ev.clientX - sx, ev.clientY - sy) < 5) return;
        dragging = true;
        light(null);
        ghost = document.createElement("div");
        ghost.className = "ghost place";
        paint(ghost, colorOf(drawerOf(item)));
        ghost.textContent = files.length === 1 ? nameOf(item) : plural(files.length, "file");
        document.body.append(ghost);
      }
      ghost.style.left = `${ev.clientX + 12}px`;
      ghost.style.top = `${ev.clientY - 14}px`;
      const key = targetAt(ev.clientX, ev.clientY);
      if (key !== over) setOver(key);
    };
    const up = (ev: PointerEvent) => {
      removeEventListener("pointermove", move);
      removeEventListener("pointerup", up);
      if (!ghost) return rowClick(item, ev, rowEl);
      ghost.remove();
      dragging = false;
      const key = over;
      setOver(undefined);
      if (!key) return;
      if (key === "_all" || key === "_small") return props.actions.pick(files, { x: ev.clientX - 330, y: ev.clientY - 160 });
      void props.actions.move(files, key);
    };
    addEventListener("pointermove", move);
    addEventListener("pointerup", up);
  };

  /** Type a new name in the file's row. */
  const startRename = (item: PlanItem) => {
    if (props.editable && !props.busy && canRename(item)) setEditing(item.file);
  };
  /** Editing ends. Keyboard users get the row's first control back, unless they clicked somewhere else. */
  const endRename = () => {
    const file = editing();
    setEditing(undefined);
    requestAnimationFrame(() => {
      if (file && (!document.activeElement || document.activeElement === document.body)) focusIn(list.querySelector(`[data-file="${CSS.escape(file)}"]`));
    });
  };
  /** The name field shows only while the plan can change. */
  const isEditing = (item: PlanItem) => editing() === item.file && props.editable && !flowing();
  /** In select mode a click on the name selects, so the name is not a field. */
  const renamable = (item: PlanItem) => props.editable && !props.selecting && canRename(item);

  onSettled(() => {
    const slash = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      if (e.key !== "/" || t.closest("input, textarea, select, [contenteditable]") || flowing()) return;
      e.preventDefault();
      find.focus();
      find.select();
    };
    addEventListener("keydown", slash);
    return () => removeEventListener("keydown", slash);
  });

  /** Show where a changed file is now: scroll to it and make it glow. */
  const showFlash = (file: string) => {
    setFlash(file);
    requestAnimationFrame(() => list.querySelector(`[data-file="${CSS.escape(file)}"]`)?.scrollIntoView({ block: "nearest", behavior: "smooth" }));
    setTimeout(() => setFlash((f) => (f === file ? undefined : f)), 1100);
  };

  /**
   * A decision in "Your call" does not scroll the list to the file's new place: that stops the flow of decisions.
   * The row slides away and closes, a tag with the file's name flies to its drawer, and focus goes to the row
   * that was after it (or before it, at the end).
   */
  const holdAsk = (file: string, key?: string): AskHold | undefined => {
    const rows = () => [...list.querySelectorAll<HTMLElement>(".askrow[data-file]")];
    const before = rows();
    const i = before.findIndex((r) => r.dataset.file === file);
    const row = before[i];
    if (!row) return undefined;
    const next = [...before.slice(i + 1), ...before.slice(0, i).reverse()].map((r) => r.dataset.file);
    const had = new Set(before.map((r) => r.dataset.file));
    const to = key ?? row.dataset.key ?? "";
    const still = matchMedia("(prefers-reduced-motion: reduce)").matches;

    const anims: Animation[] = [];
    let ghost: HTMLElement | undefined;
    let ready: Promise<unknown> = Promise.resolve();
    if (!still) {
      // The row slides toward the drawers and fades, then closes. Its group title closes too if the row was the last one.
      const close = (el: HTMLElement, slide: boolean) => {
        const cs = getComputedStyle(el);
        const open = { height: `${el.offsetHeight}px`, minHeight: "0px", paddingTop: cs.paddingTop, paddingBottom: cs.paddingBottom };
        const shut = { height: "0px", minHeight: "0px", paddingTop: "0px", paddingBottom: "0px" };
        const x = slide ? "translateX(32px)" : "none";
        el.style.overflow = "hidden";
        const a = el.animate(
          [
            { ...open, opacity: 1, transform: "none", offset: 0 },
            { ...open, opacity: 0, transform: x, offset: 0.45 },
            { ...shut, opacity: 0, transform: x, offset: 1 },
          ],
          { duration: 300, easing: "cubic-bezier(0.4, 0, 0.2, 1)", fill: "forwards" },
        );
        anims.push(a);
        return a.finished;
      };
      const sub = row.previousElementSibling as HTMLElement | null;
      const after = row.nextElementSibling;
      const alone = sub?.matches(".ask-sub") && (!after || after.matches(".ask-sub"));
      ready = Promise.all([close(row, true), alone && sub ? close(sub, false) : undefined]);
      // The chutes follow the rings while the rows move.
      const follow = () => {
        if (anims.every((a) => a.playState === "running")) {
          measure();
          requestAnimationFrame(follow);
        }
      };
      requestAnimationFrame(follow);
      ghost = fly(row, to);
    }
    return {
      ready,
      done: (ok) => {
        if (!ok) {
          for (const a of anims) a.cancel();
          row.style.overflow = "";
          ghost?.remove();
          return;
        }
        requestAnimationFrame(() => {
          // A row that is still there (the file still needs your call) opens again.
          for (const a of anims) {
            const el = (a.effect as KeyframeEffect | null)?.target as HTMLElement | null;
            if (el?.isConnected) {
              a.cancel();
              el.style.overflow = "";
            }
          }
          const now = rows();
          // A file that comes into view from "more files" opens in place of the one that left.
          if (!still) for (const r of now) if (!had.has(r.dataset.file)) r.animate([{ height: "0px", minHeight: "0px", opacity: 0, overflow: "hidden" }, { height: `${r.offsetHeight}px`, minHeight: "0px", opacity: 1, overflow: "hidden" }], { duration: 220, easing: "cubic-bezier(0.4, 0, 0.2, 1)" });
          const lost = !document.activeElement || document.activeElement === document.body;
          if (!lost) return;
          const focus = now.find((r) => r.dataset.file === file) ?? next.map((f) => now.find((r) => r.dataset.file === f)).find(Boolean);
          focusIn(focus);
        });
      },
    };
  };

  /** A tag with the file's name flies from its row to the drawer, and the drawer bumps. Returns the tag. */
  const fly = (row: HTMLElement, key: string): HTMLElement | undefined => {
    const shown = (k: string) => cab.querySelector<HTMLElement>(`.dr[data-key="${CSS.escape(k)}"]`);
    const target = () => shown(key) ?? (fit().hidden.some((d) => d.key === key) ? shown("_small") : null);
    const dr = target();
    const from = (row.querySelector(".nm") ?? row).getBoundingClientRect();
    const end = dr?.getBoundingClientRect();
    const view = cab.getBoundingClientRect();
    if (!end || end.bottom < view.top || end.top > view.bottom || end.right > innerWidth) return undefined;
    const ghost = document.createElement("div");
    ghost.className = "ghost place";
    paint(ghost, colorOf(key));
    ghost.textContent = row.querySelector(".nm")?.textContent ?? "";
    ghost.style.left = `${from.left - 10}px`;
    ghost.style.top = `${from.top + from.height / 2 - 16}px`;
    ghost.style.transformOrigin = "left center";
    document.body.append(ghost);
    const dx = end.left + 20 - (from.left - 10);
    const dy = end.top + end.height / 2 - (from.top + from.height / 2);
    const a = ghost.animate(
      [
        { transform: "translate(0, 0) rotate(0deg) scale(1)", opacity: 0, offset: 0 },
        { transform: "translate(0, -4px) rotate(-2deg) scale(1)", opacity: 1, offset: 0.12 },
        { transform: `translate(${dx * 0.6}px, ${dy * 0.6 - 24}px) rotate(-3deg) scale(0.85)`, opacity: 1, offset: 0.6 },
        { transform: `translate(${dx}px, ${dy}px) rotate(0deg) scale(0.4)`, opacity: 0, offset: 1 },
      ],
      { duration: 520, easing: "cubic-bezier(0.45, 0, 0.25, 1)" },
    );
    void a.finished.then(
      () => {
        ghost.remove();
        // The drawer may be a new element now: the plan changed while the tag flew.
        const got = target();
        if (!got) return;
        got.classList.remove("got");
        void got.offsetWidth;
        got.classList.add("got");
        got.addEventListener("animationend", () => got.classList.remove("got"), { once: true });
      },
      () => ghost.remove(),
    );
    return ghost;
  };

  // ---------------------------------------------------------------- apply: files go down their chutes

  const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
  const nextFrame = () => new Promise((r) => requestAnimationFrame(r));
  /** Counts the flows; `settle` starts a new count, so a flow that is still running stops. */
  let run = 0;
  /**
   * Tidy up, as you see it. Each block of files empties into its chute: the rows go to the spout one by
   * one and the block closes behind them, packets run down the chute, and the chute goes into the drawer
   * after the last one. The drawer takes them and counts up. The chutes follow the blocks while the list
   * closes. A block you can't see sends its packets from a stub at its drawer.
   */
  async function flow() {
    if (matchMedia("(prefers-reduced-motion: reduce)").matches || !wide()) return;
    const me = ++run;
    const stopped = () => me !== run;
    setQ("");
    setFlowing(true);
    light(null);
    list.scrollTo({ top: 0 });
    held.clear();
    anchors = undefined;
    goals.clear();
    const moving = props.drawers.filter((d) => d.key !== KEEP && d.count > 0);
    const slotOf = (key: string) => (isHidden(key) ? "_small" : key);
    const slots = [...new Set(moving.map((d) => slotOf(d.key)))];
    const count = (slot: string) => cab.querySelector<HTMLElement>(`.dr[data-key="${CSS.escape(slot)}"] .cnt`);
    // The drawers that get files count up from zero: their numbers go out, and a faint 0 waits for the files.
    for (const k of slots) count(k)?.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 120, fill: "forwards" });
    await wait(130);
    if (stopped()) return;
    setTicks(Object.fromEntries(slots.map((k) => [k, 0])));
    for (const k of slots) count(k)?.animate([{ opacity: 0 }, { opacity: 0.35 }], { duration: 160, fill: "forwards" });

    // The chutes follow their blocks while the list closes.
    let following = true;
    const follow = () => {
      if (stopped() || !following) return;
      measure();
      requestAnimationFrame(follow);
    };
    follow();

    const ease = "cubic-bezier(0.4, 0, 0.2, 1)";
    const folds: Promise<unknown>[] = [];
    // In the keyframes, not in the style: `settle` cancels the animation, and the element is as it was.
    const animate = (el: Element, frames: Keyframe[], o: KeyframeAnimationOptions) => {
      const a = el.animate(frames, { easing: ease, fill: "forwards", ...o });
      folds.push(a.finished.catch(() => undefined));
    };
    /** Close the space an element takes. `fade`: it goes out too. */
    const fold = (el: HTMLElement, delay: number, ms: number, fade = true) => {
      const cs = getComputedStyle(el);
      animate(
        el,
        [
          { height: `${el.offsetHeight}px`, minHeight: "0px", marginBottom: cs.marginBottom, paddingTop: cs.paddingTop, paddingBottom: cs.paddingBottom, overflow: "hidden", ...(fade ? { opacity: 1 } : {}) },
          { height: "0px", minHeight: "0px", marginBottom: "0px", paddingTop: "0px", paddingBottom: "0px", overflow: "hidden", ...(fade ? { opacity: 0 } : {}) },
        ],
        { duration: ms, delay },
      );
    };

    // "Your call" goes first: after Tidy up, its files are in the other blocks.
    const askBox = list.querySelector<HTMLElement>(":scope > .ask");
    if (askBox) {
      fold(askBox, 0, 320);
      for (const g of desk.querySelectorAll('.chutes g[data-key^="ask:"]')) g.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 160, fill: "forwards" });
      await wait(280);
      if (stopped()) return;
    }

    const byPlace = view() === "place";
    if (!byPlace) anchors = new Map();
    const flows = moving.map((d) => {
      const blk = byPlace ? list.querySelector<HTMLElement>(`.blk[data-key="${CSS.escape(d.key)}"]`) : null;
      const rows = blk ? [...blk.querySelectorAll<HTMLElement>(".frow, .morerow")] : [...list.querySelectorAll<HTMLElement>(`.frow[data-key="${CSS.escape(d.key)}"]`)];
      return { d, blk, rows, top: (blk ?? rows[0])?.getBoundingClientRect().top ?? Infinity };
    });
    // From the top of the list down.
    flows.sort((a, b) => a.top - b.top);
    const inView = (el: Element) => {
      const L = list.getBoundingClientRect();
      const b = el.getBoundingClientRect();
      return b.bottom > L.top + 6 && b.top < L.bottom - 6;
    };
    /** How far apart the rows of a block leave, and how long one takes. */
    const STEP = 70;
    const OUT = 260;
    /** The length of a packet, without its round ends: short, so a packet is a dot with a little stretch. */
    const DASH = 3;
    const gap = Math.min(130, 2200 / Math.max(1, flows.length));
    await Promise.all(
      flows.map(async (f, i) => {
        await wait(i * gap);
        if (stopped()) return;
        const key = f.d.key;
        const seenRows = f.rows.filter(inView);
        const start = f.blk ?? seenRows[0];
        const seen = !!start && inView(start);
        // The chute stays as it starts: a block that comes into view later keeps its stub.
        held.set(key, !seen);
        anchors?.set(key, { el: seen ? start : null, n: f.d.count });

        // The rows go to the spout one by one, and the block closes behind them.
        let drain = 0;
        if (seen) {
          const mid = start.getBoundingClientRect();
          seenRows.forEach((row, j) => {
            const at = 40 + Math.min(j, 10) * STEP;
            const r = row.getBoundingClientRect();
            const dy = f.blk ? (mid.top + mid.height / 2 - (r.top + r.height / 2)) * 0.2 : 0;
            row.style.transformOrigin = "right center";
            animate(
              row,
              [
                { opacity: 1, transform: "none" },
                { opacity: 0, transform: `translate(44px, ${dy}px) scale(0.96)` },
              ],
              { duration: OUT, delay: at, easing: "cubic-bezier(0.5, 0, 0.9, 0.6)" },
            );
            fold(row, at + 150, 240, false);
            drain = Math.max(drain, at + 150);
          });
          for (const row of f.rows) if (!seenRows.includes(row)) fold(row, drain, 1);
          if (f.blk) {
            // What is left of the block: its name, if it shows, and its edges.
            const name = f.blk.querySelector<HTMLElement>(".blk-name");
            if (name?.offsetHeight) fold(name, drain, 240);
            const cs = getComputedStyle(f.blk);
            animate(
              f.blk,
              [
                { marginBottom: cs.marginBottom, paddingTop: cs.paddingTop, paddingBottom: cs.paddingBottom, opacity: 1 },
                { marginBottom: "0px", paddingTop: "0px", paddingBottom: "0px", opacity: 0 },
              ],
              { duration: 240, delay: drain },
            );
          }
        } else if (f.blk) fold(f.blk, 0, 1);
        else for (const row of f.rows) fold(row, 0, 1);

        // The route of this chute is in the page one frame after the measure.
        measure();
        await nextFrame();
        await nextFrame();
        if (stopped()) return;
        const g = desk.querySelector<SVGGElement>(`.chutes g[data-key="${CSS.escape(key)}"]`);
        const packet = g?.querySelector<SVGPathElement>(".packet");
        const target = drawerEl(key);
        const slot = slotOf(key);
        const k = Math.max(2, Math.min(12, Math.round(Math.log2(f.d.count + 1) * 2)));
        /** When the first packet is at the drawer, and how long the packets take to come in after that. */
        let arrive = 0;
        let pour = 240;
        let done = Promise.resolve<unknown>(undefined);
        if (g && packet) {
          // The paths have a length of 100, so the packets stay on the chute when it moves.
          const len = Math.max(1, packet.getTotalLength());
          const u = 100 / len;
          const speed = Math.max(len, 320) / 540;
          // The packets leave in step with the rows.
          const space = Math.max(22, Math.min(48, (speed * drain) / (k - 1)));
          const train = (k - 1) * space + DASH;
          const dashes = `${Array.from({ length: k - 1 }, () => `${DASH * u} ${(space - DASH) * u}`).join(" ")} ${DASH * u} ${100 + train * u + 20}`.trim();
          const from = (train + 5) * u;
          // One long dash for the chute itself: it ends where the last packet is.
          const whole = `${from + 110} ${from + 220}`;
          const to = -100 - 5 * u;
          const ms = (len + train + 10) / speed;
          // The packets fall: slow out of the spout, fast into the drawer. The curve is close to t², so
          // the first packet, a part `reach` of the way along, is at the drawer at √reach of the time.
          const o: KeyframeAnimationOptions = { duration: ms, delay: 60, easing: "cubic-bezier(0.11, 0, 0.5, 0)", fill: "forwards" };
          const reach = Math.sqrt(len / (len + train + 10));
          arrive = 60 + ms * reach;
          pour = ms * (1 - reach) + 160;
          const a = packet.animate(
            [
              { visibility: "visible", strokeDasharray: dashes, strokeDashoffset: from },
              { visibility: "visible", strokeDasharray: dashes, strokeDashoffset: to },
            ],
            o,
          );
          // The chute goes into the drawer behind the last packet.
          for (const t of g.querySelectorAll(".tube, .core"))
            t.animate(
              [
                { strokeDasharray: whole, strokeDashoffset: from },
                { strokeDasharray: whole, strokeDashoffset: to },
              ],
              o,
            );
          done = a.finished.catch(() => undefined);
        }
        await wait(arrive);
        if (stopped()) return;
        // The drawer takes the files: it gives a little, its number lights up and counts.
        if (target) {
          target.classList.remove("take");
          void target.offsetWidth;
          target.classList.add("take");
        }
        count(slot)?.animate([{ opacity: 0.35 }, { opacity: 1 }], { duration: 160, fill: "forwards" });
        tick(slot, f.d.count, pour);
        await Promise.all([done, wait(pour)]);
      }),
    );
    await Promise.all(folds);
    if (stopped()) return;
    // The result shows no chutes: the one from the files that stay goes too.
    desk.querySelector(`.chutes g[data-key="${CSS.escape(KEEP)}"]`)?.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 200, fill: "forwards" });
    keptHeight = list.querySelector<HTMLElement>(`.blk[data-key="${CSS.escape(KEEP)}"]`)?.offsetHeight ?? 0;
    await wait(180);
    following = false;
  }
  /** What each drawer counts up to in this flow: more than one place can go to "small places". */
  const goals = new Map<string, number>();
  const ticking = new Map<string, number>();
  /** Count a drawer up by `add` more files. */
  function tick(key: string, add: number, ms: number) {
    const me = run;
    const id = (ticking.get(key) ?? 0) + 1;
    ticking.set(key, id);
    const from = ticks()?.[key] ?? 0;
    const to = (goals.get(key) ?? 0) + add;
    goals.set(key, to);
    const t0 = performance.now();
    const step = (t: number) => {
      // A newer count for this drawer, or the end of the flow, stops this one.
      if (me !== run || ticking.get(key) !== id) return;
      const k = Math.min(1, Math.max(0, (t - t0) / ms));
      setTicks((all) => ({ ...all, [key]: Math.round(from + (to - from) * (1 - (1 - k) ** 3)) }));
      if (k < 1) requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  }
  function settle() {
    run++;
    held.clear();
    anchors = undefined;
    setFlowing(false);
    setTicks(undefined);
    // Only the flow's own animations: the result that comes with the new plan has CSS animations of its own.
    for (const a of desk.getAnimations({ subtree: true })) if (!(a instanceof CSSAnimation || a instanceof CSSTransition)) a.cancel();
    for (const el of desk.querySelectorAll(".dr.take")) el.classList.remove("take");
    for (const el of list.querySelectorAll<HTMLElement>(".frow")) el.style.transformOrigin = "";
  }
  // A new plan (after apply, or a reload) shows its own numbers again.
  const planState = createMemo(() => props.plan.state);
  createEffect(planState, () => settle(), { defer: true });

  /** The blocks open again after the result ("See what moved"). Their chutes wait, then come at their new places. */
  const [opening, setOpening] = createSignal(false);
  /** The height of the files that stay, at the end of the flow: the answers from "Your call" join them after it. */
  let keptHeight: number | undefined;
  let wasCleared = props.cleared;
  createEffect(
    () => props.cleared,
    (now) => {
      if (wasCleared && !now) void open();
      if (!wasCleared && now) void grow();
      wasCleared = now;
    },
  );
  async function grow() {
    const from = keptHeight;
    keptHeight = undefined;
    if (from === undefined || matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    await new Promise((r) => requestAnimationFrame(r));
    const blk = list.querySelector<HTMLElement>(`.blk[data-key="${CSS.escape(KEEP)}"]`);
    if (!blk || blk.offsetHeight === from) return;
    const a = blk.animate([{ height: `${from}px`, overflow: "hidden" }, { height: `${blk.offsetHeight}px`, overflow: "hidden" }], { duration: 320, easing: "cubic-bezier(0.22, 1, 0.36, 1)" });
    await a.finished.catch(() => undefined);
    remeasure();
  }
  async function open() {
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    setOpening(true);
    await new Promise((r) => requestAnimationFrame(r));
    const blks = [...list.querySelectorAll<HTMLElement>(".blk")].filter((b) => b.dataset.key !== KEEP);
    const anims = blks.map((b, i) => {
      const cs = getComputedStyle(b);
      return b.animate(
        [
          { height: "0px", marginBottom: "0px", paddingTop: "0px", paddingBottom: "0px", opacity: 0, overflow: "hidden" },
          { height: `${b.offsetHeight}px`, marginBottom: cs.marginBottom, paddingTop: cs.paddingTop, paddingBottom: cs.paddingBottom, opacity: 1, overflow: "hidden" },
        ],
        { duration: 360, delay: Math.min(i, 8) * 70, easing: "cubic-bezier(0.22, 1, 0.36, 1)", fill: "backwards" },
      ).finished;
    });
    await Promise.all(anims.map((a) => a.catch(() => undefined)));
    measure();
    setOpening(false);
  }

  // ---------------------------------------------------------------- parts

  const hl = (s: string | undefined): JSX.Element => {
    const text = s ?? "";
    const needle = query();
    if (!needle) return text;
    const lo = text.toLowerCase();
    const out: JSX.Element[] = [];
    let i = 0;
    let j = lo.indexOf(needle);
    while (j >= 0) {
      out.push(text.slice(i, j), <mark>{text.slice(j, j + needle.length)}</mark>);
      i = j + needle.length;
      j = lo.indexOf(needle, i);
    }
    out.push(text.slice(i));
    return out;
  };

  const Row = (rp: { item: PlanItem }) => {
    const item = () => rp.item;
    const key = () => drawerOf(item());
    const d = () => drawer(key());
    const byRow = () => view() !== "place";
    const why = (): JSX.Element => {
      const i = item();
      if (i.status === "failed" || i.status === "invalid") return <span class="warn">⚠ {i.note}</span>;
      const recent = recentText(i);
      if (recent) return hl(recent);
      if (query() && i.newName && basename(i.file).toLowerCase().includes(query())) return <span class="was">was {hl(basename(i.file))}</span>;
      return hl(i.reason ?? (i.status === "skipped" ? i.note : ""));
    };
    const where = () => relative(item().file, props.plan.source);
    const otherWarnings = () => (item().warnings ?? []).filter((w) => !w.startsWith("conflict:"));
    return (
      <div
        class={["frow", { place: byRow(), lit: byRow() && lit().has(key()) && (!oneFile() || hoverRow()?.dataset.file === item().file), sel: props.selected.has(item().file), glow: flash() === item().file, done: !props.editable }]}
        style={byRow() ? tint(d()) : undefined}
        data-file={item().file}
        data-key={byRow() ? key() : undefined}
        aria-label={`${nameOf(item())}: ${d()?.name ?? ""}${props.selected.has(item().file) ? ", selected" : ""}`}
      >
        <Show when={props.selecting && props.editable}>
          <Check item={item()} />
        </Show>
        <FileIcon name={nameOf(item())} />
        <Show when={isEditing(item())} fallback={<b
              class={["nm", { ren: renamable(item()) }]}
              title={`${item().newName ? `Renamed from ${where()}` : where()}${renamable(item()) ? "\nClick to rename" : ""}`}
            >
              {hl(nameOf(item()))}
            </b>}>
          <NameEdit item={item()} onRename={props.actions.rename} onClose={endRename} />
        </Show>
        <span class="why">{why()}</span>
        <span class="meta">
          <Show when={otherWarnings().length}>
            <span class="warn" title={otherWarnings().join("\n")}>
              ⚠
            </span>
          </Show>
          <Show when={isMine(item()) && props.editable}>
            <span class="mine">You</span>
          </Show>
          <Show when={!isMine(item()) && item().newName}>
            <span class="rn" title={`Renamed from ${basename(item().file)}`}>
              renamed
            </span>
          </Show>
          <Show when={byRow()}>
            <span class="to-chip place" style={tint(d())}>
              <i />
              {d()?.name}
            </span>
          </Show>
          <Show when={!props.editable}>
            <DoneState item={item()} busy={props.busy} onPutBack={() => props.actions.putBack(item())} />
          </Show>
          <Show when={props.editable && !props.selecting && !isEditing(item())}>
            {/* Like a pop-up menu's arrows: a click on the row changes where the file goes. A button, so that the keyboard can do it too. */}
            <button
              type="button"
              class="chg"
              title="Change where this file goes"
              aria-label={`Change where ${nameOf(item())} goes`}
              disabled={props.busy}
              onClick={(e) => {
                const row = e.currentTarget.closest(".frow");
                if (row) pickAt(item(), row);
              }}
            />
          </Show>
        </span>
      </div>
    );
  };

  const BlockView = (bp: { k: string }) => {
    const b = () => blockOf(bp.k);
    return (
      <Show when={b()}>
        {(blk) => (
          <>
            <Show when={blk().small && blocks().find((x) => x.small)?.key === blk().key}>
              <div class="blk-sep">
                <span>{plural(fit().hidden.length, "small place")}</span> They have few files, so they share one drawer
              </div>
            </Show>
            <div
              class={["blk", { place: !!blk().drawer, sec: !blk().drawer, bare: !blk().drawer && !blk().title, lit: !!blk().drawer && lit().has(blk().key) }]}
              style={blk().drawer ? tint(blk().drawer) : undefined}
              data-key={blk().drawer ? blk().key : undefined}
            >
              <Show when={blk().drawer}>
                {(d) => (
                  <div class={["blk-name", { always: !!blk().small }]}>
                    {d().name}
                    <small>{d().path}</small>
                    <span class="n">{blk().items.length}</span>
                  </div>
                )}
              </Show>
              <Show when={blk().title}>
                <div class="sec-head">
                  <b>{blk().title}</b>
                  <span class="n">{blk().items.length}</span>
                  <span class="sec-to">
                    <For each={blk().to?.slice(0, 3)}>
                      {(t) => (
                        <span class="to-chip place" style={tint(t.drawer)}>
                          <i />
                          {t.drawer.name} <small>{t.n}</small>
                        </span>
                      )}
                    </For>
                    <Show when={(blk().to?.length ?? 0) > 3}>
                      <span class="more-p">+{(blk().to?.length ?? 0) - 3}</span>
                    </Show>
                  </span>
                </div>
              </Show>
              <For each={blk().items.slice(0, limit(blk()))}>{(item) => <Row item={item} />}</For>
              <Show when={blk().items.length > limit(blk())}>
                <button type="button" class="morerow" onClick={() => showMore(blk())}>
                  {plural(blk().items.length - limit(blk()), "more file")}
                  {blk().items.length - limit(blk()) > step() ? ` · show ${step()}` : ""}
                </button>
              </Show>
            </div>
          </>
        )}
      </Show>
    );
  };

  return (
    <div
      ref={desk}
      class={["desk", { flowing: flowing(), narrow: !wide(), done: !props.editable, tidied: props.cleared }]}
      onPointerOver={onPointerOver}
      onPointerLeave={onPointerLeave}
    >
      <section ref={src} class="pane src" aria-label={`Files from ${basename(props.plan.source)}`}>
        <div class="src-head">
          <h2>From {basename(props.plan.source)}</h2>
          <span class="info">{query() ? (found() ? plural(found(), "file matches", "files match") : "No match") : plural(props.plan.items.length, "file")}</span>
          <label class="find">
            <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true">
              <circle cx="7" cy="7" r="4.8" />
              <path d="m10.6 10.6 3.4 3.4" />
            </svg>
            <input
              ref={find}
              type="search"
              placeholder="Find a file"
              aria-label="Find a file in this plan"
              autocomplete="off"
              spellcheck="false"
              value={q()}
              onInput={(e) => setQ(e.currentTarget.value)}
              onKeyDown={(e) => {
                if (e.key === "Escape") {
                  setQ("");
                  find.blur();
                }
              }}
            />
            <kbd>/</kbd>
            <button type="button" class="clear" aria-label="Clear" onClick={() => (setQ(""), find.focus())}>
              ×
            </button>
          </label>
        </div>
        <div class="viewbar" role="toolbar" aria-label="How to show the files">
          <span class="vb-l" id="group-by">
            Group by
          </span>
          <div class="segc" role="radiogroup" aria-labelledby="group-by">
            <For each={[["place", "Place"], ["type", "File type"], ["none", "None"]] as const}>
              {([v, label]) => (
                <button type="button" role="radio" aria-checked={view() === v ? "true" : "false"} disabled={flowing()} onClick={() => changeView(v)}>
                  {label}
                </button>
              )}
            </For>
          </div>
          <label class="vb-sort">
            <span class="vb-l">Sort</span>
            <select aria-label="Sort files" value={sort()} onChange={(e) => (setSort(e.currentTarget.value as Sort), setShown({}))}>
              <option value="look">Worth a look first</option>
              <option value="name">Name</option>
              <option value="type">File type</option>
            </select>
          </label>
          <Show when={props.editable}>
            <button
              type="button"
              class="vb-select"
              aria-pressed={props.selecting ? "true" : "false"}
              title={props.selecting ? "Stop selecting files" : "Select many files, and move them together"}
              disabled={flowing()}
              onClick={() => props.onSelecting(!props.selecting)}
            >
              Select
            </button>
          </Show>
        </div>
        <div ref={list} class={["list", { dim: lit().size > 0 && !oneFile(), byrow: view() !== "place", selecting: props.selecting && props.editable }]} onScroll={remeasure} onPointerDown={onPointerDown} onClick={onClick}>
          <Show when={asks().length}>
            <AskStrip
              items={asks()}
              finding={!!query()}
              lit={lit()}
              hl={hl}
              drawer={drawer}
              colorOf={colorOf}
              trash={props.trash}
              busy={props.busy}
              onMove={props.actions.move}
              onRename={props.actions.rename}
              editing={(item) => isEditing(item)}
              renamable={renamable}
              check={props.selecting ? (item) => <Check item={item} /> : undefined}
              selected={props.selected}
              onEdit={startRename}
              onEndEdit={endRename}
              onPick={(item, el) => pickAt(item, el)}
              source={basename(props.plan.source)}
              folded={askFolded() && !query()}
              onFold={() => setAskFolded(!askFolded())}
            />
          </Show>
          <Show when={props.editable && !query() && !askCount() && !flowing() && props.plan.items.length}>
            <div class="sure-note">
              <span>
                <b>{props.plan.items.some(isMine) ? "You answered every question." : "The agent is sure about every file."}</b> Look through the places, or tidy up.
              </span>
            </div>
          </Show>
          <For each={blocks().map((b) => b.key)}>{(k) => <BlockView k={k} />}</For>
          <Show when={props.cleared}>{props.result}</Show>
          <Show when={query() && !found()}>
            <div class="empty">
              <b>No file matches “{q().trim()}”.</b>Find looks at file names, new names and the agent's reasons.
            </div>
          </Show>
          <Show when={below() > 0}>
            <button type="button" class="below" tabindex="-1" onClick={() => list.scrollBy({ top: list.clientHeight * 0.8, behavior: "smooth" })}>
              ↓ {plural(below(), "more place")} below
            </button>
          </Show>
        </div>
      </section>

      <svg class={["chutes", { dim: lit().size > 0, opening: opening() }]} aria-hidden="true">
        {/* By key: a re-measure makes new routes for the same chutes. */}
        <For each={routes()} keyed={(r) => r.key}>
          {(r) => (
            <g class={["place", { off: r().off, lit: lit().has(r().to), came: r().came }]} style={tint(colorOf(r().to))} data-key={r().key}>
              <Show when={r().kind === "tube"} fallback={<path class={`${r().kind}-line`} d={r().d} />}>
                {/* A length of 100 for each: the flow of Tidy up moves dashes along them. */}
                <path class="tube" d={r().d} pathLength="100" stroke-width={width(r().n) + 6} />
                <path class="core" d={r().d} pathLength="100" stroke-width={Math.max(2, width(r().n) * 0.34)} />
                <path class="packet" d={r().d} pathLength="100" />
              </Show>
            </g>
          )}
        </For>
      </svg>

      <section ref={cab} class={["pane cab", { tight: fit().height < 42, dim: !!query() }]} onScroll={remeasure} style={{ "--gap": `${fit().gap}px`, "--dh": `${fit().height}px` }} aria-label="Where the files go">
        <div class="cab-head">
          <span>{props.editable ? "Drawers in this plan" : props.plan.discarded ? "Where the files would go" : "Where the files are"}</span>
          <span>{props.drawers.length}</span>
        </div>
        {/* By key: the drawers are made again each time the plan changes. */}
        <For each={fit().shown} keyed={(d) => d.key}>
          {(d) => (
            <button
              type="button"
              class={["dr place", { lit: lit().has(d().key), hit: !query() || hasHit(d().key) }]}
              style={tint(d())}
              data-key={d().key}
              title={drawerTitle(d())}
              onClick={() => goTo(d().key)}
            >
              <span class="pl">
                <b>{d().name}</b>
                <Show when={d().undecided} fallback={<span>{d().path}</span>}>
                  <span class="sub-undecided">
                    <em>{d().undecided} not decided</em> · {d().path}
                  </span>
                </Show>
              </span>
              <span class="cnt">
                {(ticks()?.[d().key] ?? d().count).toLocaleString()}
                <small>{d().count === 1 ? "file" : "files"}</small>
              </span>
              <span class="hd" />
            </button>
          )}
        </For>
        <Show when={fit().hidden.length}>
          <button
            type="button"
            class={["dr more", { lit: fit().hidden.some((d) => lit().has(d.key)), hit: !query() || fit().hidden.some((d) => hasHit(d.key)) }]}
            style={{ "--pc": "var(--faint)", "--tabs": tabs(fit().hidden) }}
            data-key="_small"
            title="Places with few files in this plan. Click to see them."
            onClick={(e) => {
              const r = e.currentTarget.getBoundingClientRect();
              setSmallMenu({ x: r.left - 312, y: r.top });
            }}
          >
            <span class="pl">
              <b>
                {plural(fit().hidden.length, "small place")}
                <small>{fit().hidden.map((d) => d.name).join(", ")}</small>
              </b>
            </span>
            <span class="cnt">
              {(ticks()?._small ?? fit().hidden.reduce((s, d) => s + d.count, 0)).toLocaleString()}
              <small>files</small>
            </span>
            <span class="hd" />
          </button>
        </Show>
        <Show when={props.editable && otherPlaces().length}>
          <div class="dr all" data-key="_all" style={{ "--tabs": tabs(otherPlaces().map((p) => colorOf(`place:${p.name}`))) }} title="Your places that this plan doesn't use. Drop files here to send them to one of them.">
            <span class="pl">
              <b>
                Other places<small>not in this plan</small>
              </b>
            </span>
            <span class="cnt">{otherPlaces().length}</span>
            <span class="hd" />
          </div>
        </Show>
      </section>

      <Show when={smallMenu()}>
        {(at) => (
          <SmallPlaces
            at={at()}
            drawers={fit().hidden}
            onGo={(key) => {
              setSmallMenu(undefined);
              goTo(key);
            }}
            onLight={(key) => light([key])}
            onClose={() => setSmallMenu(undefined)}
          />
        )}
      </Show>
    </div>
  );

  function hasHit(key: string) {
    return props.plan.items.some((i) => drawerOf(i) === key && matches(i, query()));
  }
}

/** A drawer's tooltip: its folder, and why its files stay when nobody decided. */
function drawerTitle(d: Drawer): string {
  return d.undecided ? `${d.path}\n${plural(d.count - d.undecided, "file")} stay on purpose. ${plural(d.undecided, "file")} stay because nobody decided yet.` : d.path;
}

/** Stripes in the colors of some places, for a drawer that stands for many. */
function tabs(ds: { hue: number | null }[]): string {
  return ds
    .slice(0, 8)
    .map((d, i) => `${d.hue == null ? "var(--faint)" : `oklch(var(--place-l) var(--place-c) ${d.hue})`} ${i * 5}px ${i * 5 + 5}px`)
    .join(",");
}

/** The drawer that an unanswered question sends the file to. */
export function askTarget(item: PlanItem): string {
  const a = askOf(item);
  if (a === "guess" || a === "clash") return drawerOf(item);
  return KEEP;
}

/** What happened to a file of an applied plan, and a way to put it back. */
function DoneState(props: { item: PlanItem; busy: boolean; onPutBack: () => void }) {
  return (
    <Show
      when={props.item.undo === "available"}
      fallback={
        <span class="state">
          {props.item.undo === "putBack"
            ? "put back"
            : props.item.undo === "systemTrash"
              ? "in the system Trash"
              : props.item.undo === "forgotten"
                ? "can't be put back"
                : props.item.status === "pending"
                  ? "not moved"
                  : ""}
        </span>
      }
    >
      <button type="button" class="mv" disabled={props.busy} title="Put this file back where it was" onClick={() => props.onPutBack()}>
        Put back
      </button>
    </Show>
  );
}

/**
 * Files that need your call, in groups by why they need it, one line each. Each group's heading
 * says once what happens if you don't answer. The choice with a ring is what tidybot does then. A
 * file with no place, or one that can't move, has no ring: nobody decided, and it stays only
 * because nothing happens to it. "Leave it" is a decision, like the other answers.
 * A dashed chute goes from each to its drawer; a dotted one when nothing is decided.
 */
function AskStrip(props: {
  items: PlanItem[];
  /** Find is on: show every match. */
  finding: boolean;
  lit: ReadonlySet<string>;
  hl: (s: string | undefined) => JSX.Element;
  drawer: (key: string) => Drawer | undefined;
  colorOf: (key: string) => { hue: number | null };
  trash: TrashStatus;
  busy: boolean;
  onMove: (files: PlanItem[], key: string) => Promise<boolean>;
  onRename: (item: PlanItem, name: string | null) => Promise<boolean>;
  /** The file's name is being typed in its row. */
  editing: (item: PlanItem) => boolean;
  /** A click on the name opens the name field. */
  renamable: (item: PlanItem) => boolean;
  /** Select mode: the row's checkbox. The answers then don't show, and a click on the row selects it. */
  check?: (item: PlanItem) => JSX.Element;
  selected: ReadonlySet<string>;
  onEdit: (item: PlanItem) => void;
  onEndEdit: () => void;
  onPick: (item: PlanItem, el: Element) => void;
  /** The source folder's name. */
  source: string;
  /** Only the heading shows. */
  folded: boolean;
  onFold: () => void;
}) {
  const label = (key: string) => (key === KEEP ? "Leave it" : key === TRASH ? "Delete" : (props.drawer(key)?.name ?? (key.startsWith("place:") ? key.slice(6) : basename(key.slice(5)))));
  const total = () => props.items.length;
  const someRing = () => props.items.some((i) => !isUndecided(askOf(i)));
  /** The files of each group, in the order of the list (the desk sorts the files by group). */
  const byKind = createMemo(() => {
    const out = new Map<Ask, PlanItem[]>();
    for (const i of props.items) {
      const k = askOf(i);
      if (k) out.set(k, [...(out.get(k) ?? []), i]);
    }
    return out;
  });
  const kinds = () => ASK_GROUPS.map((g) => g.kind).filter((k) => byKind().has(k));
  const filesOf = (kind: Ask) => byKind().get(kind) ?? [];
  const countOf = (kind: Ask) => filesOf(kind).length;
  // A long group shows its first lines, so that each group shows.
  const [all, setAll] = createSignal<ReadonlySet<Ask>>(new Set());
  const shownOf = (kind: Ask) => {
    const files = filesOf(kind);
    return all().has(kind) || props.finding || files.length <= ASK_PEEK + 1 ? files : files.slice(0, ASK_PEEK);
  };
  const groupOf = (kind: Ask) => ASK_GROUPS.find((g) => g.kind === kind) as (typeof ASK_GROUPS)[number];

  const Row = (rp: { item: PlanItem }) => {
    const item = rp.item;
    const kind = () => askOf(item) as Ask;
    const open = () => isUndecided(kind());
    const target = () => askTarget(item);
    const why = () =>
      kind() === "clash" ? clashText(item) : kind() === "problem" ? item.note : (item.reason ?? (kind() === "none" ? "The agent found no place for it." : ""));
    /** A place used just now, as a second answer. The same for every file, so it shows only on the row you point to. */
    const Chip = (c: { k: string; text?: string; dflt?: boolean; title?: string; onClick: () => void }) => (
      <button
        type="button"
        class={["ans place", { dflt: !!c.dflt }]}
        style={tint(props.colorOf(c.k))}
        title={c.title ?? (c.dflt ? `${c.text ?? label(c.k)}: used if you don't answer` : (c.text ?? label(c.k)))}
        disabled={props.busy}
        onClick={() => c.onClick()}
      >
        <span>{c.text ?? label(c.k)}</span>
      </button>
    );
    return (
      <div
        class={["askrow place", { lit: props.lit.has(target()), undecided: open(), sel: props.selected.has(item.file) }]}
        style={tint(props.colorOf(target()))}
        data-file={item.file}
        data-key={target()}
        title={props.check ? undefined : "Drag to a drawer, or pick"}
      >
        {props.check?.(item)}
        <FileIcon name={nameOf(item)} />
        <span class="t">
          <b>
            <Show
              when={props.editing(item)}
              fallback={
                <span class={["nm", { ren: props.renamable(item) }]} title={props.renamable(item) ? `${nameOf(item)}\nClick to rename` : nameOf(item)}>
                  {props.hl(nameOf(item))}
                </span>
              }
            >
              <NameEdit item={item} onRename={props.onRename} onClose={props.onEndEdit} />
            </Show>
          </b>
          <span title={why()}>{props.hl(why())}</span>
        </span>
        <Show when={!props.check}>
        <span class="opts">
          <Show when={kind() === "guess"}>
            <Chip k={target()} dflt onClick={() => void props.onMove([item], target())} />
          </Show>
          <Show when={kind() === "clash"}>
            <Chip k={target()} text="Keep both" dflt title={`Used if you don't answer: the file gets a number, as in “${numbered(nameOf(item))}”`} onClick={() => void props.onRename(item, numbered(nameOf(item)))} />
            <Show when={sameContent(item) && props.trash.enabled}>
              <Chip k={TRASH} text="Delete this copy" onClick={() => void props.onMove([item], TRASH)} />
            </Show>
            <Chip k={target()} text="Rename…" title="Give it a name that is free there" onClick={() => props.onEdit(item)} />
            <Chip k={KEEP} title={`Don't move it: it stays in ${props.source}`} onClick={() => void props.onMove([item], KEEP)} />
          </Show>
          <Show when={open()}>
            <Chip k={KEEP} title={`Decide to keep it in ${props.source}. It leaves this list.`} onClick={() => void props.onMove([item], KEEP)} />
            <Show when={item.status === "failed" && targetOf(item) !== KEEP}>
              <Chip k={targetOf(item)} text="Try again" title={`Move it to ${label(targetOf(item))} again`} onClick={() => void props.onMove([item], targetOf(item))} />
            </Show>
          </Show>
          <button type="button" class="ans other" aria-label="Another place" title="Another place" disabled={props.busy} onClick={(e) => props.onPick(item, e.currentTarget)}>
            …
          </button>
        </span>
        </Show>
      </div>
    );
  };

  return (
    <div class="ask">
      <button type="button" class="ask-head" aria-expanded={props.folded ? "false" : "true"} title={props.folded ? "Show the files that need your call" : "Hide the files that need your call"} onClick={() => props.onFold()}>
        <svg class="chevron" viewBox="0 0 10 10" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <path d="m3.5 1.5 3.5 3.5-3.5 3.5" />
        </svg>
        <b>Your call · {total()}</b>
        <Show when={someRing()}>
          <span>A ring marks what happens if you don't answer</span>
        </Show>
      </button>
      <Show when={!props.folded}>
        <For each={kinds()}>
          {(kind) => (
            <>
              <div class="ask-sub">
                <b>
                  {groupOf(kind).title} · {countOf(kind)}
                </b>
                <span>{groupOf(kind).note(countOf(kind), props.source)}</span>
              </div>
              <For each={shownOf(kind)}>{(item) => <Row item={item} />}</For>
              <Show when={shownOf(kind).length < countOf(kind)}>
                <button type="button" class="morerow" style={{ "--pc": "var(--warn-fill)" }} onClick={() => setAll(new Set([...all(), kind]))}>
                  {plural(countOf(kind) - shownOf(kind).length, "more file")}
                </button>
              </Show>
            </>
          )}
        </For>
      </Show>
    </div>
  );
}

/** The groups of "Your call", in the order the desk sorts them (ASK_ORDER). Each says once what
 * happens to its files if you don't answer. */
const ASK_GROUPS: { kind: Ask; title: string; note: (n: number, source: string) => string }[] = [
  { kind: "problem", title: "Can't move", note: (n, src) => `${n === 1 ? "It stays" : "They stay"} in ${src} until you choose.` },
  { kind: "clash", title: "Same name", note: (n) => `A file with this name is already there. If you don't answer, ${n === 1 ? "the file gets" : "each file gets"} a number.` },
  { kind: "none", title: "No place fits", note: (n, src) => `The agent found no place. ${n === 1 ? "It stays" : "They stay"} in ${src} until you choose.` },
  { kind: "guess", title: "Not sure", note: () => "If you don't answer, the agent's guess (with a ring) is used." },
];

/** The files shown at first in each group of "Your call" when the group is long. */
const ASK_PEEK = 3;

/** The places in the drawer for small places. */
function SmallPlaces(props: { at: { x: number; y: number }; drawers: Drawer[]; onGo: (key: string) => void; onLight: (key: string) => void; onClose: () => void }) {
  let el!: HTMLDivElement;
  const outside = (e: PointerEvent) => !el.contains(e.target as Node) && props.onClose();
  onSettled(() => {
    // Keep the whole menu in the window.
    const r = el.getBoundingClientRect();
    el.style.left = `${Math.max(12, Math.min(props.at.x, innerWidth - r.width - 12))}px`;
    el.style.top = `${Math.max(12, Math.min(props.at.y - r.height / 2, innerHeight - r.height - 12))}px`;
    const timer = setTimeout(() => addEventListener("pointerdown", outside), 0);
    return () => {
      clearTimeout(timer);
      removeEventListener("pointerdown", outside);
    };
  });
  return (
    <div ref={el} class="picker" role="dialog" aria-label="Small places" style={{ left: `${props.at.x}px`, top: `${props.at.y}px` }}>
      <div class="pk-head">{plural(props.drawers.length, "place")} with few files</div>
      <div class="pk-list">
        <For each={props.drawers}>
          {(d) => (
            <button type="button" class="pk-opt place" style={tint(d)} onClick={() => props.onGo(d.key)} onPointerOver={() => props.onLight(d.key)}>
              <i />
              <span>{d.name}</span>
              <small>{d.count}</small>
            </button>
          )}
        </For>
      </div>
    </div>
  );
}

/** Focus the first control of a row (rows are not focusable themselves). */
function focusIn(row: Element | null | undefined) {
  row?.querySelector<HTMLElement>("input, button:not(:disabled)")?.focus({ preventScroll: true });
}
