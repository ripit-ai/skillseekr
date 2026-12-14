# Nested Skills Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Index every folder under `skills_dir` that directly contains `SKILL.md`, including ones inside another skill.

**Architecture:** One change in `discoverSkills` (`src/catalog/discover.ts`): after recording a skill, keep walking its subfolders instead of returning. The parent's file list and hash already cover nested folders and stay as they are. Pull, scan, policy and lookup already work per discovered skill, so nothing else changes.

**Tech Stack:** TypeScript, Node, vitest, pnpm.

**Spec:** `docs/superpowers/specs/2026-12-13-nested-skills-design.md`

## Global Constraints

- On by default; no config switch.
- A skill's ID is its slash-separated path relative to `skills_dir`.
- A `SKILL.md` directly in `skills_dir` is still not a skill; folders without `SKILL.md` are still not skills.
- Parent skill's `files` and `contentHash` keep including nested folders.
- Symlinks are still never followed.

## Review Focus

1. A nested skill whose name equals another skill's (e.g. `outer/x/outer`): `lookup('outer')` is ambiguous and lists both IDs, never picks one. Test in Task 1.
2. A nested `SKILL.md` that cannot be read: the parent and other skills are still found. Test in Task 1.
3. A symlinked folder inside a skill: not walked. Covered by existing symlink tests; Task 1 adds no new code for it.
4. A skill nested under `skills_dir` whose root also has `SKILL.md`: the root one is ignored, the nested one found. Existing `rootskill` test keeps passing.
5. A real pull of a repo with nested skills: both land in the manifest and both are found by ID. Test in Task 2.

---

### Task 1: Discovery keeps walking inside skills

**Files:**
- Modify: `src/catalog/discover.ts`
- Test: `test/catalog/discover.test.ts`

**Interfaces:**
- Produces: `discoverSkills(treeRoot: string, skillsDir: string): Promise<DiscoveredSkill[]>` (signature unchanged), now returning nested skills too, sorted by ID.

- [ ] **Step 1: Write the failing tests** in `describe('discoverSkills')`, replacing the "shallowest wins" test:

```ts
it('a skill nested inside a skill is indexed too', async () => {
  expect(await ids(join(FX, 'bundled'), 'skills')).toEqual(['outer', 'outer/references/example']);
});
it('the parent still lists and hashes the nested files', async () => {
  const [outer] = await discoverSkills(join(FX, 'bundled'), 'skills');
  expect(outer!.files).toContain('references/example/SKILL.md');
});
it('three levels of nesting', async () => {
  const root = await tmpDir();
  await put(root, 'skills/a/SKILL.md', skillMd('a'));
  await put(root, 'skills/a/b/SKILL.md', skillMd('b'));
  await put(root, 'skills/a/b/c/SKILL.md', skillMd('c'));
  expect(await ids(root, 'skills')).toEqual(['a', 'a/b', 'a/b/c']);
});
it('an unreadable nested SKILL.md does not drop the parent', async () => {
  const root = await tmpDir();
  await put(root, 'skills/a/SKILL.md', skillMd('a'));
  await put(root, 'skills/a/b/SKILL.md', skillMd('b'));
  await chmod(join(root, 'skills/a/b/SKILL.md'), 0o000);
  onTestFinished(() => chmod(join(root, 'skills/a/b/SKILL.md'), 0o600));
  expect(await ids(root, 'skills')).toContain('a');
});
```

Plus in `test/catalog/catalog.test.ts` (use the file's existing way of building a `Catalog`): a parent `outer` and a nested `outer/x/outer`, both named `outer` → `lookup('outer')` is `{ kind: 'ambiguous', ids: ['outer', 'outer/x/outer'] }`. If the root user can read mode-000 files (CI as root), skip the unreadable test the way existing chmod tests in this file do.

- [ ] **Step 2: Run them and check they fail**

Run: `pnpm vitest run test/catalog/discover.test.ts test/catalog/catalog.test.ts`
Expected: the nesting tests FAIL (only `outer` / `a` found); the ambiguity test may already pass.

- [ ] **Step 3: Implement.** In `walk`, after pushing (or failing to build) the skill, fall through to the subfolder loop instead of `return`. Update the doc comment to say nested skills are indexed.

- [ ] **Step 4: Run the whole suite**

Run: `pnpm test && pnpm lint`
Expected: all pass. Any other test that relied on pruning is updated to the new behaviour, not the code.

- [ ] **Step 5: Commit** `feat(catalog): index skills nested inside other skills`

### Task 2: Pull end to end, and the README

**Files:**
- Test: `test/library/pull.test.ts`
- Modify: `README.md` (the `github` row of the registry table, line ~91; indexing rule 4, line ~151)

**Interfaces:**
- Consumes: `discoverSkills` from Task 1; test helpers `setup`, `repoWith`, `skill`, `gh`, `pull`, `catalogFromManifest` already in `pull.test.ts`.

- [ ] **Step 1: Write the test**

```ts
it('a skill nested inside another skill is pulled and found by id', async () => {
  const s = await setup({ repos: { 'o/r': repoWith({ 'skills/a/SKILL.md': skill('a'), 'skills/a/sub/b/SKILL.md': skill('b') }) } });
  await s.write({ r: gh('r') });
  const r = await pull(s.ctx);
  expect(r.changes.map((c) => c.id)).toEqual(['a', 'a/sub/b']);
  const { catalog } = catalogFromManifest(s.lib, r.manifest!);
  expect(catalog.byId('a/sub/b')!.name).toBe('b');
  expect(catalog.byId('a')!.files).toContain('sub/b/SKILL.md');
});
```

- [ ] **Step 2: Run it**

Run: `pnpm vitest run test/library/pull.test.ts`
Expected: PASS (Task 1 already did the work; this pins it end to end).

- [ ] **Step 3: README.** `github` row: "A folder is a skill if it directly contains `SKILL.md`, at any depth, including inside another skill". Rule 4: replace "A nested skill folder inside another skill folder is not indexed separately." with "A skill folder inside another skill folder is indexed as its own skill; the outer skill still includes its files."

- [ ] **Step 4: Commit** `test,docs: nested skills end to end`
