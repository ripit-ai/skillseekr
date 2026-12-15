import { join } from 'node:path';
import type { Ctx } from '../context.js';
import { blockedReason, type Catalog } from '../catalog/catalog.js';
import { contentHash } from '../catalog/hash.js';
import { evaluate, type Security } from '../policy/evaluate.js';
import { cachedScan } from '../scan/cache.js';
import { nestedSkillDirs, nestedTooDeep, scanSkillDir, UNSCANNABLE_RULE, withExecutables, type Finding } from '../scan/scan.js';
import type { Installed } from './installer.js';

/**
 * Verdict for an installed copy: scans what is on disk now (cached by its actual content hash), then evaluates with
 * the catalog's policy under the marker's id. No signature check. Never throws: a failure is a blocked verdict.
 */
export async function securityOfInstalled(i: Installed, catalog: Catalog, _ctx: Ctx, known?: { hash: string; files: string[] }): Promise<Security> {
  const id = i.marker.id;
  try {
    const { hash, files } = known ?? await contentHash(i.dir);
    const scan = () => scanSkillDir(i.dir, files);
    // Quality findings are not security findings (P2-R20); installed copies get the scan only.
    const r = await withExecutables(catalog.cacheDir !== undefined ? await cachedScan(catalog.cacheDir, hash, scan) : await scan(), i.dir, files);
    const nested = nestedSkillDirs(files);
    const findings: Finding[] = [...r.findings, ...nestedTooDeep(files, 0)];
    // allow_scripts is matched through the registry the copy came from (its marker's name and via); a registry no
    // longer in the local config gets only the top-level value.
    const own = evaluate({ id, contentHash: hash, source: { registry: i.marker.registry, via: i.marker.via } }, findings, catalog.policy, r.scripts);
    if (own.status === 'blocked') return own;
    // The copy ships the skills nested in it: a content_hash block on one blocks the copy (as the catalog does).
    for (const { dir: sub } of nested) {
      const inner = evaluate({ id: `${id}/${sub}`, contentHash: (await contentHash(join(i.dir, sub))).hash }, [], catalog.policy);
      if (inner.blockedBy?.kind === 'deny') return { status: 'blocked', findings, blockedBy: inner.blockedBy, note: `contains blocked skill ${id}/${sub}` };
    }
    return own;
  } catch (e) {
    const finding: Finding = { rule: UNSCANNABLE_RULE, severity: 'critical', file: 'SKILL.md', line: 1, message: `scan failed: ${e instanceof Error ? e.message : String(e)}` };
    return { status: 'blocked', findings: [finding], blockedBy: { kind: 'scan', rules: [UNSCANNABLE_RULE] } };
  }
}

/** `blockedReason` plus how to get rid of a blocked installed copy. */
export function removeHint(i: Installed): string {
  return `remove it with: skillseekr remove ${i.name}${i.scope === 'user' ? ' --user' : ''}`;
}
