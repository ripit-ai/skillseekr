import type { Finding } from '../scan/scan.js';
import type { AllowEntry, BlockEntry, Policy, PolicySource } from './types.js';
import type { SourceEntry } from '../types.js';
import { NO_SCRIPTS, scriptsAllowed } from './scripts.js';

export type SecurityStatus = 'clean' | 'warned' | 'allowed' | 'blocked';
export interface Security {
  status: SecurityStatus;
  findings: Finding[]; // scan + integrity (P2-R20: quality findings are kept apart, on SkillRecord.quality)
  blockedBy?: { kind: 'scan'; rules: string[] } | { kind: 'deny'; entry: BlockEntry; source: PolicySource } | { kind: 'scripts'; files: string[] };
  allowedBy?: { label: string /* 'user' | include name */; rules: string[]; added: string; reason: string };
  note?: string; // e.g. why a present allow entry didn't apply
}

export const CLEAN: Security = Object.freeze({ status: 'clean', findings: Object.freeze([]) as unknown as Finding[] });

/** True when a and b are the same id, or one is a skill folder nested inside the other (`a` and `a/ex/b`). */
export const sameOrNested = (a: string, b: string): boolean => a === b || b.startsWith(`${a}/`) || a.startsWith(`${b}/`);

/**
 * Pure: turns findings, the block/allow policy and the skill's script files (allow_scripts) into its Security verdict.
 * Order: a block entry, then critical scan findings not covered by an allow entry, then scripts not allowed. An id block also covers the skills
 * nested inside that id and the skills that contain it, since a skill's folder ships every skill nested in it.
 */
export function evaluate(skill: { id: string; contentHash: string; entry?: SourceEntry }, findings: Finding[], policy: Policy, scripts: string[] = []): Security {
  const v = scanVerdict(skill, findings, policy);
  if (v.status === 'blocked' || scripts.length === 0 || scriptsAllowed(policy.scripts ?? NO_SCRIPTS, skill.entry, skill.id)) return v;
  return { status: 'blocked', findings, blockedBy: { kind: 'scripts', files: scripts.slice(0, MAX_SCRIPT_FILES) } };
}

/** Files named in a scripts block (the reason stays short). */
const MAX_SCRIPT_FILES = 5;

/** The verdict from block entries, then scan findings and allow entries; scripts are judged after it. */
function scanVerdict(skill: { id: string; contentHash: string }, findings: Finding[], policy: Policy): Security {
  for (const s of policy.sources) {
    for (const entry of s.block) {
      if (('id' in entry && sameOrNested(entry.id, skill.id)) || ('content_hash' in entry && entry.content_hash === skill.contentHash)) {
        return { status: 'blocked', findings, blockedBy: { kind: 'deny', entry, source: s.source } };
      }
    }
  }

  const crit = [...new Set(findings.filter((f) => f.severity === 'critical').map((f) => f.rule))];
  if (crit.length === 0) return findings.length > 0 ? { status: 'warned', findings } : { status: 'clean', findings };

  let note: string | undefined;
  for (const s of policy.sources) {
    const entry: AllowEntry | undefined = Object.hasOwn(s.allow, skill.id) ? s.allow[skill.id] : undefined;
    if (!entry) continue;
    if (entry.content_hash !== skill.contentHash) { note ??= 'content changed since allowed'; continue; }
    const missing = crit.filter((r) => !entry.rules.includes(r));
    if (missing.length > 0) { note ??= `allow entry does not cover ${missing.join(', ')}`; continue; }
    const label = s.source.kind === 'local' ? 'user' : s.source.name;
    return { status: 'allowed', findings, allowedBy: { label, rules: [...entry.rules], added: entry.added, reason: entry.reason } };
  }

  const out: Security = { status: 'blocked', findings, blockedBy: { kind: 'scan', rules: crit } };
  if (note !== undefined) out.note = note;
  return out;
}
