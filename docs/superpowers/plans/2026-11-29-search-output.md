# Search Output Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** `skillseekr search` prints two-line result blocks with status and install command, and pages more than 5 results in a terminal.

**Architecture:** A pure renderer (`src/cli/searchView.ts`) turns `SearchHit[]` into one text block per hit plus a footer. A small pager (`src/cli/pager.ts`) prints blocks 5 at a time, asking for a key through a new optional `Io.key`. `Io` also gains `columns` and `color`; the real `stdIo` fills them from the TTY, tests set them directly.

**Tech Stack:** TypeScript (Node 22.12+), commander, vitest. No new dependencies (colour via raw ANSI codes).

**Spec:** `docs/superpowers/specs/2026-11-29-search-output-design.md`

## Global Constraints

- Two-line rows: header `rank  id  registry  status`, indented description (wrapped, max 3 lines, then `…`), indented `→ skillseekr install <id>`; extra indented `overrides <registry> (via …)` line when the hit overrode something.
- Status text: `clean`, `warned (N)`, `allowed by <label>`.
- Footer: `N results` (`1 result`), or `showing 10 of 37; use --limit to see more` when cut.
- Pager only when output is a terminal and more than 5 results: page size 5, prompt on stderr `-- 1-5 of 23 · Enter: next 5 · q: quit --`; Enter/space next, `q`/Esc/Ctrl-C stop; last page ends with the footer.
- `--no-pager` flag; `--limit` default 50.
- Not a terminal: no colour, no wrapping or cutting, no pager. `--json` unchanged. `NO_COLOR` disables colour.
- IDs longer than 40 characters are cut with `…` in the header line; the install line always has the full ID.
- `no matching skills` unchanged.

## Review Focus

- **Terminal escape sequences in registry text.** Descriptions, names and registry names are untrusted. Any C0/C1 control character (including ESC) is removed before printing, so a registry cannot recolour or rewrite the user's terminal. Test in Task 2.
- **Very narrow terminal** (`columns` < 40): wrapping uses a floor of 40 columns instead of producing one-word lines or an endless loop. Test in Task 2.
- **A single word longer than the wrap width** (a URL in a description): it is hard-broken, never loops. Test in Task 2.
- **stdout is a terminal but stdin is not** (`echo x | skillseekr search …`): `Io.key` is undefined, so everything prints with no pager and no hang. Test in Task 3 (pager with no `key`) and the `stdIo` wiring in Task 4.
- **Ctrl-C or an error while the pager waits:** raw mode is always restored (`finally`), and Ctrl-C ends paging like `q` with exit code 0. Covered by the `rawKey` implementation in Task 4 (a manual check; `stdIo` is not unit-tested).

---

### Task 1: Catalog reports the total number of matches

**Files:**
- Modify: `src/catalog/catalog.ts` (`search`)
- Test: `test/catalog/search.test.ts`

**Interfaces:**
- Produces: `Catalog.searchWithTotal(query: string, limit: number): { hits: SearchHit[]; total: number }`. `total` counts every hit with score > 0 before the limit. `search(query, limit)` keeps its signature and returns `searchWithTotal(...).hits`.

- [ ] **Step 1: Write the failing test** `'searchWithTotal returns the limited hits and the full match count'`: a catalog with 3 skills matching "deploy" and 1 not; `searchWithTotal('deploy', 2)` → `hits.length === 2`, `total === 3`; `search('deploy', 2)` deep-equals those hits.
- [ ] **Step 2: Run** `pnpm vitest run test/catalog/search.test.ts`. Expected: FAIL (`searchWithTotal` is not a function).
- [ ] **Step 3: Implement** `searchWithTotal` by moving the body of `search` into it; `search` delegates.
- [ ] **Step 4: Run** the same command. Expected: PASS.
- [ ] **Step 5: Commit** `feat(catalog): searchWithTotal reports the match count`.

### Task 2: The search result renderer

**Files:**
- Create: `src/cli/searchView.ts`
- Test: `test/cli/searchView.test.ts`

**Interfaces:**
- Consumes: `SearchHit` (`src/catalog/catalog.ts`), `viaText`, `overrodeText` (`src/cli/output.ts`).
- Produces:
  - `export interface ViewOpts { columns?: number /* undefined: not a terminal, no wrapping */; color: boolean }`
  - `export function renderBlocks(hits: SearchHit[], opts: ViewOpts): string[]`: one string per hit, each ending in `\n` and followed by a blank line (`\n\n`), ranks starting at 1, ID and registry columns padded to the widest value across all `hits`.
  - `export function footer(shown: number, total: number): string`: `'2 results\n'`, `'1 result\n'`, or `'showing 10 of 37; use --limit to see more\n'`.
  - `export function clean(s: string): string`: removes C0/C1 control characters (`/[\u0000-\u001f\u007f-\u009f]/g`) after collapsing whitespace runs (including newlines and tabs) to one space.

- [ ] **Step 1: Write the failing tests:**
  - `'a clean hit renders header, description and install lines'`: with `{ columns: undefined, color: false }`, the hit `{ id: 'pdf-forms', registry: 'acme', via: ['acme'], description: 'Fill in PDF forms', security: { status: 'clean', warnings: 0 }, overrode: [] }` renders exactly `' 1  pdf-forms  acme  clean\n    Fill in PDF forms\n    → skillseekr install pdf-forms\n\n'`.
  - `'status text: warned (N) and allowed by <label>'`: `warned` with `warnings: 2` → header ends `warned (2)`; `allowed` with `allowedBy: 'user'` → ends `allowed by user`.
  - `'via is shown when it is more than the registry'`: `via: ['inc', 'one']`, registry `one` → registry column `inc → one`.
  - `'an override adds an overrides line'`: `overrode: [{ registry: 'one', via: ['one'] }]` → contains `'\n    overrides one (via one)\n'` before the install line.
  - `'ranks and columns align across hits'`: hits `a` and `longer-id` → both header lines have the registry starting at the same column; with 10 hits the rank is right-aligned (`' 1'`, `'10'`).
  - `'descriptions wrap to the terminal width, at most 3 lines, then …'`: `columns: 40` and a 300-character description of short words → description lines are each ≤ 40 characters including the 4-space indent, there are exactly 3, and the third ends with `…`.
  - `'narrow terminals wrap at 40 columns'`: `columns: 10` gives the same description lines as `columns: 40`.
  - `'a word longer than the line is hard-broken'`: `columns: 40`, description one 100-character word → 3 lines, none over 40, no hang.
  - `'not a terminal: descriptions are not wrapped or cut'`: `columns: undefined`, 300-character description → one description line with all of it.
  - `'IDs over 40 characters are cut in the header, full in the install line'`: a 60-character ID → header has its first 39 characters + `…`; install line has all 60.
  - `'control characters from a registry are removed'`: description `'evil\u001b[2Jtext\u0007'`, registry `'r\u009bx'` → output contains no character in `[\u0000-\u0009\u000b-\u001f\u007f-\u009f]` (newline is the only control left) and contains `'evil[2Jtext'`.
  - `'colour: bold id, coloured status, dim install line; none when color is false'`: with `color: true` the header contains `'\u001b[1mpdf-forms\u001b[22m'`, status `clean` is wrapped in `'\u001b[32m' … '\u001b[39m'` (warned `33`, allowed `36`), and the install line is wrapped in `'\u001b[2m' … '\u001b[22m'`; with `color: false` the output contains no `'\u001b'`. Column alignment is computed on the text without colour codes.
  - `'footer'`: `footer(2, 2)` → `'2 results\n'`; `footer(1, 1)` → `'1 result\n'`; `footer(10, 37)` → `'showing 10 of 37; use --limit to see more\n'`.
- [ ] **Step 2: Run** `pnpm vitest run test/cli/searchView.test.ts`. Expected: FAIL (module not found).
- [ ] **Step 3: Implement** `src/cli/searchView.ts`. Wrap width = `Math.max(columns, 40) - 4`. Word-wrap greedily on spaces; a word longer than the width is split into width-sized pieces. Apply `clean` to id, registry, via parts and description before any width calculation.
- [ ] **Step 4: Run** the same command. Expected: PASS.
- [ ] **Step 5: Commit** `feat(cli): two-line search result renderer`.

### Task 3: The pager

**Files:**
- Create: `src/cli/pager.ts`
- Test: `test/cli/pager.test.ts`

**Interfaces:**
- Consumes: `Io` (`src/cli/output.ts`). This task adds its optional member `key?(prompt: string): Promise<'next' | 'quit'>`; Task 4 wires the real one.
- Produces: `export async function pageBlocks(io: Io, blocks: string[], footer: string, pageSize = 5): Promise<void>`. Writes blocks with `io.out`. If `io.key` is undefined or `blocks.length <= pageSize`, writes all blocks then the footer. Otherwise, after each full page that is not the last, calls `io.key('-- 1-5 of 23 · Enter: next 5 · q: quit --')`; the range and total are filled in (`6-10 of 23`), and "next 5" shows the size of the next page (`next 3` before a final page of 3). On `'quit'` it stops without the footer. After the last page it writes the footer.

- [ ] **Step 1: Write the failing tests** (a fake `io` that records `out` calls and `key` prompts and answers from a queue):
  - `'5 or fewer blocks print at once with the footer, never asking'`: 5 blocks → `key` never called, output is the 5 blocks then the footer.
  - `'more than 5 blocks are paged 5 at a time'`: 12 blocks, answers `['next', 'next']` → prompts are exactly `['-- 1-5 of 12 · Enter: next 5 · q: quit --', '-- 6-10 of 12 · Enter: next 2 · q: quit --']`, all 12 blocks are written in order, the footer is last.
  - `'quit stops before the next page and skips the footer'`: 12 blocks, answers `['quit']` → only blocks 1-5 written, no footer.
  - `'without io.key everything prints at once'`: 12 blocks, `io` with no `key` → all blocks and the footer, no prompts.
- [ ] **Step 2: Run** `pnpm vitest run test/cli/pager.test.ts`. Expected: FAIL (module not found).
- [ ] **Step 3: Implement** `pageBlocks` and add `key?(prompt: string): Promise<'next' | 'quit'>` to `Io` with a doc comment ("Waits for one keypress after printing `prompt` on stderr; undefined when stdin or stdout is not a terminal").
- [ ] **Step 4: Run** the same command. Expected: PASS.
- [ ] **Step 5: Commit** `feat(cli): pager for search results`.

### Task 4: Wire the search command, the real terminal Io, and docs

**Files:**
- Modify: `src/cli/output.ts` (`Io`: add `columns?: number; color?: boolean`)
- Modify: `src/cli/main.ts` (`stdIo`)
- Modify: `src/cli/commands/search.ts`
- Modify: `test/cli/cli.test.ts` (search assertions at the tests named below)
- Modify: `README.md` (the `skillseekr search` row of the CLI table)

**Interfaces:**
- Consumes: `Catalog.searchWithTotal` (Task 1), `renderBlocks`, `footer` (Task 2), `pageBlocks` (Task 3).
- Produces: `Io.columns?: number` (terminal width; undefined when stdout is not a terminal) and `Io.color?: boolean`.

- [ ] **Step 1: Update the failing CLI tests.** The test `setup` io has no `columns`, `color` or `key`, so output is the plain, unpaged form. Change:
  - `'search prints id, registry, and description per hit; --json prints SearchHit[]'`: `r.out` contains `' 1  alpha  one  clean\n    alpha helps with alpha tasks\n    → skillseekr install alpha\n'` and ends with `'1 result\n'`. JSON assertions unchanged.
  - `'search rows show via and note what a hit overrode (AC-6, AC-7)'`: contains `'    overrides one (via one)\n'`; the include case's header matches `/^ 1  alpha\s+inc → one\s+clean$/m`.
  - `'stale catalog prints a one-line warning to stderr'`: `/^ 1  alpha\s+one/m`.
  - `'P2-3: …'`: the search line matches `/^ 1  bad\s+one\s+allowed by user$/m`.
  - The test at line ~762 that expects `[warnings: N]`: expect `/warned \(\d+\)$/m` instead.
  - New test `'search --limit cuts the list and says so; --no-pager is accepted'`: with two matching skills, `search alpha --limit 1` ends with `'showing 1 of 2; use --limit to see more\n'`; `search alpha --no-pager` exits 0.
  - New test `'search pages more than 5 results when the io has a key reader'`: a registry with 7 skills matching one word; `main` called with an io that has `columns: 80`, `color: false` and a `key` that records prompts and returns `'quit'` → exactly one prompt `'-- 1-5 of 7 · Enter: next 2 · q: quit --'`, output has ranks 1-5 and not ` 6  `.
- [ ] **Step 2: Run** `pnpm vitest run test/cli/cli.test.ts`. Expected: FAIL on the changed assertions.
- [ ] **Step 3: Implement.**
  - `search.ts`: `--limit` default `'50'`; `.option('--no-pager', 'print every result at once')`; JSON path unchanged (prints `hits`); otherwise `searchWithTotal`, `renderBlocks(hits, { columns: cli.io.columns, color: cli.io.color === true })`, `footer(hits.length, total)`, `pageBlocks(opts.pager === false ? { ...cli.io, key: undefined } : cli.io, blocks, foot)`.
  - `main.ts` `stdIo`: `columns` = `process.stdout.isTTY ? process.stdout.columns : undefined`; `color` = `process.stdout.isTTY && !process.env.NO_COLOR`; `key` defined only when both `process.stdin.isTTY` and `process.stdout.isTTY`. `key` writes the prompt to stderr, sets `process.stdin.setRawMode(true)`, resumes stdin, waits for one `data` chunk, and in `finally` sets raw mode back to false, pauses stdin and clears the prompt line with `'\r\u001b[2K'` on stderr. `'\r'`, `'\n'` and `' '` → `'next'`; anything else (`q`, Esc `\u001b`, Ctrl-C `\u0003`) → `'quit'`.
  - README: the search row becomes: `` `skillseekr search <query...> [--limit N] [--no-pager]` | Matching skills, best first: rank, ID, registry and security status, then the description and the command that installs it. In a terminal, more than 5 results are shown 5 at a time (Enter for more, q to stop). `--limit` (default 50) caps the results; `--json` prints them as data ``.
- [ ] **Step 4: Run** `pnpm run lint && pnpm test && pnpm run build`. Expected: no type errors, all tests pass.
- [ ] **Step 5: Manual check in a real terminal** (the raw-mode reader has no unit test): `node dist/cli/main.js search <word with 7+ matches>` shows 5 results and the prompt; Enter shows the rest and the footer; on a second run `q` stops at once and the shell prompt is normal (echo on); Ctrl-C behaves like `q` with exit code 0; `node dist/cli/main.js search <word> | cat` prints everything with no colour and no prompt.
- [ ] **Step 6: Commit** `feat(cli): readable search results with install commands and a pager`.
