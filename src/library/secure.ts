import { join } from 'node:path';
import type { Ctx } from '../context.js';
import type { CatalogSkill } from '../catalog/catalog.js';
import type { DiscoveredSkill } from '../catalog/discover.js';
import { scanCacheDir } from '../paths.js';
import { evaluate, sameOrNested } from '../policy/evaluate.js';
import { scriptsPolicy, type ScriptsSource } from '../policy/scripts.js';
import type { Policy } from '../policy/types.js';
import { cachedScan } from '../scan/cache.js';
import { qualityFindings, readSkillMd } from '../scan/quality.js';
import { UNSCANNABLE_RULE, nestedTooDeep, scanSkillDir, withExecutables, type Finding } from '../scan/scan.js';
import { SIGNATURE_FILE, verifySkillDir } from '../sign/sign.js';
import type { Config, Problem, SourceEntry } from '../types.js';
import { catalogFromManifest, readProblems } from './catalog.js';
import type { Manifest } from './manifest.js';

export interface SecureDeps { scan?: typeof scanSkillDir }

const MAX_CHANGED_NAMES = 10;
const msg = (e: unknown) => (e instanceof Error ? e.message : String(e));

function signatureFinding(r: { changed: string[]; error?: string }): Finding {
  const names = r.changed.slice(0, MAX_CHANGED_NAMES).join(', ') + (r.changed.length > MAX_CHANGED_NAMES ? ` and ${r.changed.length - MAX_CHANGED_NAMES} more` : '');
  const parts = [r.error !== undefined ? `signature check failed: ${r.error}` : 'files do not match the signature'];
  if (names !== '') parts.push(`changed: ${names}`);
  return { rule: 'integrity/signature', severity: 'critical', file: SIGNATURE_FILE, line: 1, message: parts.join('; ') };
}

/**
 * The policy in force: the current local config's allow/block/trust (read fresh, so `skillseekr block` applies at
 * once) plus the honoured policy includes as of the last update. A manifest written before policy includes were
 * stored, with a policy include, gets a `policy/source-unavailable` error until the next update.
 */
/** With no manifest (no library yet), only the local config's policy and allow_scripts. */
export function policyFor(config: Pick<Config, 'path' | 'policy' | 'registries' | 'allowScripts'>, m: Pick<Manifest, 'policy' | 'includes'> = { policy: [], includes: [] }): { policy: Policy; problems: Problem[] } {
  const policy: Policy = {
    sources: [
      { source: { kind: 'local', file: config.path }, allow: config.policy.allow, block: config.policy.block },
      ...(m.policy ?? []).map((p) => ({ source: { kind: 'include' as const, name: p.name, via: p.via, file: p.file }, allow: p.allow, block: p.block })),
    ],
    trust: config.policy.trust,
    scripts: scriptsPolicy(config),
  };
  const problems: Problem[] = m.policy === undefined
    ? m.includes.filter((i) => i.policy).map((i) => ({
      level: 'error', code: 'policy/source-unavailable', registry: i.name, via: i.via,
      message: `policy include "${i.name}" was fetched by an older skillseekr that did not store its policy, so its block entries are NOT in force; run 'skillseekr update'`,
    }))
    : [];
  return { policy, problems };
}

/**
 * Scan (cached by content hash and rules version) + signature (only for a github owner the local config trusts),
 * then the block/allow verdict. Quality findings are computed alongside but never feed the verdict (P2-R20).
 * Skills are checked one at a time.
 */
export async function secureSkills(
  skills: DiscoveredSkill[], entry: SourceEntry, policy: Policy, cacheDir: string, deps: SecureDeps = {}, source?: ScriptsSource,
): Promise<CatalogSkill[]> {
  const scan = deps.scan ?? scanSkillDir;
  const keys = entry.type === 'github'
    ? policy.trust.filter((t) => t.owner.toLowerCase() === entry.owner.toLowerCase()).flatMap((t) => t.public_keys)
    : [];
  const out: CatalogSkill[] = [];
  const verified = new Set<string>(); // ids whose signature checked out
  const ids = new Set(skills.map((s) => s.id));
  // Ancestors sort before the skills nested in them, so an outer skill's signature is known before its nested ones.
  for (const s of [...skills].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))) {
    const findings: Finding[] = [];
    let quality: Finding[] = [];
    let scripts: string[] = [];
    try {
      const r = await withExecutables(await cachedScan(cacheDir, s.contentHash, () => scan(s.dir, s.files)), s.dir, s.files);
      findings.push(...r.findings);
      // How many skills of this registry hold this one: ids are paths, so its ancestors are its id's prefixes.
      let held = 0;
      for (let i = s.id.indexOf('/'); i >= 0; i = s.id.indexOf('/', i + 1)) if (ids.has(s.id.slice(0, i))) held++;
      findings.push(...nestedTooDeep(s.files, held));
      scripts = r.scripts;
      quality = await qualityFindings(s, await readSkillMd(s.dir), { http: entry.type === 'http' });
      // A nested skill with no signature of its own is covered by an outer skill whose signature checked out:
      // that signature covers every file under the outer folder, the nested ones included.
      const covered = !s.files.includes(SIGNATURE_FILE) && [...verified].some((v) => s.id.startsWith(`${v}/`));
      if (keys.length > 0 && !covered) {
        const v = await verifySkillDir(s.dir, s.files, keys);
        if (!v.ok) findings.push(signatureFinding(v));
        else verified.add(s.id);
      } else if (covered) verified.add(s.id);
    } catch (e) {
      // Fail closed for this skill only; its siblings and the registry still load. Not cached, so it is retried.
      findings.push({ rule: UNSCANNABLE_RULE, severity: 'critical', file: 'SKILL.md', line: 1, message: `scan failed: ${msg(e)}` });
      // Unknown content may hold scripts: allow_scripts must allow it too, even if an allow entry lifts the finding.
      scripts = ['(could not be scanned)'];
    }
    out.push({ ...s, security: evaluate({ ...s, ...(source && { source }) }, findings, policy, scripts), quality });
  }
  // A skill's folder ships the skills nested in it: a block entry on one (an id block already does this in evaluate;
  // a content_hash block needs it here) blocks the skills nested in it and the skills that contain it.
  for (const b of out) {
    const by = b.security!.blockedBy;
    if (b.security!.status !== 'blocked' || by?.kind !== 'deny') continue;
    for (const o of out) {
      if (o === b || o.security!.status === 'blocked' || !sameOrNested(b.id, o.id)) continue;
      const note = o.id.startsWith(`${b.id}/`) ? `inside blocked skill ${b.id}` : `contains blocked skill ${b.id}`;
      o.security = { status: 'blocked', findings: o.security!.findings, blockedBy: by, note };
    }
  }
  const order = new Map(skills.map((s, i) => [s.id, i]));
  return out.sort((a, b) => order.get(a.id)! - order.get(b.id)!);
}

/**
 * The catalog a manifest describes, with every skill scanned and judged: the only way reads and install refreshes
 * get a catalog, so no skill reaches an agent or a tool folder without a verdict. `problems` defaults to the
 * manifest's, as reads report them.
 */
export async function securedCatalog(
  ctx: Ctx, config: Pick<Config, 'path' | 'policy' | 'registries' | 'allowScripts'>, libDir: string, m: Manifest,
  problems: Problem[] = readProblems(m), deps: SecureDeps = {},
): Promise<ReturnType<typeof catalogFromManifest> & { policy: Policy; problems: Problem[] }> {
  const { policy, problems: policyProblems } = policyFor(config, m);
  const all = [...problems, ...policyProblems];
  const cacheDir = scanCacheDir(ctx);
  const skills: CatalogSkill[][] = [];
  for (const s of m.sources) {
    skills.push(await secureSkills(s.skills.map((k) => ({ ...k, dir: join(libDir, k.dir) })), s.entry, policy, cacheDir, deps, { registry: s.name, via: s.via }));
  }
  return { ...catalogFromManifest(libDir, m, all, { skills, policy, cacheDir }), policy, problems: all };
}
