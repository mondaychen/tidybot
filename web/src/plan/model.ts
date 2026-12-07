import type { PlaceInfo, Plan, PlanItem, PlanTarget } from "@contract";
import { fileKind, type Kind } from "../components/file-icon";
import { basename, dirname, isUnsure } from "../format";

/**
 * The plan's page as a sorting desk: files on the left, one drawer for each place on the right.
 * This file has no UI: which drawer a file goes to, which files need the user's call, and the
 * order and grouping of the list. It uses only what a plan item has: name, new name, place,
 * destination, delete, status, note, confidence and warnings.
 */

/** How the list groups the files. */
export type View = "place" | "type" | "none";
/** "look": files worth a look first (changed by you, renamed, less sure). */
export type Sort = "look" | "name" | "type";

// ---------------------------------------------------------------- drawers

/** A drawer key: `place:<name>`, `path:<folder>`, or one of these two. */
export const KEEP = "keep";
export const TRASH = "trash";

export interface Drawer {
  key: string;
  name: string;
  /** The folder, as the page shows it. */
  path: string;
  /** A place's color. Null: no color (files that stay, folders that aren't places). */
  hue: number | null;
  count: number;
  /** The keep drawer of an open plan: files there that nobody decided about (no place, or can't move). */
  undecided?: number;
}

const placeKey = (name: string) => `place:${name}`;
const pathKey = (folder: string) => `path:${folder}`;

/** Where the plan sends a file, whatever its status. */
export function targetOf(item: PlanItem): string {
  if (item.delete) return TRASH;
  if (item.place) return placeKey(item.place);
  if (!item.destination || item.destination === dirname(item.file)) return KEEP;
  return pathKey(item.destination);
}

/** Where a file goes (open plan) or went (applied plan). Files that don't move stay in the source folder. */
export function drawerOf(item: PlanItem): string {
  if (item.undo === "putBack") return KEEP;
  if (item.status === "trashed") return TRASH;
  return item.status === "pending" || item.status === "moved" ? targetOf(item) : KEEP;
}

/** The change that sends files to a drawer. `skip` leaves them where they are. */
export type Move = { target: PlanTarget } | { skip: true };

export function moveTo(key: string): Move {
  if (key === KEEP) return { skip: true };
  if (key === TRASH) return { target: { delete: true } };
  if (key.startsWith("place:")) return { target: { place: key.slice("place:".length) } };
  return { target: { path: key.slice("path:".length) } };
}

/**
 * A hue for each place, from its position in the user's list of places. The golden angle keeps
 * places next to each other far apart in color. The same places get the same colors in every plan.
 */
export function hueOf(name: string, places: PlaceInfo[]): number {
  const i = places.findIndex((p) => p.name === name);
  const n = i < 0 ? places.length + [...name].reduce((s, c) => s + c.charCodeAt(0), 0) : i;
  return Math.round((215 + n * 137.508) % 360);
}
export const TRASH_HUE = 25;

/** The color of a drawer key, also for a place that this plan doesn't use yet. */
export function hueOfKey(key: string, places: PlaceInfo[]): number | null {
  if (key === TRASH) return TRASH_HUE;
  return key.startsWith("place:") ? hueOf(key.slice("place:".length), places) : null;
}

/**
 * One drawer for each place that files go to, in the order of the user's places, then other folders,
 * the trash, and the source folder last. `source` names the last drawer ("Stays in Downloads").
 */
export function drawers(plan: Plan, places: PlaceInfo[], o: { tildify: (p: string) => string; trashTarget: string; open: boolean }): Drawer[] {
  const counts = new Map<string, number>();
  for (const i of plan.items) counts.set(drawerOf(i), (counts.get(drawerOf(i)) ?? 0) + 1);
  const src = basename(plan.source);
  const out: Drawer[] = [];
  const rank = (key: string) => {
    if (key === KEEP) return 1e6 + 1;
    if (key === TRASH) return 1e6;
    if (key.startsWith("path:")) return 5e5;
    const i = places.findIndex((p) => placeKey(p.name) === key);
    return i < 0 ? 4e5 : i;
  };
  for (const [key, count] of [...counts].sort((a, b) => rank(a[0]) - rank(b[0]) || a[0].localeCompare(b[0]))) {
    if (key === KEEP) {
      const undecided = o.open ? plan.items.filter((i) => drawerOf(i) === KEEP && isUndecided(askOf(i))).length : 0;
      out.push({ key, name: o.open ? `Stays in ${src}` : `In ${src}`, path: o.tildify(plan.source), hue: null, count, undecided });
    }
    else if (key === TRASH) out.push({ key, name: "Trash", path: o.trashTarget, hue: TRASH_HUE, count });
    else if (key.startsWith("place:")) {
      const name = key.slice("place:".length);
      const place = places.find((p) => p.name === name);
      out.push({ key, name, path: place ? o.tildify(place.path) : "", hue: hueOf(name, places), count });
    } else {
      const folder = key.slice("path:".length);
      out.push({ key, name: basename(o.tildify(folder)), path: o.tildify(folder), hue: null, count });
    }
  }
  return out;
}

/** The CSS variables that give an element its drawer's color. */
export const tint = (d: { hue: number | null } | undefined): Record<string, string> => (d?.hue == null ? { "--pc": "var(--faint)" } : { "--hue": String(d.hue) });

/** `tint` for an element made outside JSX. */
export function paint(el: HTMLElement, d: { hue: number | null } | undefined): void {
  for (const [k, v] of Object.entries(tint(d))) el.style.setProperty(k, v);
}

// ---------------------------------------------------------------- your call

/**
 * Files that need the user's call, and what tidybot does if the user doesn't answer:
 * - `guess`: the agent wasn't sure. The guess is used.
 * - `clash`: a file with the same name is already there. Both are kept: this one gets a number.
 * - `none`: the agent looked and found no place, so it gives the file to the user. Nobody decided
 *   anything: the file stays only because nothing happens to it. This is not a skip, which is a
 *   decision to keep the file there ("left in place by agent", or "Leave it": "skipped by user").
 * - `problem`: the file can't move as it is (invalid, or failed before). It stays, also not decided.
 */
export type Ask = "guess" | "none" | "clash" | "problem";

export const NO_PLACE_NOTE = "agent found no matching place";
const conflict = (w: string) => w.startsWith("conflict:");

export function askOf(item: PlanItem): Ask | null {
  if (item.status === "invalid" || item.status === "failed") return "problem";
  if (item.status === "pending" && (item.warnings ?? []).some(conflict)) return "clash";
  if (isUnsure(item)) return "guess";
  if (item.status === "skipped" && item.note === NO_PLACE_NOTE) return "none";
  return null;
}

/** An ask with no default answer: if the user doesn't answer, the file stays, and stays undecided. */
export const isUndecided = (a: Ask | null) => a === "none" || a === "problem";

/** The conflict in words, without the "conflict:" prefix. */
export const clashText = (item: PlanItem) => (item.warnings ?? []).find(conflict)?.replace(/^conflict:\s*/, "") ?? "";
/** The two files are the same, so deleting this one is a good answer. */
export const sameContent = (item: PlanItem) => clashText(item).includes("identical files");

/** "photo.jpg" → "photo (1).jpg": the name that "Keep both" gives, as apply does with a free name. */
export function numbered(name: string): string {
  const m = /^(.*?)(\.[^.]*)?$/.exec(name);
  return `${m?.[1] ?? name} (1)${m?.[2] ?? ""}`;
}

/**
 * A file left where it is because it is new or changed recently, in plain words. `propose` notes "recent: added
 * 3 hours ago (olderThan 1d)" and `apply` notes "in use: changed 2 hours ago, after the plan was made"
 * (src/planner.ts, src/mover.ts). Undefined for any other file.
 */
export function recentText(item: PlanItem): string | undefined {
  if (item.status !== "skipped") return undefined;
  const recent = /^recent: (added|changed) (.+?) \(/.exec(item.note ?? "");
  if (recent) return `${recent[1] === "added" ? "Added" : "Changed"} ${recent[2]}. Recent files stay where they are.`;
  const inUse = /^in use: changed (.+?), after/.exec(item.note ?? "");
  if (inUse) return `Changed ${inUse[1]}, after the plan. It may be in use.`;
  return undefined;
}

/** Changed by the user: a place picked, a guess confirmed, or left on purpose. */
export const isMine = (item: PlanItem) => item.note === "edited by user" || item.note === "skipped by user";

// ---------------------------------------------------------------- the list

export const nameOf = (item: PlanItem) => item.newName ?? basename(item.file);
/** A file can get a new name when the plan moves it (or leaves it where it is with that name). Not a file to delete. */
export const canRename = (item: PlanItem) => item.status === "pending" && !item.delete;
export const extOf = (name: string) => (/\.([^.]+)$/.exec(name)?.[1] ?? "").toLowerCase();

const byName = (a: PlanItem, b: PlanItem) => nameOf(a).localeCompare(nameOf(b), undefined, { numeric: true, sensitivity: "base" });
/** Lower first: changed by you, then renamed, then the others; less sure first in each. */
const look = (i: PlanItem) => (isMine(i) ? 0 : i.newName ? 1 : 2) + (1 - (i.confidence ?? 1));

export const SORTS: Record<Sort, (a: PlanItem, b: PlanItem) => number> = {
  look: (a, b) => look(a) - look(b) || byName(a, b),
  name: byName,
  type: (a, b) => extOf(nameOf(a)).localeCompare(extOf(nameOf(b))) || byName(a, b),
};

export const KIND_NAMES: Record<Kind, string> = {
  image: "Images",
  video: "Videos",
  audio: "Audio",
  pdf: "PDFs",
  doc: "Documents",
  sheet: "Spreadsheets",
  archive: "Archives",
  code: "Code",
  other: "Other files",
};

export { fileKind };

/** Find looks at the name, the new name and the agent's reason. `q` is in lowercase. */
export const matches = (item: PlanItem, q: string) =>
  !q || [basename(item.file), item.newName, item.reason].some((s) => s?.toLowerCase().includes(q));

/** Rows shown at first in a long group, and how many more each click shows. */
export const PEEK = { first: 4, step: 40, none: 50, noneStep: 100, find: 60 } as const;

/** Where a group starts: all of it when it is short, else its first rows. */
export function firstRows(total: number, opts: { find: boolean; first?: number }): number {
  const first = opts.first ?? PEEK.first;
  if (opts.find) return Math.min(total, PEEK.find);
  return total > first + 2 ? first : total;
}

// ---------------------------------------------------------------- saved choices

const VIEW_KEY = "tidybot.plan.view";

/** The user's last view and sort, from this browser. Storage can be off (private windows), so it can fail. */
export function loadView(): { view: View; sort: Sort } {
  try {
    const v = JSON.parse(localStorage.getItem(VIEW_KEY) ?? "{}") as { view?: string; sort?: string };
    return {
      view: v.view === "type" || v.view === "none" ? v.view : "place",
      sort: v.sort === "name" || v.sort === "type" ? v.sort : "look",
    };
  } catch {
    return { view: "place", sort: "look" };
  }
}

export function saveView(v: { view: View; sort: Sort }): void {
  try {
    localStorage.setItem(VIEW_KEY, JSON.stringify(v));
  } catch {
    // Not saved: the page still works, and starts with the default next time.
  }
}
