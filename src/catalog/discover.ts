import { lstat, readdir, readFile } from 'node:fs/promises';
import { join, basename } from 'node:path';
import { parseFrontmatter } from './frontmatter.js';
import { contentHash } from './hash.js';
import { MAX_FILE_BYTES } from './limits.js';

const MAX_COMPATIBILITY = 500;

/** Optional Agent Skills frontmatter fields, kept only when they have the spec's type. */
export interface SkillFields {
  license?: string;
  compatibility?: string;
  metadata?: Record<string, string>;
  allowedTools?: string | string[];
}

export interface DiscoveredSkill {
  id: string;
  name: string;
  description: string;
  dir: string;
  files: string[];
  contentHash: string;
  warnings: string[];
  fields?: SkillFields;
}

/** The fields as top-level JSON keys (`license`, `compatibility`, `metadata`, `allowedTools`), only those present. */
export const optionalFields = (f: SkillFields | undefined): SkillFields => ({ ...f });

/** The optional spec fields of parsed frontmatter, or undefined when none is present with a usable type. */
export function skillFields(data: Record<string, unknown>): SkillFields | undefined {
  const f: SkillFields = {};
  const str = (v: unknown) => (typeof v === 'string' && v.trim() !== '' ? v : undefined);
  const license = str(data.license);
  if (license !== undefined) f.license = license;
  const compatibility = str(data.compatibility);
  if (compatibility !== undefined) f.compatibility = compatibility.slice(0, MAX_COMPATIBILITY); // spec limit; longer is a warning
  const m = data.metadata;
  if (typeof m === 'object' && m !== null && !Array.isArray(m) && Object.keys(m).length > 0 && Object.values(m).every((v) => typeof v === 'string')) {
    f.metadata = Object.fromEntries(Object.entries(m as Record<string, string>));
  }
  const t = data['allowed-tools'];
  if (typeof t === 'string' && t.trim() !== '') f.allowedTools = t;
  else if (Array.isArray(t) && t.length > 0 && t.every((v) => typeof v === 'string')) f.allowedTools = [...t] as string[];
  return Object.keys(f).length > 0 ? f : undefined;
}

const byCodeUnit = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/**
 * Finds skills under treeRoot/skillsDir: every folder below it that directly holds SKILL.md, at any depth,
 * including folders inside another skill (the outer skill's files still include them).
 * Never follows symlinks; never throws for bad input.
 */
/** A skill may sit inside at most this many other skills (a/b/c/d/e: e is inside 4). */
export const MAX_NESTED_SKILLS = 4;

export async function discoverSkills(treeRoot: string, skillsDir: string): Promise<DiscoveredSkill[]> {
  const norm = skillsDir.replace(/\\/g, '/');
  // Leading/trailing slashes are stripped (the path stays under treeRoot); drive-letter paths are refused.
  if (/^[A-Za-z]:/.test(norm)) return [];
  const parts = norm.split('/').filter((p) => p !== '' && p !== '.');
  if (parts.includes('..')) return [];

  // Every component from the tree root down must be a real directory (no symlinks).
  let root = treeRoot;
  try {
    if (!(await lstat(root)).isDirectory()) return [];
    for (const p of parts) {
      root = join(root, p);
      if (!(await lstat(root)).isDirectory()) return [];
    }
  } catch {
    return [];
  }

  const found: DiscoveredSkill[] = [];
  /** skills: how many skills hold this folder (0 above the first). */
  async function walk(abs: string, rel: string, skills: number): Promise<void> {
    let entries;
    try {
      entries = await readdir(abs, { withFileTypes: true });
    } catch {
      return; // unreadable or vanished directory: skip it, keep going
    }
    let held = skills;
    if (rel !== '' && entries.some((e) => e.isFile() && e.name === 'SKILL.md')) {
      try {
        found.push(await build(abs, rel));
      } catch {
        // unreadable SKILL.md or file vanished mid-walk: skip this skill
      }
      held++;
      // Each skill hashes and lists every file below it, so depth multiplies the work: past the limit, deeper
      // SKILL.md folders stay files of the skills that hold them (listed, hashed and scanned with them).
      if (held > MAX_NESTED_SKILLS) return;
      // keep walking: a skill folder may hold more skills, each indexed by its own path
    }
    for (const e of entries) {
      if (e.isDirectory()) await walk(join(abs, e.name), rel ? `${rel}/${e.name}` : e.name, held);
    }
  }
  await walk(root, '', 0);
  return found.sort((a, b) => byCodeUnit(a.id, b.id));
}

async function build(dir: string, id: string): Promise<DiscoveredSkill> {
  const folder = basename(dir);
  const warnings: string[] = [];
  let name = folder;
  let description = '';
  const size = (await lstat(join(dir, 'SKILL.md'))).size;
  if (size > MAX_FILE_BYTES) {
    warnings.push(`SKILL.md is larger than 1 MB (${size} bytes); frontmatter not read`);
    const { hash, files } = await contentHash(dir);
    return { id, name, description, dir, files, contentHash: hash, warnings };
  }
  const fm = parseFrontmatter(await readFile(join(dir, 'SKILL.md'), 'utf8'));
  if (!fm.ok) {
    warnings.push('missing frontmatter');
  } else {
    if (fm.lenient) warnings.push('frontmatter is not strict YAML');
    const n = typeof fm.data.name === 'string' ? fm.data.name.trim() : '';
    if (n !== '') {
      name = n;
      if (n !== folder) warnings.push(`name mismatch: frontmatter name "${n}" does not match folder "${folder}"`);
    } else {
      warnings.push(`missing name in frontmatter; using folder name "${folder}"`);
    }
  }
  if (fm.ok) {
    if (typeof fm.data.description === 'string' && fm.data.description.trim() !== '') description = fm.data.description;
    else warnings.push('missing description in frontmatter');
  }
  const fields = fm.ok ? skillFields(fm.data) : undefined;
  const { hash, files } = await contentHash(dir);
  return { id, name, description, dir, files, contentHash: hash, warnings, ...(fields && { fields }) };
}
