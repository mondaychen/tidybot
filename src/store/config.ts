import path from "node:path";
import { z } from "zod";
import { TidyError } from "../errors.js";
import { pinPath, projectDir, tidybotHome } from "../paths.js";
import { PERSONAL_KINDS, parsePersonalKinds } from "../personal.js";
import { type CustomRule, MAX_CUSTOM_RULES, RULE_IDS, checkCustomRule } from "../sensitive.js";
import { readYaml, writeYaml } from "./io.js";

const CustomRuleSchema = z
  .object({ name: z.string(), prefix: z.string().optional(), regex: z.string().optional(), reason: z.string().optional() })
  .superRefine((r, ctx) => {
    const problem = checkCustomRule(r);
    if (problem) ctx.addIssue({ code: "custom", message: problem });
  });

export const RENAME_MODES = ["auto", "always", "off"] as const;
export const EXTENSION_CASES = ["keep", "lower"] as const;

const fields = {
  /** Directory to organize when none is given on the command line. */
  source: z.string(),
  /** Max characters of extracted content per file handed to the agent. */
  excerptChars: z.number().int().min(0),
  /** Files per scan page (use --offset for the next page). */
  maxFiles: z.number().int().min(1),
  /** Characters of content shown per file in the compact scan. */
  previewChars: z.number().int().min(0),
  /** Default age filter for scans, e.g. "14d" ("" = off). Recent files are left alone. */
  olderThan: z.string().regex(/^$|^\d+(\.\d+)?\s*[hdwmy]$/i, "use e.g. 12h, 14d, 2w, 3m, 1y"),
  /** Skip files already inside a place when scanning. */
  skipOrganized: z.boolean(),
  /** auto: agent renames unhelpful names and conflicts; always: every file; off: never. */
  rename: z.enum(RENAME_MODES),
  /** Naming style guidance for renames, in the user's words. */
  naming: z.string(),
  /** keep: a renamed file keeps its extension as it is (".HEIC"); lower: it gets ".heic". */
  extensionCase: z.enum(EXTENSION_CASES),
  /** Moves kept in history.jsonl (0 = unlimited). Older moves can no longer be undone. */
  historyMaxMoves: z.number().int().min(0),
  /** Summaries kept in summaries.jsonl, most recently written first (0 = unlimited). */
  summariesMax: z.number().int().min(0),
  /** Extra instructions that don't belong to a single place. */
  rules: z.array(z.string()),
  /** Sensitive-detection rule ids turned off (see `tidybot sensitive rules`). */
  allowRules: z.array(z.string()),
  /** The user's own rules for secret values (`tidybot sensitive add-rule`). */
  secretRules: z.array(CustomRuleSchema).max(MAX_CUSTOM_RULES),
  /** Let the agent propose files to delete. Deleted files go to the trash, never straight away. */
  allowDelete: z.boolean(),
  /** Folder deleted files are moved to, instead of the system Trash / Recycle Bin ("" = system).
   * Required on Linux. Files moved here can be undone like any move. */
  trashDir: z.string(),
  /** In the web UI, show what moves and what is deleted, and ask, before "Tidy up" applies a plan. */
  confirmApply: z.boolean(),
  /** Kinds of personal data replaced with a label in excerpts and summaries (see src/personal.ts). */
  maskPersonal: z.array(z.enum(PERSONAL_KINDS)),
};

/** What a config file may contain (no defaults, so a project file only overrides what it sets). */
const RawConfigSchema = z.object(fields).partial();
type RawConfig = z.infer<typeof RawConfigSchema>;

export const ConfigSchema = z.object({
  source: fields.source.default("~/Downloads"),
  excerptChars: fields.excerptChars.default(1000),
  maxFiles: fields.maxFiles.default(500),
  previewChars: fields.previewChars.default(160),
  olderThan: fields.olderThan.default(""),
  skipOrganized: fields.skipOrganized.default(true),
  rename: fields.rename.default("auto"),
  naming: fields.naming.default(""),
  extensionCase: fields.extensionCase.default("keep"),
  historyMaxMoves: fields.historyMaxMoves.default(0),
  summariesMax: fields.summariesMax.default(0),
  rules: fields.rules.default([]),
  allowRules: fields.allowRules.default([]),
  secretRules: fields.secretRules.default([]),
  allowDelete: fields.allowDelete.default(true),
  trashDir: fields.trashDir.default(""),
  confirmApply: fields.confirmApply.default(false),
  maskPersonal: fields.maskPersonal.default([]),
});
export type Config = z.infer<typeof ConfigSchema>;

/** Keys settable with `config set`; list-valued `rules` has its own command. `maskPersonal` takes a list
 * in one value: "ssn,card", "all" or "none". */
export const SCALAR_KEYS = [
  "source",
  "excerptChars",
  "maxFiles",
  "previewChars",
  "olderThan",
  "skipOrganized",
  "rename",
  "naming",
  "extensionCase",
  "historyMaxMoves",
  "summariesMax",
  "allowDelete",
  "trashDir",
  "confirmApply",
  "maskPersonal",
] as const;
export type ScalarKey = (typeof SCALAR_KEYS)[number];

/** Directories: a relative value is pinned to where it was typed, so it doesn't change with the cwd. */
const PATH_KEYS = new Set<string>(["source", "trashDir"]);

export type Scope = "global" | "project";

function configFile(scope: Scope): string {
  if (scope === "global") return path.join(tidybotHome(), "config.yaml");
  const dir = projectDir();
  if (!dir) throw new TidyError("No project here. Create one with `tidybot init`.", "no_project");
  return path.join(dir, "config.yaml");
}

/** Where writes go by default: the project if one is active, else global. */
export const activeScope = (): Scope => (projectDir() ? "project" : "global");

function readRaw(scope: Scope): RawConfig {
  const file = configFile(scope);
  const raw = readYaml<RawConfig>(file) ?? {};
  const parsed = RawConfigSchema.safeParse(raw);
  if (!parsed.success) throw new TidyError(`Invalid ${file}: ${z.prettifyError(parsed.error)}`);
  return parsed.data;
}

/**
 * Global settings with project overrides on top. `rules`, `allowRules` and `secretRules` from both
 * scopes are combined; a project's secret rule replaces a global one of the same name.
 * Inside a project, `source` defaults to the project root.
 */
export function loadConfig(): Config {
  const global = readRaw("global");
  const dir = projectDir();
  const project: RawConfig = dir ? { source: path.dirname(dir), ...readRaw("project") } : {};
  return ConfigSchema.parse({
    ...global,
    ...project,
    rules: [...(global.rules ?? []), ...(project.rules ?? [])],
    allowRules: [...new Set([...(global.allowRules ?? []), ...(project.allowRules ?? [])])],
    secretRules: [...new Map([...(global.secretRules ?? []), ...(project.secretRules ?? [])].map((r) => [r.name, r])).values()],
  });
}

/** The global settings alone: what applies outside a project, and what a global change starts from. */
export function loadGlobalConfig(): Config {
  return ConfigSchema.parse(readRaw("global"));
}

/** Which scopes turn each sensitive rule off, and which scope each secret rule in use comes from. */
export function sensitiveScopes(): { allowedIn: Map<string, Scope[]>; secretRuleScope: Map<string, Scope> } {
  const allowedIn = new Map<string, Scope[]>();
  const secretRuleScope = new Map<string, Scope>();
  for (const scope of projectDir() ? (["global", "project"] as const) : (["global"] as const)) {
    const raw = readRaw(scope);
    for (const id of raw.allowRules ?? []) allowedIn.set(id, [...(allowedIn.get(id) ?? []), scope]);
    // A project's rule replaces a global one of the same name.
    for (const r of raw.secretRules ?? []) secretRuleScope.set(r.name, scope);
  }
  return { allowedIn, secretRuleScope };
}

export function loadRules(): { scope: Scope; rules: string[] }[] {
  const out: { scope: Scope; rules: string[] }[] = [{ scope: "global", rules: readRaw("global").rules ?? [] }];
  if (projectDir()) out.push({ scope: "project", rules: readRaw("project").rules ?? [] });
  return out;
}

function update(scope: Scope, fn: (raw: RawConfig) => RawConfig): RawConfig {
  const next = fn(readRaw(scope));
  const parsed = RawConfigSchema.safeParse(next);
  if (!parsed.success) throw new TidyError(z.prettifyError(parsed.error), "invalid_input");
  writeYaml(configFile(scope), parsed.data);
  return parsed.data;
}

export function setConfigValue(key: string, raw: string, scope = activeScope()): Config {
  if (!SCALAR_KEYS.includes(key as ScalarKey)) {
    throw new TidyError(`Unknown config key "${key}". Known keys: ${SCALAR_KEYS.join(", ")} (use \`tidybot rules\` for rules)`);
  }
  const def = ConfigSchema.parse({})[key as ScalarKey];
  // Number("") is 0, which is a valid value for some keys.
  if (typeof def === "number" && raw.trim() === "") throw new TidyError(`${key} needs a number`, "invalid_input");
  const value = Array.isArray(def)
    ? parsePersonalKinds(raw)
    : typeof def === "number"
      ? Number(raw)
      : typeof def === "boolean"
        ? parseBool(raw)
        : PATH_KEYS.has(key) && raw
          ? pinPath(raw)
          : raw;
  update(scope, (c) => ({ ...c, [key]: value }));
  return loadConfig();
}

export function unsetConfigValue(key: string, scope = activeScope()): Config {
  update(scope, (c) => {
    const { [key as ScalarKey]: _, ...rest } = c;
    return rest;
  });
  return loadConfig();
}

function parseBool(raw: string): boolean | string {
  if (/^(true|yes|on|1)$/i.test(raw)) return true;
  if (/^(false|no|off|0)$/i.test(raw)) return false;
  return raw; // let zod report it
}

export function addRule(text: string, scope = activeScope()): string[] {
  const rule = text.trim();
  if (!rule) throw new TidyError("Rule text is empty.", "invalid_input");
  return update(scope, (c) => ({ ...c, rules: [...(c.rules ?? []), rule] })).rules ?? [];
}

/** Remove by 1-based position within the scope's list. */
export function removeRule(position: number, scope = activeScope()): string {
  const rules = readRaw(scope).rules ?? [];
  const removed = rules[position - 1];
  if (removed === undefined) throw new TidyError(`No rule #${position} in ${scope} rules.`, "not_found");
  update(scope, (c) => ({ ...c, rules: rules.filter((_, i) => i !== position - 1) }));
  return removed;
}

/** Turn a sensitive-detection rule off (or back on) in the given scope. */
export function setRuleAllowed(id: string, allowed: boolean, scope = activeScope()): string[] {
  if (!RULE_IDS.has(id)) throw new TidyError(`Unknown rule "${id}". See \`tidybot sensitive rules\`.`, "not_found");
  const current = readRaw(scope).allowRules ?? [];
  if (!allowed && !current.includes(id)) throw new TidyError(`Rule ${id} isn't allowed in ${scope} config.`, "not_found");
  const next = allowed ? [...new Set([...current, id])] : current.filter((r) => r !== id);
  return update(scope, (c) => ({ ...c, allowRules: next })).allowRules ?? [];
}

/** Add one of the user's own secret rules, or replace the one with its name, in the given scope. */
export function addSecretRule(rule: CustomRule, scope = activeScope()): CustomRule[] {
  const problem = checkCustomRule(rule);
  if (problem) throw new TidyError(problem, "invalid_input");
  const current = readRaw(scope).secretRules ?? [];
  // Only the fields given, so config.yaml has no empty keys.
  const clean = Object.fromEntries(Object.entries(rule).filter(([, v]) => v !== undefined && v !== "")) as CustomRule;
  const next = [...current.filter((r) => r.name !== rule.name), clean];
  if (next.length > MAX_CUSTOM_RULES) throw new TidyError(`At most ${MAX_CUSTOM_RULES} secret rules in ${scope} config.`, "invalid_input");
  return update(scope, (c) => ({ ...c, secretRules: next })).secretRules ?? [];
}

export function removeSecretRule(name: string, scope = activeScope()): CustomRule {
  const current = readRaw(scope).secretRules ?? [];
  const removed = current.find((r) => r.name === name);
  if (!removed) throw new TidyError(`No secret rule "${name}" in ${scope} config. See \`tidybot sensitive rules\`.`, "not_found");
  update(scope, (c) => ({ ...c, secretRules: current.filter((r) => r.name !== name) }));
  return removed;
}
