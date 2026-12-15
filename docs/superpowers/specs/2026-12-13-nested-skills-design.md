# Nested skills design

## Why

The skills spec allows a skill folder to contain other skills. Discovery today stops at the first
`SKILL.md` on a branch ("shallowest wins"), so a skill inside another skill is never indexed.

## Approaches

1. **Always index nested skills (picked).** Follows the spec; no configuration.
2. Per-registry `nested_skills` switch, off by default. Rejected: the spec allows nesting, so it should
   work without opting in.
3. Keep pruning. Rejected: it is the current gap.

## Design

- `discoverSkills` no longer stops descending at a folder that has `SKILL.md`. Every folder below
  `skills_dir` that directly contains `SKILL.md` is a skill, at any depth. Its ID is its path relative to
  `skills_dir` (e.g. `outer` and `outer/references/example`).
- The parent is unchanged: its file list, content hash, scan and installed copy still include nested
  folders.
- Each nested skill gets its own scan, policy verdict, search entry and lookup.
- Unchanged: a `SKILL.md` directly in `skills_dir` is not a skill; folders without `SKILL.md` are not skills.
- Local folder scans (`skillseekr scan`) share discovery and report nested skills too.

## Consequences

Bundled examples (like `outer/references/example`) become catalog entries. A registry that does not want
that must move or rename them.

## Non-goals

Installing two skills with the same name side by side; that still fails with `name-conflict`.

## Tests and docs

- Flip the "shallowest wins" test to expect both skills; add a three-level nesting case.
- Check a nested skill gets its own scan, search hit and `get_skill` result.
- README: rule 4 of indexing, and the `github` registry row.
