# Per-registry Download Limit Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A `github` registry in the local config can raise its tarball download limit with `max_download_mb`; included files cannot.

**Architecture:** The config schema gains an optional `max_download_mb` on `github` entries. The resolver, which already knows whether an entry is trusted, warns about and strips the field from untrusted entries. `pullLibrary` passes the value to `fetchGithubTree`, which derives the download and extraction caps from it with one pure function.

**Tech Stack:** TypeScript, zod, vitest, pnpm.

**Spec:** `docs/superpowers/specs/2026-11-29-registry-download-limit-design.md`

## Global Constraints

- Setting name: `max_download_mb`, on `github` entries only. Integer, 1 to 2048 inclusive. Default 100. 1 MB = 1024 × 1024 bytes.
- Extraction cap = max(500 MB, 5 × download limit).
- Included-file entries: value ignored, default used, warning code `config/untrusted-download-limit`, registry still loads.
- `source/too-large` names the limit actually used and says to set `max_download_mb` for this registry in your config.
- Tests: `pnpm vitest run <file>`; full suite `pnpm test`; also `pnpm lint` and `pnpm build`.

## Review Focus

1. An included entry setting a *lower* limit (e.g. 1) is ignored too, with the same warning. The rule is "only the local config decides", not "only raises are refused". Covered in Task 1.
2. A local entry and an included entry with the same name: the local one wins hoisting as today, and its limit is used. Covered in Task 1.
3. Non-integer, 0, 2049 or a string `"200"` give `config/invalid-entry`, not a silent default. Covered in Task 1.
4. The included-file warning must not skip the registry. Unlike `auth/untrusted-env-auth`, it still loads. Covered in Task 1.
5. The limit must reach the real tarball request through `pullLibrary`, not just `fetchGithubTree` in isolation. Covered in Task 2 by a pull test with a low limit.

---

### Task 1: `max_download_mb` in the config and the resolver

**Files:**
- Modify: `src/types.ts` (`GithubEntry`)
- Modify: `src/config/load.ts` (the `github` member of `entrySchema`)
- Modify: `src/resolve/resolve.ts` (`walk`, right after the untrusted env-auth check)
- Test: `test/config/load.test.ts`, `test/resolve/resolve.test.ts`

**Interfaces:**
- Produces: `GithubEntry.max_download_mb?: number`. After `resolve()`, a `ResolvedRegistry` with `trusted: false` never has `max_download_mb` set.

- [ ] **Step 1: Write the failing tests**

In `test/config/load.test.ts` (`parseRegistriesFile` describe; use the file's existing helpers):
- `it('accepts max_download_mb on github entries from 1 to 2048')`: an entry with `max_download_mb: 200` parses with `max_download_mb === 200`. 1 and 2048 parse. An entry without it has `max_download_mb` undefined.
- `it('rejects max_download_mb that is not an integer from 1 to 2048')`: for each of `0, 2049, 1.5, "200", -1`, the problems contain one `config/invalid-entry` naming the registry, and that registry is skipped.

In `test/resolve/resolve.test.ts` (use the existing `setup`, `ghInclude`, `repoWith`, `gh` helpers):
- `it('an included github entry with max_download_mb loads without it, with config/untrusted-download-limit')`: the include holds `big: gh('big', { max_download_mb: 500 })` and `small: gh('small', { max_download_mb: 1 })`. Both registries are resolved, and neither resolved entry has `max_download_mb`. There are two warnings with code `config/untrusted-download-limit`, level `warning`, registries `big` and `small`, via `['A', 'big']` and `['A', 'small']`. The message contains `max_download_mb` and `local config`.
- `it('a local github entry keeps max_download_mb and wins over an included entry of the same name')`: the local config has `A: ghInclude('a')` and `r: gh('r', { max_download_mb: 300 })`. The include holds `r: gh('r', { max_download_mb: 5 })`. The resolved `r` is trusted with `max_download_mb === 300`.

- [ ] **Step 2: Run the tests to verify they fail**

Run: `pnpm vitest run test/config/load.test.ts test/resolve/resolve.test.ts`
Expected: the new tests FAIL. The schema strips the unknown key, so `max_download_mb` is undefined and no warning appears.

- [ ] **Step 3: Implement**

- `src/types.ts`: add `max_download_mb?: number` to `GithubEntry`.
- `src/config/load.ts`: add `max_download_mb: z.number().int().min(1).max(2048).optional()` to the `github` object.
- `src/resolve/resolve.ts`: in `walk`, after the env-auth check, if `!lvl.trusted && entry.type === 'github' && entry.max_download_mb !== undefined`:
  - push a warning `at({ level: 'warning', code: 'config/untrusted-download-limit', message })`;
  - replace `entry` with a copy without the field;
  - do not `continue`.
  - Message: `registry "${name}" (via ${via.join(' → ')}) sets max_download_mb, which is only honoured in the local config; the default limit is used. To raise it, add this repo to your local config with max_download_mb.`

- [ ] **Step 4: Run the tests to verify they pass**

Run: `pnpm vitest run test/config/load.test.ts test/resolve/resolve.test.ts test/validate.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/types.ts src/config/load.ts src/resolve/resolve.ts test/config/load.test.ts test/resolve/resolve.test.ts
git commit -m "feat(config): max_download_mb on github registries, honoured only in the local config"
```

### Task 2: The limit reaches the download, and the docs

**Files:**
- Modify: `src/sources/github.ts`: `MAX_DOWNLOAD_BYTES`/`MAX_EXTRACT_BYTES` stay as the defaults; `getter`, `session`, `fetchGithubTree`, `extractInto`.
- Modify: `src/library/pull.ts:148` (`stage`)
- Modify: `README.md` (Registry types table, plus one paragraph after it)
- Test: `test/sources/github.test.ts`, `test/library/pull.test.ts`

**Interfaces:**
- Consumes: `GithubEntry.max_download_mb?: number` (Task 1).
- Produces:
  - `export function downloadLimits(maxDownloadMb?: number): { download: number; extract: number }` in `src/sources/github.ts`.
  - `fetchGithubTree`'s `opts` gains `maxDownloadMb?: number`.

- [ ] **Step 1: Write the failing tests**

In `test/sources/github.test.ts`:
- `it('downloadLimits: default 100 MB / 500 MB; extraction is 5x the download, never below 500 MB')`, with `const MB = 1024 * 1024`:
  - `downloadLimits()` → `{ download: 100 * MB, extract: 500 * MB }`;
  - `downloadLimits(200)` → `{ download: 200 * MB, extract: 1000 * MB }`;
  - `downloadLimits(1)` → `{ download: 1 * MB, extract: 500 * MB }`.
- `it('maxDownloadMb sets the tarball cap and the message names it and the setting')`:
  - stub the tarball response with a body of `1 * MB + 1` bytes;
  - call `fetchGithubTree` with `{ trusted: true, maxDownloadMb: 1 }`;
  - the error code is `source/too-large`, and the message contains `over 1 MB` and `max_download_mb`;
  - the same body with `maxDownloadMb: 2` is not `source/too-large`. It may be `source/bad-archive`, because the body is not a tarball.
- In the existing oversize test, also assert that the default-limit message contains `over 100 MB`.

In `test/library/pull.test.ts`:
- `it('max_download_mb in the local config caps that repo\'s tarball download')`:
  - the repo `o/r` holds `skills/a/SKILL.md` plus `skills/a/blob.txt` with `randomBytes(2 * 1024 * 1024).toString('base64')`, so its gzipped tarball is over 1 MiB;
  - `write({ r: gh('r', { max_download_mb: 1 }) })`, then pull;
  - one error problem for registry `r` with code `source/too-large`, and its message contains `max_download_mb`;
  - after `write({ r: gh('r') })`, a second pull succeeds and `skills/a/SKILL.md` exists in the library.

- [ ] **Step 2: Run the tests to verify they fail**

Run: `pnpm vitest run test/sources/github.test.ts test/library/pull.test.ts`
Expected: FAIL, because `downloadLimits` is not exported and `maxDownloadMb` is ignored, so the 1 MB cap never trips.

- [ ] **Step 3: Implement**

- `downloadLimits(mb = 100)`: `download = mb * 1024 * 1024`; `extract = Math.max(MAX_EXTRACT_BYTES, 5 * download)`.
- `session(o, trusted, ctx, maxBytes = MAX_DOWNLOAD_BYTES)` passes `maxBytes` to `getter`. `getter` uses it for `http.get` and for its own length check. Both too-large messages become:
  - `GitHub repo ${slug(o)}: response while ${what} is over ${maxBytes / MB} MB; set max_download_mb for this registry in your config to raise it`.
- `fetchGithubTree`: compute `downloadLimits(opts.maxDownloadMb)`, pass `download` to `session`, and pass `extract` through `extractInto` to `extractTarball`.
- `fetchGithubFile` is unchanged and keeps the default.
- `pull.ts` `stage`: pass `...(e.max_download_mb !== undefined ? { maxDownloadMb: e.max_download_mb } : {})` in the opts. Task 1 already guarantees that an untrusted entry has no value.
- README:
  - add optional `max_download_mb` to the `github` row of the Registry types table;
  - after the `policy: true` paragraph, add a paragraph: GitHub registries are downloaded as one tarball, capped at 100 MB (500 MB unpacked); `max_download_mb` (1–2048) raises the cap for that repo, and the unpacked cap becomes 5× it; it only counts in your local config, and an included file that sets it gets a `config/untrusted-download-limit` warning and the default; to raise it for a registry that comes from an included file, add the same repo to your local config with the setting.

- [ ] **Step 4: Run the tests to verify they pass, then the whole suite**

Run: `pnpm vitest run test/sources/github.test.ts test/library/pull.test.ts && pnpm test && pnpm lint && pnpm build`
Expected: all PASS; lint and build clean.

- [ ] **Step 5: Commit**

```bash
git add src/sources/github.ts src/library/pull.ts README.md test/sources/github.test.ts test/library/pull.test.ts
git commit -m "feat(sources): per-registry download limit reaches the GitHub tarball download"
```
