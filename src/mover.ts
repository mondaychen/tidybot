import fs from "node:fs";
import path from "node:path";
import { TidyError } from "./errors.js";
import { onDiskPath } from "./file-move.js";
import { availableName, sameFile } from "./names.js";
import { loadConfig } from "./store/config.js";
import { type MoveEntry, loadMoves, newId, record, trimHistory } from "./store/history.js";
import { relativeTime } from "./output.js";
import { recency, recentCutoff } from "./scan.js";
import { type Plan, type PlanItem, targetPath } from "./store/plans.js";
import { MoveBatch, recordedMove, recordedTrash, recoverPendingMoves, withMoveLock } from "./store/operations.js";
import { isWithin } from "./paths.js";
import { moveToSystemTrash, type TrashTarget, trashTarget } from "./trash.js";
export { moveFile } from "./file-move.js";

export type ConflictPolicy = "fail" | "rename";

export interface ApplyResult {
  moved: { file: string; to: string; operationId: string }[];
  /** Deleted files. `to` is where they are in the trash folder, or null for the system Trash. */
  trashed: { file: string; to: string | null; operationId: string }[];
  failed: { file: string; error: string }[];
  /** Files that changed after they were proposed, within the `olderThan` period. They stay where they
   * are (status "skipped"), because someone may still use them. */
  leftAlone: { file: string; note: string }[];
  wouldMove?: { file: string; to: string }[];
  wouldTrash?: string[];
  wouldLeave?: { file: string; note: string }[];
}

export interface ApplyOptions {
  dryRun?: boolean;
  onConflict?: ConflictPolicy;
  /** Move files that changed recently too (ignore `olderThan`). */
  anyAge?: boolean;
}

const pendingItems = (plan: Plan) => plan.items.filter((i) => i.status === "pending" && (i.destination || i.delete));

/**
 * Why a pending file stays: it changed within the `olderThan` period and after the agent proposed it,
 * so someone may still use it. Undefined: it can move. A file the user chose in the plan always can.
 */
export function inUseNote(item: PlanItem, plan: Plan, cutoff: number | undefined): string | undefined {
  if (cutoff === undefined || item.note === "edited by user") return undefined;
  const st = fs.statSync(item.file, { throwIfNoEntry: false });
  if (!st) return undefined;
  const changed = recency(st);
  if (changed <= cutoff || changed <= Date.parse(item.proposedAt ?? plan.createdAt) + CLOCK_SLACK_MS) return undefined;
  return `in use: changed ${relativeTime(new Date(changed).toISOString())}, after the plan was made`;
}

/** FAT and exFAT keep times in 2-second steps, so a file can look a little newer than it is. */
const CLOCK_SLACK_MS = 2000;

const cutoffFor = (opts: ApplyOptions) => (opts.anyAge ? undefined : recentCutoff(loadConfig().olderThan));

export async function applyPlan(plan: Plan, opts: ApplyOptions = {}): Promise<ApplyResult> {
  if (plan.discarded) throw new TidyError(`Plan ${plan.id} was discarded.`, "discarded");
  if (opts.dryRun) {
    // A preview moves nothing, so it needn't wait for (or be blocked by) a running move.
    const cutoff = cutoffFor(opts);
    const wouldLeave: { file: string; note: string }[] = [];
    const pending = pendingItems(plan).filter((i) => {
      const note = inUseNote(i, plan, cutoff);
      if (note) wouldLeave.push({ file: i.file, note });
      return !note;
    });
    return {
      moved: [],
      trashed: [],
      failed: [],
      leftAlone: [],
      wouldMove: pending.filter((i) => !i.delete).map((i) => ({ file: i.file, to: targetPath(i) as string })),
      wouldTrash: pending.filter((i) => i.delete).map((i) => i.file),
      wouldLeave,
    };
  }
  return withMoveLock(async () => {
    recoverPendingMoves();
    // Recovery may have completed a move whose plan update was interrupted.
    for (const move of loadMoves().filter((m) => m.planId === plan.id)) {
      const item = plan.items.find((i) => i.file === move.from);
      if (item) {
        item.status = move.trash ? "trashed" : "moved";
        item.operationId = move.id;
        item.note = undefined;
      }
    }
    return applyPending(plan, opts.onConflict, cutoffFor(opts));
  });
}

async function applyPending(plan: Plan, onConflict: ConflictPolicy | undefined, cutoff: number | undefined): Promise<ApplyResult> {
  const result: ApplyResult = { moved: [], trashed: [], failed: [], leftAlone: [] };
  const batch = new MoveBatch(plan);
  const config = loadConfig();
  try {
    for (const item of pendingItems(plan)) {
      try {
        if (!fs.existsSync(item.file)) throw new TidyError("file no longer exists");
        const inUse = inUseNote(item, plan, cutoff);
        if (inUse) {
          item.status = "skipped";
          item.note = inUse;
          result.leftAlone.push({ file: item.file, note: inUse });
          continue;
        }
        // Plans from older versions may spell the name differently from the disk.
        item.file = onDiskPath(item.file);
        if (item.delete) {
          const trashed = await trashItem(item.file, plan.id, trashTarget(config), batch);
          item.status = "trashed";
          item.operationId = trashed.operationId;
          item.note = undefined;
          result.trashed.push(trashed);
          continue;
        }
        let to = targetPath(item) as string;
        if (path.resolve(item.file) === path.resolve(to)) throw new TidyError("file is already in its destination");
        if (fs.existsSync(to) && !sameFile(item.file, to) && onConflict === "rename") to = availableName(to);
        const operationId = newId("m");
        recordedMove(item.file, to, { kind: "move", id: operationId, at: new Date().toISOString(), planId: plan.id, from: item.file, to }, batch);
        item.status = "moved";
        item.operationId = operationId;
        item.note = undefined;
        result.moved.push({ file: item.file, to, operationId });
      } catch (err) {
        item.status = "failed";
        item.note = err instanceof Error ? err.message : String(err);
        if (err instanceof TidyError && err.code === "recovery_required") throw err; // Resolve this operation before starting another move.
        result.failed.push({ file: item.file, error: item.note });
      }
    }
  } finally {
    batch.save(); // Saves the plan too. The journals cover anything before this.
  }
  if (result.moved.length || result.trashed.length) trimHistory(config.historyMaxMoves);
  return result;
}

/** Delete one file: a journaled move into the trash folder (undoable), or the system Trash. */
async function trashItem(file: string, planId: string, target: TrashTarget, batch: MoveBatch): Promise<ApplyResult["trashed"][number]> {
  const operationId = newId("m");
  const at = new Date().toISOString();
  if (target.kind === "system") {
    await recordedTrash(file, { kind: "trash", id: operationId, at, planId, from: file }, batch, moveToSystemTrash);
    return { file, to: null, operationId };
  }
  if (isWithin(file, target.dir)) throw new TidyError("file is already in the trash folder");
  // The trash folder is tidybot's, so a name clash there never fails a deletion.
  const wanted = path.join(target.dir, path.basename(file));
  const to = fs.existsSync(wanted) ? availableName(wanted) : wanted;
  recordedMove(file, to, { kind: "move", id: operationId, at, planId, from: file, to, trash: true }, batch);
  return { file, to, operationId };
}

export interface UndoResult {
  undone: { id: string; from: string; to: string }[];
  failed: { id: string; error: string }[];
}

/** Resolve undo targets: explicit ids, all moves of a plan, or the most recent batch. */
export function selectMoves(sel: { ids?: string[]; planId?: string; last?: boolean }): MoveEntry[] {
  const active = loadMoves().filter((m) => m.state === "active");
  if (sel.ids?.length) {
    const all = loadMoves();
    return sel.ids.map((id) => {
      const m = all.find((x) => x.id === id);
      if (!m) throw new TidyError(`No history entry "${id}"`, "not_found");
      if (m.state !== "active") throw new TidyError(`History entry ${id} is already ${m.state}`);
      return m;
    });
  }
  if (sel.planId) return active.filter((m) => m.planId === sel.planId);
  if (sel.last) {
    const latest = active.at(-1);
    if (!latest) return [];
    return latest.planId ? active.filter((m) => m.planId === latest.planId) : [latest];
  }
  throw new TidyError("Specify history ids, --plan <id>, or --last.");
}

export function undoMoves(moves: MoveEntry[]): UndoResult {
  return withMoveLock(() => {
    recoverPendingMoves();
    return undoSelected(moves);
  });
}

function undoSelected(moves: MoveEntry[]): UndoResult {
  const result: UndoResult = { undone: [], failed: [] };
  const batch = new MoveBatch();
  try {
    // Reverse order so chained moves unwind correctly.
    for (const m of [...moves].reverse()) {
      try {
        if (m.to === null) {
          throw new TidyError(`${path.basename(m.from)} was moved to the system Trash: restore it from there (Finder: Put Back; Recycle Bin: Restore)`);
        }
        if (!fs.existsSync(m.to)) throw new TidyError(`file is no longer at ${m.to}`);
        recordedMove(m.to, m.from, { kind: "undo", id: newId("u"), at: new Date().toISOString(), target: m.id }, batch);
        result.undone.push({ id: m.id, from: m.to, to: m.from });
      } catch (err) {
        if (err instanceof TidyError && err.code === "recovery_required") throw err;
        result.failed.push({ id: m.id, error: err instanceof Error ? err.message : String(err) });
      }
    }
  } finally {
    batch.save();
  }
  if (result.undone.length) trimHistory(loadConfig().historyMaxMoves);
  return result;
}

/** Drop a history entry that can't be undone (e.g. the file was deleted), so it stops showing as active. */
export function forgetMove(id: string): MoveEntry {
  // History is rewritten below; a concurrent move's append must not be lost.
  return withMoveLock(() => {
    const m = loadMoves().find((x) => x.id === id);
    if (!m) throw new TidyError(`No history entry "${id}"`, "not_found");
    if (m.state !== "active") throw new TidyError(`History entry ${id} is already ${m.state}`);
    record({ kind: "forget", id: newId("f"), at: new Date().toISOString(), target: id });
    trimHistory(loadConfig().historyMaxMoves);
    return { ...m, state: "forgotten" };
  });
}

/** Apply `historyMaxMoves` now. Rewrites history, so it waits for no move to be running. */
export function compactHistory(max: number): number {
  return withMoveLock(() => trimHistory(max));
}
