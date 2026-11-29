import { lstat, mkdir, readdir, readFile, rename, rm, writeFile, copyFile, mkdtemp } from 'node:fs/promises';
import { basename, dirname, join, resolve, sep } from 'node:path';
import type { Ctx } from '../context.js';
import { blockedReason, type Catalog, type SkillRecord } from '../catalog/catalog.js';
import { contentHash } from '../catalog/hash.js';
import { removeHint, securityOfInstalled } from './security.js';
import type { Security } from '../policy/evaluate.js';
import { PROJECT_SKILLS_DIR, TOOL_IDS, TOOL_TARGETS, presentTools, type Scope, type ToolId } from './targets.js';

export interface Marker { id: string; name: string; registry: string; via: string[]; ref?: string; sha?: string; contentHash: string; installedAt: string }
export interface Installed { name: string; scope: Scope; dir: string; tool?: ToolId; marker: Marker; modified: boolean; security?: Security }
export type InstallStatus = 'current' | 'outdated' | 'modified' | 'missing-from-catalog' | 'blocked';
export type UpdateResult =
  | { name: string; dir: string; result: 'updated' | 'current' | 'skipped-modified' | 'missing-from-catalog' }
  | { name: string; dir: string; result: 'failed'; message: string }
  /** `copy`: the installed copy itself is blocked (it must be removed); otherwise only the catalog version is. */
  | { name: string; dir: string; result: 'blocked'; message: string; copy: boolean };

const MARKER_FILE = '.skillseekr.json';

/** Indirection so tests can simulate a failing rename. */
export const fsHooks = { rename };

export class InstallError extends Error {
  constructor(public code: 'name-conflict' | 'unmanaged-folder' | 'not-installed' | 'blocked', message: string) {
    super(message);
    this.name = 'InstallError';
  }
}

interface Target { dir: string; tool?: ToolId }

function validateName(name: string): void {
  if (name === '' || name.startsWith('.') || /[/\\\0]/.test(name)) {
    throw new InstallError('name-conflict', `Skill name ${JSON.stringify(name)} cannot be used as an install folder: it must be a single path segment (not empty, not starting with ".", and without "/", "\\" or NUL).`);
  }
}

const projectRoot = (ctx: Ctx, opts?: { projectDir?: string }) => join(opts?.projectDir ?? ctx.cwd, PROJECT_SKILLS_DIR);
const userDir = (ctx: Ctx, tool: ToolId) => join(ctx.home, TOOL_TARGETS[tool].userSkillsDir);

async function readMarker(dir: string): Promise<Marker | undefined> {
  try {
    const m = JSON.parse(await readFile(join(dir, MARKER_FILE), 'utf8')) as Record<string, unknown>;
    const str = (k: string) => typeof m[k] === 'string';
    if (!m || !str('id') || !str('name') || !str('registry') || !str('contentHash') || !str('installedAt')) return undefined;
    if (!Array.isArray(m.via) || !m.via.every((v) => typeof v === 'string')) return undefined;
    if ((m.ref !== undefined && typeof m.ref !== 'string') || (m.sha !== undefined && typeof m.sha !== 'string')) return undefined;
    return m as unknown as Marker;
  } catch {
    return undefined;
  }
}

async function exists(p: string): Promise<boolean> {
  try { await lstat(p); return true; } catch { return false; }
}

/** Throws if folder exists and is not a managed folder for this skill id. */
async function checkSlot(dir: string, skill: SkillRecord): Promise<void> {
  if (!(await exists(dir))) return;
  const st = await lstat(dir);
  const marker = st.isDirectory() ? await readMarker(dir) : undefined;
  if (!marker) throw new InstallError('unmanaged-folder', `${dir} already exists and was not installed by skillseekr; refusing to touch it.`);
  if (marker.id !== skill.id) {
    throw new InstallError('name-conflict', `${dir} already holds skill "${marker.id}" (from ${marker.registry}); cannot install "${skill.id}" under the same name "${basename(dir)}".`);
  }
}

async function installInto(skill: SkillRecord, parent: string, folder: string, ctx: Ctx): Promise<string> {
  const dest = join(parent, folder);
  await checkSlot(dest, skill);
  await mkdir(parent, { recursive: true });
  const tmp = await mkdtemp(join(parent, `.tmp-${folder}-`));
  try {
    const srcRoot = resolve(skill.dir);
    for (const rel of skill.files) {
      const from = resolve(srcRoot, rel);
      const to = resolve(tmp, rel);
      if (rel === '' || rel.includes('\0') || !from.startsWith(srcRoot + sep) || !to.startsWith(tmp + sep)) {
        throw new Error(`Refusing unsafe file path in skill "${skill.id}": ${JSON.stringify(rel)}`);
      }
      if (rel === MARKER_FILE) continue;
      if (!(await lstat(from)).isFile()) throw new Error(`Skill file is not a regular file: ${rel}`);
      await mkdir(dirname(to), { recursive: true });
      await copyFile(from, to);
    }
    const marker: Marker = {
      id: skill.id, name: skill.name, registry: skill.registry, via: skill.via,
      ...(skill.ref !== undefined && { ref: skill.ref }),
      ...(skill.sha !== undefined && { sha: skill.sha }),
      // From the files actually copied, so a marker can never record a hash that doesn't match its install.
      contentHash: (await contentHash(tmp)).hash,
      installedAt: new Date(ctx.now()).toISOString(),
    };
    await writeFile(join(tmp, MARKER_FILE), JSON.stringify(marker, null, 2) + '\n');
    await checkSlot(dest, skill);
    let old: string | undefined;
    if (await exists(dest)) {
      old = await mkdtemp(join(parent, `.old-${folder}-`));
      await rm(old, { recursive: true, force: true });
      await fsHooks.rename(dest, old);
    }
    try {
      await fsHooks.rename(tmp, dest);
    } catch (e) {
      if (old) await rename(old, dest).catch(() => {});
      throw e;
    }
    if (old) await rm(old, { recursive: true, force: true }).catch(() => {});
  } catch (e) {
    await rm(tmp, { recursive: true, force: true });
    throw e;
  }
  return dest;
}

/**
 * `opts.tools` (user scope only) limits the install to those tools; by default every present tool gets it.
 * `tools` in the result lists the tools that will load the install: all of them for project scope.
 */
export async function installSkill(skill: SkillRecord, scope: Scope, ctx: Ctx, opts?: { projectDir?: string; tools?: ToolId[] }): Promise<{ dirs: string[]; tools: ToolId[] }> {
  if (skill.security.status === 'blocked') {
    throw new InstallError('blocked', `Skill "${skill.id}" is blocked and cannot be installed: ${blockedReason(skill.security)}.`);
  }
  validateName(skill.name);
  const targets: Target[] = scope === 'project'
    ? [{ dir: projectRoot(ctx, opts) }]
    : (opts?.tools ?? await presentTools(ctx)).map((tool) => ({ dir: userDir(ctx, tool), tool }));
  // Check every slot before writing to any.
  for (const t of targets) await checkSlot(join(t.dir, skill.name), skill);
  const dirs: string[] = [];
  const tools: ToolId[] = [];
  for (const t of targets) {
    dirs.push(await installInto(skill, t.dir, skill.name, ctx));
    if (t.tool) tools.push(t.tool);
  }
  // Every supported tool reads the project's .claude/skills.
  return { dirs, tools: scope === 'project' ? [...TOOL_IDS] : tools };
}

function scanTargets(ctx: Ctx, scope: Scope | undefined, opts?: { projectDir?: string }): Array<Target & { scope: Scope }> {
  const out: Array<Target & { scope: Scope }> = [];
  if (scope !== 'user') out.push({ dir: projectRoot(ctx, opts), scope: 'project' });
  if (scope !== 'project') for (const tool of TOOL_IDS) out.push({ dir: userDir(ctx, tool), tool, scope: 'user' });
  return out;
}

export async function listInstalled(ctx: Ctx, opts?: { scope?: Scope; projectDir?: string; catalog?: Catalog }): Promise<Installed[]> {
  const out: Installed[] = [];
  for (const t of scanTargets(ctx, opts?.scope, opts)) {
    let entries;
    try { entries = await readdir(t.dir, { withFileTypes: true }); } catch { continue; }
    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const e of entries) {
      if (!e.isDirectory() || e.name.startsWith('.')) continue;
      const dir = join(t.dir, e.name);
      const marker = await readMarker(dir);
      if (!marker) continue;
      let modified = true;
      let known: { hash: string; files: string[] } | undefined;
      try { known = await contentHash(dir); modified = known.hash !== marker.contentHash; } catch { /* unreadable: treat as modified */ }
      const item: Installed = { name: marker.name, scope: t.scope, dir, ...(t.tool && { tool: t.tool }), marker, modified };
      if (opts?.catalog) item.security = await securityOfInstalled(item, opts.catalog, ctx, known);
      out.push(item);
    }
  }
  return out;
}

/** Matches the marker's exact id: a skill that moved to another id is missing, never a bare-name match. */
export function statusOf(i: Installed, catalog: Catalog): InstallStatus {
  const skill = catalog.byId(i.marker.id);
  if (!skill) return 'missing-from-catalog';
  if (i.modified) return 'modified';
  if (skill.contentHash !== i.marker.contentHash) return 'outdated';
  return 'current';
}

export async function removeInstalled(name: string, scope: Scope, ctx: Ctx, opts?: { projectDir?: string }): Promise<string[]> {
  validateName(name);
  const removed: string[] = [];
  const unmanaged: string[] = [];
  for (const t of scanTargets(ctx, scope, opts)) {
    const dir = join(t.dir, name);
    if (!(await exists(dir))) continue;
    const st = await lstat(dir);
    if (st.isDirectory() && (await readMarker(dir))) {
      await rm(dir, { recursive: true, force: true });
      removed.push(dir);
    } else {
      unmanaged.push(dir);
    }
  }
  if (removed.length > 0) return removed;
  if (unmanaged.length > 0) throw new InstallError('unmanaged-folder', `${unmanaged.join(', ')} exists but was not installed by skillseekr (no ${MARKER_FILE}); refusing to remove it.`);
  throw new InstallError('not-installed', `Skill "${name}" is not installed in ${scope} scope.`);
}

/** Never throws for one item: a failed install is reported as `failed` and the loop goes on. */
export async function updateInstalled(
  catalog: Catalog, ctx: Ctx,
  opts: { name?: string; force: boolean; scope?: Scope; projectDir?: string },
): Promise<UpdateResult[]> {
  const out: UpdateResult[] = [];
  for (const i of await listInstalled(ctx, { ...opts, catalog })) {
    if (opts.name !== undefined && i.name !== opts.name && i.marker.id !== opts.name) continue;
    const base = { name: i.name, dir: i.dir };
    const status = statusOf(i, catalog);
    const skill = catalog.byId(i.marker.id);
    const own = i.security;
    const ownBlocked = (extra: string) => ({ ...base, result: 'blocked' as const, copy: true, message: `installed copy${extra} is blocked: ${blockedReason(own!)}. ${removeHint(i)}` });
    // Order: a copy missing from the catalog is still rescanned (blocked wins). Then a blocked catalog version is
    // never installed and the copy is left alone. Then a copy that stays as it is (current, or modified without
    // --force) is reported blocked if it is. A copy about to be replaced by a clean catalog version is not
    // reported: the replacement fixes it.
    if (status === 'missing-from-catalog' || !skill) {
      out.push(own?.status === 'blocked' ? ownBlocked(' (missing from the catalog)') : { ...base, result: 'missing-from-catalog' });
      continue;
    }
    if (skill.security.status === 'blocked') {
      out.push({ ...base, result: 'blocked', copy: own?.status === 'blocked', message: `catalog version is blocked: ${blockedReason(skill.security)}. The installed copy was left unchanged; ${removeHint(i)}` });
      continue;
    }
    const stays = status === 'current' || (status === 'modified' && !opts.force);
    if (stays) {
      out.push(own?.status === 'blocked' ? ownBlocked('') : { ...base, result: status === 'current' ? 'current' : 'skipped-modified' });
      continue;
    }
    try {
      await installInto(skill, dirname(i.dir), basename(i.dir), ctx);
      out.push({ ...base, result: 'updated' });
    } catch (e) {
      out.push({ ...base, result: 'failed', message: e instanceof Error ? e.message : String(e) });
    }
  }
  return out;
}
