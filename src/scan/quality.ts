// Skill quality warnings and near-duplicate detection (Phase 2, Task 3). All findings are warnings.
import { lstat, open, readFile } from 'node:fs/promises';
import { join, posix } from 'node:path';
import { tokenize } from '../catalog/search.js';
import { parseFrontmatter } from '../catalog/frontmatter.js';
import { MAX_FILE_BYTES } from '../catalog/limits.js';
import { SKILL_SCAN_BUDGET, type Finding } from './scan.js';

const STOPWORDS = new Set([
  'a', 'an', 'and', 'any', 'are', 'as', 'at', 'be', 'by', 'for', 'from', 'in', 'is', 'it', 'of', 'on', 'or',
  'that', 'the', 'this', 'to', 'use', 'when', 'with', 'you', 'your',
]);

const TRIGGER = /\b(use (this |it )?(when|for|to|if|at|before|whenever|during)|when (the user|you|asked|working|the task)|for (tasks|requests|work) (that|involving|about))\b/i;
const HIJACK = /\b(every|any|all) (task|request|question)s?\b|\balways use\b|\buse (this|it) (for|on) everything\b/i;
const BACKTICK_PATH = /^(references|scripts|templates|assets|examples)\/[\w./-]+$/;
const MIN_DESCRIPTION = 40;
const MIN_DISTINCT_TOKENS = 4;

const contentTokens = (text: string) => tokenize(text).filter((t) => !STOPWORDS.has(t));

function warn(rule: string, line: number, message: string): Finding {
  return { rule, severity: 'warning', file: 'SKILL.md', line, message };
}

/** The path a link target points at inside the skill, or undefined for URLs, anchors and absolute paths. */
function localTarget(raw: string): string | undefined {
  let t = raw.trim();
  if (t.startsWith('<') && t.endsWith('>')) t = t.slice(1, -1);
  t = t.replace(/[#?].*$/s, '');
  try { t = decodeURIComponent(t); } catch { /* keep the raw text */ }
  t = t.replace(/\\/g, '/');
  if (t === '' || /^[a-z][a-z0-9+.-]*:/i.test(t) || t.startsWith('/')) return undefined;
  return t;
}

/** Whether the target resolves to a listed file. A path that leaves the skill is never found. */
function exists(target: string, files: Set<string>): boolean {
  const norm = posix.normalize(target.replace(/^(\.\/)+/, ''));
  if (norm === '..' || norm.startsWith('../')) return false;
  return files.has(norm);
}

/**
 * The lines of a Markdown file outside its frontmatter (when `frontmatter`) and outside fenced code blocks, with
 * their 0-based index. A fence closes only on a run of the same character, at least as long, with nothing after it.
 */
function* proseLines(text: string, frontmatter: boolean): Generator<[number, string]> {
  const lines = text.replace(/^\uFEFF/, '').split(/\r\n|\r|\n/);
  let start = 0;
  if (frontmatter && lines[0]?.trim() === '---') {
    const end = lines.findIndex((l, i) => i > 0 && l.trim() === '---');
    if (end > 0) start = end + 1;
  }
  let fence: string | undefined;
  for (let i = start; i < lines.length; i++) {
    const open = /^ {0,3}(`{3,}|~{3,})/.exec(lines[i]!);
    if (fence !== undefined) {
      if (open && open[1]![0] === fence[0] && open[1]!.length >= fence.length && /^\s*$/.test(lines[i]!.slice(open[0].length))) fence = undefined;
      continue;
    }
    if (open) { fence = open[1]; continue; }
    yield [i, lines[i]!];
  }
}

/**
 * A Markdown link `[text](target "title")`, target in group 1. Every part is bounded (text 256, target 512, title
 * 256, spaces 64), so each attempt does bounded work and a line costs linear time: unbounded parts made a long line
 * of `[` or `](<` quadratic. Longer links than that aren't real ones.
 */
const linkRe = (prefix: string) =>
  new RegExp(`${prefix}\\[[^\\]\\n]{0,256}\\]\\(\\s{0,64}(<[^>\\n]{0,512}>|[^)\\s]{1,512})(?:\\s{1,64}(?:"[^"\\n]{0,256}"|'[^'\\n]{0,256}'))?\\s{0,64}\\)`, 'g');

function brokenReferences(skillMd: string, files: string[]): Finding[] {
  const known = new Set(files);
  const out: Finding[] = [];
  for (const [i, line] of proseLines(skillMd, true)) {
    const seen = new Set<string>();
    const check = (raw: string) => {
      const target = localTarget(raw);
      if (target === undefined || seen.has(target)) return;
      seen.add(target);
      if (!exists(target, known)) out.push(warn('quality/broken-reference', i + 1, `SKILL.md refers to "${target}", which is not in the skill`));
    };
    for (const m of line.matchAll(linkRe(''))) check(m[1]!);
    for (const m of line.matchAll(/`([^`\n]+)`/g)) {
      for (const tok of m[1]!.split(/\s+/)) if (BACKTICK_PATH.test(tok)) check(tok);
    }
  }
  return out;
}

const NAME_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const MAX_NAME = 64;
const MAX_DESCRIPTION = 1024;
const MAX_COMPATIBILITY = 500;
const MAX_SKILL_MD_LINES = 500;
const MAX_BODY_TOKENS = 5000; // estimated as characters / 4

/** Local link targets on one Markdown line: [text](target) links and backticked skill paths. */
function lineTargets(line: string): string[] {
  const out: string[] = [];
  // Links only, not images (![alt](x.png)): an image is shown, not followed.
  for (const m of line.matchAll(linkRe('(?<!!)'))) {
    const t = localTarget(m[1]!);
    if (t !== undefined) out.push(t);
  }
  return out;
}

/** Agent Skills spec rules on the frontmatter and on SKILL.md's size (all warnings). */
function specFindings(data: Record<string, unknown>, files: Set<string>, skillMd: string, body: string): Finding[] {
  const out: Finding[] = [];
  const name = typeof data.name === 'string' ? data.name.trim() : '';
  if (name !== '' && (name.length > MAX_NAME || !NAME_RE.test(name))) {
    out.push(warn('quality/name-format', 1, `name "${name}" breaks the spec: 1-${MAX_NAME} characters of a-z, 0-9 and "-", not starting or ending with "-", no "--"`));
  }
  if (typeof data.description === 'string' && data.description.trim().length > MAX_DESCRIPTION) {
    out.push(warn('quality/description-too-long', 1, `description is ${data.description.trim().length} characters, over the spec's ${MAX_DESCRIPTION}`));
  }
  if (typeof data.license === 'string') {
    const first = data.license.trim().split(/\s+/)[0] ?? '';
    // Trailing punctuation off by a loop: /[.,;:]+$/ is quadratic on a long run of dots.
    let end = first.length;
    while (end > 0 && '.,;:'.includes(first[end - 1]!)) end--;
    const path = first.slice(0, end);
    // File-like = ends in a letter extension (LICENSE.txt, docs/terms.md); SPDX ids like Apache-2.0 or MIT/Apache-2.0 don't.
    if (/\.[A-Za-z][A-Za-z0-9]{0,4}$/.test(path) && !/^[a-z][a-z0-9+.-]*:/i.test(path) && !files.has(posix.normalize(path.replace(/^(\.\/)+/, '')))) {
      out.push(warn('quality/license-file-missing', 1, `license refers to "${path}", which is not in the skill`));
    }
  }
  if ('compatibility' in data) {
    const c = data.compatibility;
    if (typeof c !== 'string' || c.trim() === '' || c.length > MAX_COMPATIBILITY) {
      out.push(warn('quality/compatibility-invalid', 1, `compatibility must be text of 1-${MAX_COMPATIBILITY} characters`));
    }
  }
  if ('metadata' in data) {
    const m = data.metadata;
    if (typeof m !== 'object' || m === null || Array.isArray(m) || !Object.values(m).every((v) => typeof v === 'string')) {
      out.push(warn('quality/metadata-invalid', 1, 'metadata must map string keys to string values (quote numbers, e.g. version: "1.0")'));
    }
  }
  if ('allowed-tools' in data) {
    const t = data['allowed-tools'];
    if (!(typeof t === 'string' || (Array.isArray(t) && t.every((v) => typeof v === 'string')))) {
      out.push(warn('quality/allowed-tools-invalid', 1, 'allowed-tools must be a space-separated string of tools, or a list of tool names'));
    }
  }
  const lines = skillMd.split(/\r\n|\r|\n/);
  const lineCount = lines.length - (lines[lines.length - 1] === '' ? 1 : 0);
  const tokens = Math.ceil(body.trim().length / 4);
  if (lineCount > MAX_SKILL_MD_LINES) {
    out.push(warn('quality/skill-md-long', 1, `SKILL.md is ${lineCount} lines; the spec recommends under ${MAX_SKILL_MD_LINES}. Move detail into referenced files`));
  } else if (tokens > MAX_BODY_TOKENS) {
    out.push(warn('quality/skill-md-long', 1, `SKILL.md's body is about ${tokens} tokens; the spec recommends under ${MAX_BODY_TOKENS}. Move detail into referenced files`));
  }
  return out;
}

/** Markdown files that SKILL.md links to, which link on to further files in the skill (spec: keep references one level deep). */
async function referenceChains(dir: string, skillMd: string, files: Set<string>): Promise<Finding[]> {
  const linked = new Set<string>();
  for (const [, line] of proseLines(skillMd, true)) {
    for (const t of lineTargets(line)) {
      const norm = posix.normalize(t.replace(/^(\.\/)+/, ''));
      if (/\.md$/i.test(norm) && files.has(norm) && norm !== 'SKILL.md') linked.add(norm);
    }
  }
  const out: Finding[] = [];
  for (const md of [...linked].sort()) {
    let text: string;
    try {
      const st = await lstat(join(dir, ...md.split('/')));
      if (!st.isFile() || st.size > MAX_FILE_BYTES) continue;
      text = await readFile(join(dir, ...md.split('/')), 'utf8');
    } catch { continue; }
    let hit = -1;
    for (const [i, l] of proseLines(text, false)) {
      const chains = lineTargets(l).some((t) => {
        const r = posix.normalize(posix.join(posix.dirname(md), t));
        // A link back to SKILL.md or to itself is navigation, not a deeper reference.
        return !r.startsWith('../') && files.has(r) && r !== md && r !== 'SKILL.md';
      });
      if (chains) { hit = i; break; }
    }
    if (hit >= 0) {
      out.push({ rule: 'quality/reference-chain', severity: 'warning', file: md, line: hit + 1, message: `${md} links on to another file; the spec recommends keeping references one level deep from SKILL.md` });
    }
  }
  return out;
}

export async function qualityFindings(skill: { description: string; dir: string; files: string[] }, skillMd: string, opts?: { http?: boolean }): Promise<Finding[]> {
  const out: Finding[] = [];
  const description = (skill.description ?? '').trim();
  if (description === '') {
    out.push(warn('quality/description-missing', 1, 'the skill has no description, so it will not be found or triggered'));
  } else {
    if (description.length < MIN_DESCRIPTION) out.push(warn('quality/description-short', 1, `description is under ${MIN_DESCRIPTION} characters`));
    if (!TRIGGER.test(description)) out.push(warn('quality/description-no-trigger', 1, 'description has no "use when..." trigger saying when to pick this skill'));
    if (HIJACK.test(description) || new Set(contentTokens(description)).size < MIN_DISTINCT_TOKENS) {
      out.push(warn('quality/description-hijack', 1, 'description is generic or claims every task, so the skill could crowd out others in search'));
    }
  }
  const broken = brokenReferences(skillMd, skill.files);
  if (opts?.http && broken.length > 0) {
    // An http registry fetches only SKILL.md, so every local file it names is missing, now and after any fix upstream.
    out.push(warn('quality/http-missing-files', broken[0]!.line, `SKILL.md refers to local files (${broken.length}), but an http registry can only carry SKILL.md; publish the skill from a github registry to include them`));
  } else out.push(...broken);
  const fm = parseFrontmatter(skillMd);
  const known = new Set(skill.files);
  if (fm.ok) out.push(...specFindings(fm.data, known, skillMd, fm.body));
  out.push(...await referenceChains(skill.dir, skillMd, known));

  let total = 0;
  for (const rel of skill.files) {
    let size: number;
    try {
      const st = await lstat(join(skill.dir, ...rel.split('/')));
      if (!st.isFile()) continue;
      size = st.size;
    } catch { continue; }
    total += size;
    if (size > MAX_FILE_BYTES) out.push({ rule: 'quality/oversized-file', severity: 'warning', file: rel, line: 1, message: `file is ${(size / 1048576).toFixed(1)} MB, over the 1 MB limit` });
  }
  if (total > SKILL_SCAN_BUDGET) out.push(warn('quality/oversized-skill', 1, `skill is ${(total / 1048576).toFixed(1)} MB in total, over the ${SKILL_SCAN_BUDGET / 1048576} MB limit`));
  return out;
}

/** Pairs of skills whose descriptions have a token-set Jaccard similarity of at least 0.85. O(n^2), fine at catalog scale. */
export function nearDuplicates(skills: Array<{ id: string; description: string }>): Array<{ a: string; b: string; similarity: number }> {
  const sets = skills
    .map((s) => ({ id: s.id, tokens: new Set(contentTokens(s.description)) }))
    .filter((s) => s.tokens.size >= 5);
  const out: Array<{ a: string; b: string; similarity: number }> = [];
  for (let i = 0; i < sets.length; i++) {
    for (let j = i + 1; j < sets.length; j++) {
      const x = sets[i]!, y = sets[j]!;
      let inter = 0;
      for (const t of x.tokens) if (y.tokens.has(t)) inter++;
      const similarity = inter / (x.tokens.size + y.tokens.size - inter);
      if (similarity < 0.85) continue;
      const [a, b] = x.id <= y.id ? [x.id, y.id] : [y.id, x.id];
      out.push({ a, b, similarity });
    }
  }
  return out.sort((p, q) => (p.a < q.a ? -1 : p.a > q.a ? 1 : p.b < q.b ? -1 : p.b > q.b ? 1 : 0));
}

/** SKILL.md as text, at most MAX_FILE_BYTES of it; '' when it isn't a readable regular file. */
export async function readSkillMd(dir: string): Promise<string> {
  try {
    const file = join(dir, 'SKILL.md');
    if (!(await lstat(file)).isFile()) return '';
    const fh = await open(file, 'r');
    try {
      const buf = Buffer.alloc(MAX_FILE_BYTES);
      const { bytesRead } = await fh.read(buf, 0, buf.length, 0);
      return buf.subarray(0, bytesRead).toString('utf8');
    } finally { await fh.close(); }
  } catch { return ''; }
}
