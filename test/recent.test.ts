import fs from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { applyPlan } from "../src/mover.js";
import { propose, retarget } from "../src/planner.js";
import { setConfigValue } from "../src/store/config.js";
import { addPlace } from "../src/store/places.js";
import { type Plan, loadPlan, savePlan } from "../src/store/plans.js";
import { sandbox, write } from "./helpers.js";

let dl: string;
let docs: string;
beforeEach(() => {
  const root = sandbox();
  dl = path.join(root, "dl");
  docs = path.join(root, "docs");
  addPlace({ name: "Docs", path: docs });
});

const hourAgo = () => new Date(Date.now() - 3600e3).toISOString();

/** A plan that the agent proposed an hour ago, for a file that changed just now. */
async function changedAfterProposal(name = "draft.txt"): Promise<{ plan: Plan; file: string }> {
  const file = write(path.join(dl, name), "still writing");
  // The file is new, so only --any-age lets it into the plan here.
  const plan = await propose([{ file: name, place: "Docs" }], { source: dl, anyAge: true });
  (plan.items[0] as Plan["items"][number]).proposedAt = hourAgo();
  savePlan(plan);
  return { plan: loadPlan(plan.id), file };
}

describe("propose with olderThan", () => {
  it("leaves a file that was added within the period where it is", async () => {
    setConfigValue("olderThan", "1d");
    write(path.join(dl, "fresh.pdf"), "x");
    const plan = await propose([{ file: "fresh.pdf", place: "Docs", reason: "a lease" }], { source: dl });
    const item = plan.items[0];
    expect(item?.status).toBe("skipped");
    expect(item?.place).toBeNull();
    // A new file, such as a download: nobody changed it, so the note says "added".
    expect(item?.note).toBe("recent: added just now (olderThan 1d)");
    expect(item?.proposedAt).toBeUndefined();
    expect(plan.context).toMatchObject({ olderThan: "1d" });
    expect(plan.context?.anyAge).toBeUndefined();
  });

  it("says \"changed\" for an older file that was changed within the period", async () => {
    setConfigValue("olderThan", "1d");
    const file = write(path.join(dl, "notes.txt"), "x");
    const weekAgo = new Date(Date.now() - 7 * 86400e3);
    fs.utimesSync(file, weekAgo, weekAgo);
    // APFS moves the birth time back with the modified time; elsewhere the file stays "added just now".
    if (fs.statSync(file).birthtimeMs > Date.now() - 86400e3) return;
    const now = new Date();
    fs.utimesSync(file, now, now);
    const plan = await propose([{ file: "notes.txt", place: "Docs" }], { source: dl });
    expect(plan.items[0]?.note).toBe("recent: changed just now (olderThan 1d)");
  });

  it("proposes it with anyAge, or when olderThan is off", async () => {
    write(path.join(dl, "fresh.pdf"), "x");
    expect((await propose([{ file: "fresh.pdf", place: "Docs" }], { source: dl })).items[0]?.status).toBe("pending");
    setConfigValue("olderThan", "1d");
    const plan = await propose([{ file: "fresh.pdf", place: "Docs" }], { source: dl, anyAge: true });
    expect(plan.items[0]?.status).toBe("pending");
    expect(plan.items[0]?.proposedAt).toBe(plan.createdAt);
    expect(plan.context).toMatchObject({ olderThan: "1d", anyAge: true });
  });
});

describe("apply with olderThan", () => {
  it("leaves alone a file that changed after it was proposed", async () => {
    setConfigValue("olderThan", "1d");
    const { plan, file } = await changedAfterProposal();
    const preview = await applyPlan(plan, { dryRun: true });
    expect(preview.wouldMove).toEqual([]);
    expect(preview.wouldLeave?.map((l) => l.file)).toEqual([file]);

    const result = await applyPlan(plan);
    expect(result.moved).toEqual([]);
    expect(result.leftAlone).toEqual([{ file, note: "in use: changed just now, after the plan was made" }]);
    expect(fs.existsSync(file)).toBe(true);
    expect(loadPlan(plan.id).items[0]).toMatchObject({ status: "skipped", note: result.leftAlone[0]?.note });
  });

  it("moves it when olderThan is off, with anyAge, or when the user chose it", async () => {
    const off = await changedAfterProposal("a.txt");
    expect((await applyPlan(off.plan)).moved).toHaveLength(1);

    setConfigValue("olderThan", "1d");
    const anyAge = await changedAfterProposal("b.txt");
    expect((await applyPlan(anyAge.plan, { anyAge: true })).moved).toHaveLength(1);

    const chosen = await changedAfterProposal("c.txt");
    retarget(chosen.plan, chosen.file, { place: "Docs" });
    expect((await applyPlan(chosen.plan)).moved).toHaveLength(1);
  });

  it("moves a recent file that the agent proposed with anyAge and that didn't change since", async () => {
    setConfigValue("olderThan", "1d");
    const file = write(path.join(dl, "new.txt"), "x");
    const plan = await propose([{ file: "new.txt", place: "Docs" }], { source: dl, anyAge: true });
    const result = await applyPlan(plan);
    expect(result.leftAlone).toEqual([]);
    expect(result.moved.map((m) => m.file)).toEqual([file]);
  });

  it("uses the plan's time for items of older plans", async () => {
    setConfigValue("olderThan", "1d");
    const { plan, file } = await changedAfterProposal();
    delete plan.items[0]?.proposedAt;
    plan.createdAt = hourAgo();
    const result = await applyPlan(plan);
    expect(result.leftAlone.map((l) => l.file)).toEqual([file]);
  });
});
