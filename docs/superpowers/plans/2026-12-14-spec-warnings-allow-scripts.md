# Spec Warnings and allow_scripts Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Warn on every checkable Agent Skills spec rule, surface optional frontmatter fields, and block skills with scripts unless `allow_scripts` allows them.

**Architecture:** Spec rules are new `quality/*` findings in `src/scan/quality.ts` (already shown by scan, validate, show, get_skill, doctor). Optional fields are read once in discovery and stored on the skill record. The scanner reports which files it treated as scripts; `evaluate` turns "has scripts and not allowed" into a `blocked` verdict with `blockedBy.kind = 'scripts'`, resolved from the local config at catalog load.

**Tech Stack:** TypeScript, Node, zod, vitest, pnpm.

**Spec:** `docs/superpowers/specs/2026-12-14-spec-warnings-allow-scripts-design.md`

## Global Constraints

- Spec rules are warnings only (`severity: 'warning'`, rule ids `quality/...`); they never change a security verdict or fail `validate`.
- `allow_scripts`: `boolean | string[]`, default `false`; honoured only in the local config (top level, or on `github`/`http` entries); in an included file it is ignored with warning `config/untrusted-allow-scripts`.
- Repo matching: `github` by owner/repo case-insensitive, any ref; `http` by `url`.
- Verdict precedence: block entry → critical scan findings (unless allowed) → scripts → allowed/warned/clean.
- Script = a file the scanner treats as a script (SCRIPT_EXT, SCRIPT_NAME, `#!` first line, interpreter-invoked).

## Review Focus

1. A skill lifted by an `allow` entry that also has scripts: still blocked for scripts unless allow_scripts allows it. Test in Task 6.
2. allow_scripts changed in the local config: takes effect on the next catalog load, no update needed. Test in Task 6.
3. An installed copy whose registry is no longer configured: uses the top-level value. Test in Task 6.
4. Old manifests without stored fields and old scan cache entries: load without error (fields absent; rescan under new RULES_VERSION). Test in Tasks 1 and 4.
5. `allowed-tools` given as a YAML list (Claude Code style): accepted, no warning. Test in Task 2.

---

### Task 1: Optional fields read in discovery and surfaced

**Files:** Modify `src/catalog/discover.ts`, `src/library/manifest.ts`, `src/catalog/catalog.ts` (SearchHit), `src/mcp/server.ts`, `src/cli/commands/show.ts`, `src/cli/searchView.ts` (or wherever CLI search rows render). Tests: `test/catalog/discover.test.ts`, `test/mcp/server.test.ts`, `test/library/manifest.test.ts`.

**Interfaces:**
- Produces: `DiscoveredSkill.fields?: SkillFields` with `interface SkillFields { license?: string; compatibility?: string; metadata?: Record<string, string>; allowedTools?: string | string[] }` (exported from discover.ts). Only valid-typed values are stored (string fields must be strings; metadata only if every value is a string).
- `get_skill` JSON adds `license`, `compatibility`, `metadata`, `allowedTools` when present; `search_skills` results add `compatibility` when present; `show` prints them as lines `License:`, `Compatibility:`, `Metadata:`, `Allowed tools:`.

- [ ] Tests first: discovery of a skill with all four fields returns them in `fields`; one with `metadata: {a: 1}` has no `metadata`; MCP get_skill and search_skills return them; a manifest written without `fields` still parses (`readManifest` ok).
- [ ] Run, see them fail. Implement. Manifest `skill` schema gets `fields` optional (no version bump).
- [ ] `pnpm test && pnpm lint` green; commit `feat: read and surface license, compatibility, metadata and allowed-tools`.

### Task 2: Frontmatter and size quality rules (gaps 1, 3–9) and toolGrants split

**Files:** Modify `src/scan/quality.ts`, `src/scan/rules.ts`. Tests: `test/scan/quality.test.ts`, `test/scan/rules.test.ts`.

**Interfaces:**
- `qualityFindings(skill: { description: string; dir: string; files: string[] }, skillMd: string, opts?: { http?: boolean }): Promise<Finding[]>` (opts used in Task 3). Parses frontmatter from `skillMd` with `parseFrontmatter`.
- Rules (exact ids, all on `SKILL.md` line 1 unless noted): `quality/name-format` (regex `^[a-z0-9]+(?:-[a-z0-9]+)*$` and length ≤ 64; only when name present), `quality/description-too-long` (> 1024), `quality/license-file-missing` (license value's first whitespace-separated token contains `.` or `/` and is not in files, and isn't a URL), `quality/compatibility-invalid` (present and not a string of length 1–500), `quality/metadata-invalid` (present and not a plain object of string values), `quality/allowed-tools-invalid` (present and neither string nor array of strings), `quality/skill-md-long` (lines > 500 or body chars / 4 > 5000; message names which), `quality/reference-chain` (a `.md` file linked from SKILL.md links to another local file in the skill; file = that .md, line = its line).
- `toolGrants(value)`: string split on commas and on whitespace outside parentheses.

- [ ] Tests first, one per rule (fires / doesn't fire at the boundary: 64 vs 65 chars, 1024 vs 1025, 500 vs 501, 500 vs 501 lines), plus `toolGrants('Bash(git commit:*) mcp__x__y Read')` → `['Bash(git commit:*)', 'mcp__x__y', 'Read']` and YAML list accepted with no `allowed-tools-invalid`.
- [ ] Fail, implement, green (`pnpm test && pnpm lint`); commit `feat(quality): warn on Agent Skills spec rules`.

### Task 3: http skills (gap 10) and validate of nested skills (gap 11)

**Files:** Modify `src/scan/quality.ts`, `src/library/secure.ts` (pass `{ http: entry.type === 'http' }`), `src/validate.ts`. Tests: `test/scan/quality.test.ts`, `test/validate.test.ts`.

- `quality/http-missing-files`: with `opts.http`, one warning (line of first) when SKILL.md refers to local files; message says an http registry can only carry SKILL.md. Broken-reference findings are not duplicated for http skills (suppress them when http).
- `validatePath(folder)`: after the folder's own problems, validates each skill from `discoverSkills(folder, '')`, each problem message prefixed with the nested folder path.

- [ ] Tests first; fail; implement; green; commit `feat: warn on http skills with local references; validate nested skills`.

### Task 4: Scanner reports script files

**Files:** Modify `src/scan/scan.ts`, `src/scan/rules.ts` (RULES_VERSION `'2'` → `'3'`), `src/scan/cache.ts` if it validates shape, `src/scan/scanFolders.ts` + `src/cli/commands/scan.ts` (mark "has scripts"). Tests: `test/scan/scan.test.ts`, `test/scan/cache.test.ts`, `test/cli/cli.test.ts`.

- `ScanResult.scripts: string[]` — sorted relative paths of files given script passes (named, shebang, or invoked). A cached result without `scripts` is treated as a miss.
- `ScannedSkill.scripts: string[]`; text output appends `(has scripts)` after the status line; JSON has `scripts`.

- [ ] Tests first (`.py`, `#!` text file, `bash tools/run.txt` invocation, plain `.md` not a script); fail; implement; green; commit `feat(scan): report which files are scripts`.

### Task 5: allow_scripts config

**Files:** Modify `src/types.ts`, `src/config/load.ts`. Create `src/policy/scripts.ts`. Tests: `test/config/load.test.ts`, `test/policy/scripts.test.ts`.

**Interfaces:**
- `type AllowScripts = boolean | string[]`; `RegistriesFile.allowScripts?: AllowScripts`; `allow_scripts?: AllowScripts` on github and http entry types.
- Included file (`isLocalConfig: false`): drop top-level and entry values, warning `config/untrusted-allow-scripts` (`level: 'warning'`, file, registry when on an entry).
- `src/policy/scripts.ts`: `export interface ScriptsPolicy { global: AllowScripts; repos: Array<{ key: string; value: AllowScripts }> }`, `export function scriptsPolicy(config: Pick<Config, 'registries' | 'allowScripts'>): ScriptsPolicy`, `export function repoKey(e: SourceEntry): string | undefined` (`gh:owner/repo` lowercase, `http:<url>`), `export function scriptsAllowed(p: ScriptsPolicy, entry: SourceEntry | undefined, id: string): boolean`.

- [ ] Tests first: parse local top-level/entry values; invalid type → `config/invalid-entry`; included file → dropped + warning; `scriptsAllowed` for true/false/list, repo override beats global, different ref same repo matches, unknown entry → global. Fail; implement; green; commit `feat(config): allow_scripts, honoured only in the local config`.

### Task 6: Scripts block in the verdict, wired everywhere, docs

**Files:** Modify `src/policy/types.ts` (Policy gets `scripts: ScriptsPolicy`), `src/policy/evaluate.ts`, `src/library/secure.ts` (`policyFor` builds it from config; `secureSkills` passes entry + scan scripts), `src/install/security.ts` (entry from the catalog's registry of `i.marker.registry`), `src/catalog/catalog.ts` (`blockedReason`), README. Tests: `test/policy/evaluate.test.ts`, `test/engine.test.ts`, `test/install/installer.test.ts` or `test/cli/cli.test.ts`.

**Interfaces:**
- `evaluate(skill: { id: string; contentHash: string; entry?: SourceEntry }, findings: Finding[], policy: Policy, scripts: string[] = []): Security`.
- `blockedBy` union adds `{ kind: 'scripts'; files: string[] }` (first 5 files).
- `blockedReason` for scripts: `it has scripts (<files joined ", ">) and allow_scripts is off; set allow_scripts for this repo or skill in your config`.
- Existing tests whose skills contain scripts and expect a non-blocked verdict get `allow_scripts: true` in their config (helpers may take it as an option); do not weaken what they assert otherwise.

- [ ] Tests first: default config blocks a skill with `scripts/run.py` (search hides it, get_skill refuses with the reason); `allow_scripts: true` top-level allows; repo entry list `['a']` allows `a` not `b`; Review Focus 1–3. Fail; implement; fix affected existing tests; full suite + lint + build green.
- [ ] README: config key, matching, local-only, default hides skills with scripts (breaking), `blockedBy.kind: 'scripts'`, the new quality rules, show/get_skill fields. Commit `feat: block skills with scripts unless allow_scripts allows them`.
