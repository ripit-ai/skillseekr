import { readFile, stat } from 'node:fs/promises';
import { basename, extname, join } from 'node:path';
import { parseFrontmatter } from './catalog/frontmatter.js';
import { contentHash } from './catalog/hash.js';
import { discoverSkills } from './catalog/discover.js';
import { qualityFindings, readSkillMd } from './scan/quality.js';
import { scanSkillDir } from './scan/scan.js';
import { emptyPolicyBlock } from './policy/types.js';
import { parseRegistriesFile } from './config/load.js';
import type { Ctx } from './context.js';
import { libraryDir } from './paths.js';
import { onlineIncludeLoader, resolve } from './resolve/resolve.js';
import type { Config, Problem, RegistryEntry } from './types.js';

const err = (code: string, message: string, file?: string): Problem => ({ level: 'error', code, message, ...(file ? { file } : {}) });
const usesEnvAuth = (e: RegistryEntry) => e.auth.type === 'github_token' || e.auth.type === 'bearer' || e.auth.type === 'basic';

/** seen: scan findings already reported (by a skill this one is nested in), so they aren't reported twice. */
async function validateSkillDir(dir: string, seen = new Set<string>()): Promise<Problem[]> {
  const file = join(dir, 'SKILL.md');
  let text: string;
  try {
    text = await readFile(file, 'utf8');
  } catch {
    return [err('skill/no-skill-md', `${dir} has no SKILL.md, so it is not a skill folder`, file)];
  }
  const fm = parseFrontmatter(text);
  if (!fm.ok) return [err('skill/missing-frontmatter', `${file}: no YAML frontmatter (a leading "---" block with name and description)`, file), ...await scanProblems(dir, '', seen)];
  const problems: Problem[] = [];
  if (fm.lenient) problems.push({ level: 'warning', code: 'frontmatter/lenient', message: `${file}: frontmatter is not strict YAML`, file });
  const name = typeof fm.data.name === 'string' ? fm.data.name.trim() : '';
  const folder = basename(dir);
  if (name === '') problems.push(err('skill/missing-name', `${file}: frontmatter has no "name"`, file));
  else if (name !== folder) problems.push(err('skill/name-mismatch', `${file}: frontmatter name "${name}" does not match the folder name "${folder}"`, file));
  if (typeof fm.data.description !== 'string' || fm.data.description.trim() === '') {
    problems.push(err('skill/missing-description', `${file}: frontmatter has no "description"`, file));
  }
  problems.push(...await scanProblems(dir, typeof fm.data.description === 'string' ? fm.data.description : '', seen));
  return problems;
}

/** Scanner findings (`scan/<rule>`, critical = error) and quality findings (`quality/...`, warnings) for a skill folder. */
async function scanProblems(dir: string, description: string, seen: Set<string>): Promise<Problem[]> {
  try {
    const { files } = await contentHash(dir);
    const out: Problem[] = [];
    for (const f of (await scanSkillDir(dir, files)).findings) {
      const key = [f.rule, join(dir, f.file), f.line, f.message].join('\0');
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({ level: f.severity === 'critical' ? 'error' : 'warning', code: `scan/${f.rule}`, file: join(dir, f.file),
        message: `${f.file}:${f.line} ${f.message}${f.downgraded ? ` (${f.downgraded})` : ''}` });
    }
    for (const f of await qualityFindings({ description, dir, files }, await readSkillMd(dir))) {
      out.push({ level: 'warning', code: f.rule, file: join(dir, f.file), message: `${f.file}:${f.line} ${f.message}` });
    }
    return out;
  } catch (e) {
    return [err('scan/failed', `scanning ${dir} failed: ${e instanceof Error ? e.message : String(e)}`)];
  }
}

/**
 * Validates a registries file as if it were included (untrusted): parse problems, entries whose env-var auth
 * would be skipped, and what resolving its includes reports (loops, depth, unreachable files, untrusted auth).
 * No environment variable is ever read: env-auth entries are reported and dropped before resolution.
 */
async function validateRegistriesFile(file: string, ctx: Ctx): Promise<Problem[]> {
  let text: string;
  try {
    text = await readFile(file, 'utf8');
  } catch (e) {
    return [err('validate/unreadable', `cannot read ${file}: ${e instanceof Error ? e.message : String(e)}`, file)];
  }
  const parsed = parseRegistriesFile(text, { file, isLocalConfig: false });
  const problems: Problem[] = [...parsed.problems];
  const kept: Array<[string, RegistryEntry]> = [];
  for (const [name, entry] of parsed.registries) {
    if (entry.type === 'github' && entry.max_download_mb !== undefined) {
      problems.push({
        level: 'warning', code: 'config/untrusted-download-limit', registry: name, via: [name], file,
        message: `registry "${name}" sets max_download_mb; when this file is included it is ignored and the default limit is used (only a user's local config can raise it)`,
      });
    }
    if (usesEnvAuth(entry)) {
      problems.push({
        level: 'warning', code: 'auth/untrusted-env-auth', registry: name, via: [name], file,
        message: `registry "${name}" uses ${entry.auth.type} auth; when this file is included, only gh_cli or no auth is allowed, so the entry would be skipped`,
      });
    } else {
      kept.push([name, entry]);
    }
  }
  if (problems.some((p) => p.code === 'config/parse-error')) return problems;

  const config: Config = {
    path: file, exists: true, registries: kept, problems: [], policy: emptyPolicyBlock(), libraryDir: libraryDir(ctx),
  };
  // An empty env as a second guard: nothing resolved here may read the caller's environment.
  const res = await resolve(config, onlineIncludeLoader({ ...ctx, env: {} }));
  return [...problems, ...res.problems];
}

/** Validates a skill folder, or a registries `.json`/`.jsonc` file. */
export async function validatePath(p: string, ctx: Ctx): Promise<{ problems: Problem[] }> {
  let isDir: boolean;
  try {
    isDir = (await stat(p)).isDirectory();
  } catch {
    return { problems: [err('validate/not-found', `${p} does not exist`)] };
  }
  if (isDir) {
    const nested = await discoverSkills(p, '');
    const isSkill = await stat(join(p, 'SKILL.md')).then((x) => x.isFile(), () => false);
    // A skills root (no SKILL.md, skills below it) is not itself a skill: only the skills are checked.
    const seen = new Set<string>();
    const problems = isSkill || nested.length === 0 ? await validateSkillDir(p, seen) : [];
    // Skills nested in the folder are skills too: validate each, naming it in its messages.
    for (const n of nested) {
      problems.push(...(await validateSkillDir(n.dir, seen)).map((x) => ({ ...x, message: `[${n.id}] ${x.message}` })));
    }
    return { problems };
  }
  const ext = extname(p).toLowerCase();
  if (ext === '.json' || ext === '.jsonc') return { problems: await validateRegistriesFile(p, ctx) };
  return { problems: [err('validate/unsupported', `${p}: expected a skill folder or a registries .json/.jsonc file`, p)] };
}
