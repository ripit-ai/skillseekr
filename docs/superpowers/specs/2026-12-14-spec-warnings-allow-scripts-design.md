# Spec warnings and `allow_scripts` design

## Why

1. The [Agent Skills spec](https://agentskills.io/specification) sets rules that skillseekr doesn't check (gaps 1–11 in
   the spec review doc "skillseekr vs. the Agent Skills spec: support gaps"). Authors should hear about them, and agents
   should see a skill's optional fields, especially `compatibility`, without parsing YAML.
2. Skills that run code are the riskiest kind. The owner wants none of them available on a machine unless someone
   chose to allow them: `allow_scripts`, off by default.

## Goals

- Every spec rule skillseekr can check becomes a **warning** (quality finding), never an error or a block.
- `license`, `compatibility`, `metadata` and `allowed-tools` are returned as fields; `compatibility` also in search.
- `allow_scripts` keeps skills with scripts out of the catalog unless allowed globally, per repo, or per skill.

## Non-goals

- Fetching more than `SKILL.md` for `http` registries (gap 10 is a warning only).
- Deleting installed copies.
- Letting an included registries file allow scripts.

## Anti-goals

- A skill that is refused for scripts with no stated reason (it must say why and how to allow it).
- Any spec warning that blocks a skill or fails `validate`.

## Approaches

**Script definition** (owner picked the first):
1. **Scanner definition (picked).** A file is a script if the scanner treats it as one: extension `.sh .bash .zsh .py
   .js .mjs .cjs .ts .rb .pl .ps1`, a `#!` first line, `Makefile`, `justfile`, `.envrc`, `package.json`, or a file the
   skill runs through an interpreter. Closes the "script outside `scripts/`" gap; also catches sample code.
2. Only files under `scripts/`. Simple, but trivially dodged.

**Where the setting is honoured** (precedent: PR #6, `max_download_mb`): local config only. Alternative, honouring
included files, was rejected: a shared file's author would decide what code runs on every user's machine.

## Design: spec warnings

All are `quality/*` warnings (severity `warning`), shown wherever quality findings already are: `scan`, `validate`,
`show`, `get_skill`, `doctor`. Never part of the security verdict.

| Gap | Rule id | Fires when |
| --- | --- | --- |
| 1 | `quality/name-format` | `name` is not 1–64 chars of `a-z 0-9 -`, starts/ends with `-`, or contains `--` |
| 3 | `quality/description-too-long` | `description` over 1,024 characters |
| 4 | `quality/license-file-missing` | `license` names a file-like value (contains `.` or `/`, no spaces before it, e.g. `LICENSE.txt`) that is not in the skill. Only checked for a token that looks like a path. |
| 5 | `quality/compatibility-invalid` | `compatibility` present and not a string of 1–500 characters |
| 6 | `quality/metadata-invalid` | `metadata` present and not a map of string keys to string values |
| 7 | `quality/allowed-tools-invalid` | `allowed-tools` present and neither a string nor a list of strings |
| 8 | `quality/skill-md-long` | `SKILL.md` over 500 lines, or body over ~5,000 tokens (chars / 4) |
| 9 | `quality/reference-chain` | a Markdown file that `SKILL.md` links to links to another file in the skill |
| 10 | `quality/http-missing-files` | an `http` registry skill's `SKILL.md` refers to local files (it can only ever have `SKILL.md`) |
| 11 | — | `validate <folder>` also validates skills nested in the folder, and reports all rules above |

Also:
- `toolGrants` (`src/scan/rules.ts`) splits a string on whitespace that is not inside parentheses, so lowercase tool
  names (`mcp__x__y`) and `Bash(git commit:*)` both split correctly. Commas still split.
- **Fields surfaced:** `get_skill` and `show` return `license`, `compatibility`, `metadata`, `allowedTools` when the
  frontmatter has them (strings as given; `metadata` only if valid). `search_skills` results and the CLI search list
  include `compatibility` when present. Discovery reads these from frontmatter and stores them on the skill record
  (and in the manifest), so reads don't re-parse.

## Design: `allow_scripts`

**Config (local config only):**
- Top level: `"allow_scripts": false | true | ["<skill id>", ...]`. Default `false`. A list allows those skill ids from
  any registry.
- On a `github` or `http` registry entry: same type; overrides the top-level value for that repo. A list allows those
  skill ids within that repo.
- Matching (changed after review): an entry's value applies only to that registry as the local config defines it
  (its `via` is just its own name). A registry from an included file uses the top-level value, even for the same
  repo, because matching by repo let an included file borrow an allowance by naming the repo at another ref.
- In an included registries file, `allow_scripts` (top-level or on an entry) is ignored, with a warning
  `config/untrusted-allow-scripts` naming the file and saying to set it in the local config.
- Wrong type: `config/invalid-entry` error like any schema error (the entry is skipped, as today).

**Effect:**
- The scanner reports which files it treated as scripts (`scripts: string[]` on the scan result, cached with it; the
  cache version changes so old entries are rescanned).
- A skill with any script file, not allowed, gets security status `blocked` with
  `blockedBy: { kind: 'scripts', files: [...] }` (first few files). Order of precedence: a `block` entry first, then
  critical scan findings (the more serious reason is the one shown), then scripts. An `allow` entry lifts only the scan
  block; a skill it lifts that has scripts is still blocked for scripts unless `allow_scripts` allows it.
- `blockedReason`: `it has scripts (scripts/run.sh, …) and allow_scripts is off; set allow_scripts for this repo or
  skill in your config`.
- Consequences through the existing blocked path: hidden from search, `get_skill`/`read_skill_file`/install refuse with
  the reason, `doctor` lists it. Installed copies with scripts show as blocked in `list`/`doctor` (resolved through the
  marker's registry name to that registry's repo); not deleted.
- Nesting: a skill whose folder contains a nested skill with scripts has those files too, so it has scripts.
- `skillseekr scan` and `validate` don't apply `allow_scripts` (they check folders, not a config); `scan` output marks
  skills that have scripts.

**Docs:** README: the config key, matching rules, that the default hides skills with scripts (a breaking change, called
out in the changelog/PR), and the new quality rules.

## Left to the builder

Cache-version mechanics, where frontmatter fields live on the record types, exact CLI formatting of `compatibility`,
test layout.
