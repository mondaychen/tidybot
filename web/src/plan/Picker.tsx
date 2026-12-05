import type { PlaceInfo, PlanItem, TrashStatus } from "@contract";
import { For, Show, createMemo, createSignal, onSettled } from "solid-js";
import { basename, plural } from "../format";
import { KEEP, TRASH, canRename, drawerOf, hueOfKey, nameOf, tint } from "./model";

/** The end of a long path: "…/Finance/Receipts". */
function short(path: string): string {
  const parts = path.split(/[\\/]/);
  return parts.length > 3 ? `…/${parts.slice(-2).join("/")}` : path;
}

/** Where the picker opens, in window coordinates. */
export interface PickAt {
  x: number;
  y: number;
}

/**
 * A popover to choose where files go: the places used just now, all places, and then "leave it",
 * "delete", another folder, or (one file) a new name. Type to filter; Enter picks the first match.
 */
export function Picker(props: {
  files: PlanItem[];
  at: PickAt;
  places: PlaceInfo[];
  /** Drawer keys used just now, newest first. */
  recent: string[];
  trash: TrashStatus;
  source: string;
  tildify: (p: string) => string;
  onMove: (key: string) => void;
  /** Null keeps the old name. Resolves to false when it failed. */
  onRename: (name: string | null) => Promise<boolean>;
  onClose: () => void;
}) {
  let el!: HTMLDivElement;
  let find!: HTMLInputElement;
  const [q, setQ] = createSignal("");
  const [mode, setMode] = createSignal<"pick" | "folder" | "rename">("pick");
  const one = () => (props.files.length === 1 ? props.files[0] : undefined);
  const what = () => {
    const f = one();
    return f ? nameOf(f) : plural(props.files.length, "file");
  };
  /** The drawer that all the files are in now, if they share one. */
  const now = createMemo(() => {
    const keys = new Set(props.files.map(drawerOf));
    return keys.size === 1 ? [...keys][0] : undefined;
  });

  type Opt = { key: string; name: string; hint: string; hue: number | null; disabled?: string };
  const src = () => basename(props.source);
  const nameOfKey = (key: string) =>
    key === KEEP ? `Leave it in ${src()}` : key === TRASH ? "Delete" : key.startsWith("place:") ? key.slice(6) : basename(props.tildify(key.slice(5)));
  const opt = (key: string, hint = ""): Opt => ({
    key,
    name: nameOfKey(key),
    hint: key === now() ? "now" : hint,
    hue: hueOfKey(key, props.places),
    disabled: key === TRASH && !props.trash.enabled ? `Deleting is off: ${props.trash.reason}` : undefined,
  });
  const recent = () => props.recent.filter((k) => k !== now()).slice(0, 3).map((k) => opt(k, "used just now"));
  const places = () => props.places.map((p) => opt(`place:${p.name}`, short(props.tildify(p.path))));
  const other = () => [opt(KEEP), opt(TRASH, props.trash.enabled ? (props.trash.target === "system" ? "to the system Trash" : "to the trash folder") : "off in Setup")];

  const shown = (o: Opt) => {
    const s = q().trim().toLowerCase();
    return !s || `${o.name} ${o.hint}`.toLowerCase().includes(s);
  };
  const first = () => [...recent(), ...places(), ...other()].find((o) => shown(o) && !o.disabled);

  const pick = (o: Opt) => {
    if (o.disabled) return;
    // Move first: the page reads which files to move from the open picker.
    if (o.key !== now()) props.onMove(o.key);
    props.onClose();
  };

  const outside = (e: PointerEvent) => {
    if (!el.contains(e.target as Node)) props.onClose();
  };
  onSettled(() => {
    // Keep the whole popover in the window.
    const r = el.getBoundingClientRect();
    el.style.left = `${Math.max(12, Math.min(props.at.x, innerWidth - r.width - 12))}px`;
    el.style.top = `${Math.max(12, Math.min(props.at.y, innerHeight - r.height - 12))}px`;
    find.focus();
    const timer = setTimeout(() => addEventListener("pointerdown", outside), 0);
    return () => {
      clearTimeout(timer);
      removeEventListener("pointerdown", outside);
    };
  });

  /** Arrow keys move between the options; Escape closes. */
  const keys = (e: KeyboardEvent) => {
    if (e.key === "Escape") {
      e.stopPropagation();
      if (mode() === "pick") props.onClose();
      else setMode("pick");
      return;
    }
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    const opts = [...el.querySelectorAll<HTMLButtonElement>(".pk-opt:not(:disabled)")];
    if (!opts.length) return;
    e.preventDefault();
    const i = opts.indexOf(document.activeElement as HTMLButtonElement);
    if (i < 0) return (e.key === "ArrowDown" ? opts[0] : opts.at(-1))?.focus();
    if (e.key === "ArrowUp" && i === 0) return find.focus();
    opts[Math.min(opts.length - 1, i + (e.key === "ArrowDown" ? 1 : -1))]?.focus();
  };

  const Option = (o: Opt) => (
    <Show when={shown(o)}>
      <button
        type="button"
        class={["pk-opt place", { first: !!q().trim() && first()?.key === o.key }]}
        style={tint(o)}
        aria-current={o.key === now() ? "true" : undefined}
        disabled={!!o.disabled}
        title={o.disabled}
        onClick={() => pick(o)}
      >
        <i />
        <span>{o.name}</span>
        <small>{o.hint}</small>
      </button>
    </Show>
  );

  return (
    <div ref={el} class="picker" role="dialog" aria-label={`Where ${what()} goes`} style={{ left: `${props.at.x}px`, top: `${props.at.y}px` }} onKeyDown={keys}>
      <div class="pk-head">
        Where should <b>{what()}</b> go?
      </div>
      <Show when={mode() === "pick"}>
        <input
          ref={find}
          class="pk-find"
          placeholder={`Find any of your ${plural(props.places.length, "place")}`}
          aria-label="Find a place"
          autocomplete="off"
          spellcheck="false"
          value={q()}
          onInput={(e) => setQ(e.currentTarget.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              const f = first();
              if (f) pick(f);
            }
          }}
        />
        <div class="pk-list">
          <Show when={!q().trim() && recent().length}>
            <div class="pk-sec">Used just now</div>
          </Show>
          <For each={recent()}>{Option}</For>
          <Show when={!q().trim()}>
            <div class="pk-sec">Your places</div>
          </Show>
          <For each={places()}>{Option}</For>
          <Show when={!q().trim()}>
            <div class="pk-sec" />
          </Show>
          <For each={other()}>{Option}</For>
          <Show when={!q().trim()}>
            <button type="button" class="pk-opt plain" onClick={() => setMode("folder")}>
              <span>Another folder…</span>
            </button>
            <Show when={one() && canRename(one() as PlanItem)}>
              <button type="button" class="pk-opt plain" onClick={() => setMode("rename")}>
                <span>Rename…</span>
                <small>{one()?.newName ? "renamed" : ""}</small>
              </button>
            </Show>
          </Show>
        </div>
      </Show>
      <Show when={mode() === "folder"}>
        <FolderForm start={props.files.length === 1 && now()?.startsWith("path:") ? (now() ?? "").slice(5) : ""} onMove={(path) => pick({ key: `path:${path}`, name: path, hint: "", hue: null })} onCancel={() => setMode("pick")} />
      </Show>
      <Show when={mode() === "rename" && one()}>{(f) => <RenameForm item={f()} onRename={props.onRename} onDone={props.onClose} onCancel={() => setMode("pick")} />}</Show>
    </div>
  );
}

function FolderForm(props: { start: string; onMove: (path: string) => void; onCancel: () => void }) {
  const [path, setPath] = createSignal(() => props.start);
  return (
    <form
      class="pk-form"
      onSubmit={(e) => {
        e.preventDefault();
        if (path().trim()) props.onMove(path().trim());
      }}
    >
      <input
        type="text"
        placeholder="~/Documents/…"
        aria-label="Folder"
        value={path()}
        ref={(el) => queueMicrotask(() => el.focus())}
        onInput={(e) => setPath(e.currentTarget.value)}
      />
      <div class="pk-actions">
        <button type="submit" class="primary" disabled={!path().trim()}>
          Move there
        </button>
        <button type="button" class="link" onClick={() => props.onCancel()}>
          Back
        </button>
      </div>
    </form>
  );
}

/** A new name for one file. The extension stays. */
function RenameForm(props: { item: PlanItem; onRename: (name: string | null) => Promise<boolean>; onDone: () => void; onCancel: () => void }) {
  const original = () => basename(props.item.file);
  const [draft, setDraft] = createSignal(() => props.item.newName ?? original());
  const [busy, setBusy] = createSignal(false);
  const save = async (name: string | null) => {
    if (name === (props.item.newName ?? null)) return props.onDone();
    setBusy(true);
    const ok = await props.onRename(name);
    setBusy(false);
    if (ok) props.onDone();
  };
  return (
    <form
      class="pk-form"
      onSubmit={(e) => {
        e.preventDefault();
        const wanted = draft().trim();
        void save(wanted === "" || wanted === original() ? null : wanted);
      }}
    >
      <input
        type="text"
        aria-label={`New name for ${original()}`}
        value={draft()}
        ref={(el) => queueMicrotask(() => el.select())}
        onInput={(e) => setDraft(e.currentTarget.value)}
      />
      <p class="muted small">The extension stays.{props.item.newName ? ` Old name: ${original()}` : ""}</p>
      <div class="pk-actions">
        <button type="submit" class="primary" disabled={busy()}>
          Save
        </button>
        <Show when={props.item.newName}>
          <button type="button" disabled={busy()} onClick={() => void save(null)}>
            Use old name
          </button>
        </Show>
        <button type="button" class="link" onClick={() => props.onCancel()}>
          Back
        </button>
      </div>
    </form>
  );
}
