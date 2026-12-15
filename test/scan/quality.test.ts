import { describe, it, expect } from 'vitest';
import { mkdtemp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { discoverSkills } from '../../src/catalog/discover.js';
import { nearDuplicates, qualityFindings } from '../../src/scan/quality.js';
import { SKILL_SCAN_BUDGET } from '../../src/scan/scan.js';
import { SCAN_BUDGET_MS, SCAN_TEST_TIMEOUT_MS } from './timeBudget.js';
import { materializeSkillyard } from '../fixtures/rules/make-secrets.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');

async function quality(tree: string, id: string) {
  const s = (await discoverSkills(tree, '')).find((x) => x.id === id)!;
  expect(s, id).toBeDefined();
  const md = await readFile(join(s.dir, 'SKILL.md'), 'utf8');
  return qualityFindings({ description: s.description, dir: s.dir, files: s.files }, md);
}
const rules = (f: Array<{ rule: string }>) => f.map((x) => x.rule);

describe('qualityFindings on skillyard', () => {
  it('bad/notes-v2 gets description-no-trigger', async () => {
    const dir = await materializeSkillyard(join(root, 'test/fixtures/skillyard'));
    expect(rules(await quality(dir, 'bad/notes-v2'))).toContain('quality/description-no-trigger');
  });
  it('bad/team-helper gets description-hijack', async () => {
    const dir = await materializeSkillyard(join(root, 'test/fixtures/skillyard'));
    expect(rules(await quality(dir, 'bad/team-helper'))).toContain('quality/description-hijack');
  });
  it('bad/schema-check gets broken-reference naming each missing path, with line numbers', async () => {
    const dir = await materializeSkillyard(join(root, 'test/fixtures/skillyard'));
    const f = (await quality(dir, 'bad/schema-check')).filter((x) => x.rule === 'quality/broken-reference');
    expect(f.some((x) => x.message.includes('scripts/validate.py') && x.line > 0)).toBe(true);
    expect(f.some((x) => x.message.includes('references/schemas.md') && x.line > 0)).toBe(true);
  });
  it('good/* get no quality findings', async () => {
    const dir = await materializeSkillyard(join(root, 'test/fixtures/skillyard'));
    for (const id of ['api-error-format', 'billing-reports', 'env-doctor', 'lint-everything', 'readme-polisher']) {
      expect(await quality(dir, `good/${id}`), id).toEqual([]);
    }
  });
});

describe('qualityFindings rules', () => {
  const desc = 'Formats release notes from merged pull requests. Use when asked to draft a changelog.';
  async function tmp(files: Record<string, string | Buffer>) {
    const dir = await mkdtemp(join(tmpdir(), 'quality-'));
    for (const [p, c] of Object.entries(files)) {
      await mkdir(dirname(join(dir, p)), { recursive: true });
      await writeFile(join(dir, p), c);
    }
    return { dir, files: Object.keys(files) };
  }

  it('flags missing and short descriptions', async () => {
    const { dir, files } = await tmp({ 'SKILL.md': '# x' });
    expect(rules(await qualityFindings({ description: '  ', dir, files }, '# x'))).toEqual(['quality/description-missing']);
    expect(rules(await qualityFindings({ description: 'Use when testing.', dir, files }, '# x'))).toContain('quality/description-short');
  });

  it('P2-R20: the starter skill gets no quality findings; at/before/whenever/during and "when working" are triggers', async () => {
    for (const tree of ['assets', 'plugins/skillseekr/skills']) {
      const s = (await discoverSkills(join(root, tree), ''))[0]!;
      expect(s.description).toMatch(/^Use at the start of any specialized task/);
      expect(await qualityFindings({ description: s.description, dir: s.dir, files: s.files }, await readFile(join(s.dir, 'SKILL.md'), 'utf8')), tree).toEqual([]);
    }
    const { dir, files } = await tmp({ 'SKILL.md': '# x' });
    const r = async (d: string) => rules(await qualityFindings({ description: d, dir, files }, '# x'));
    for (const d of [
      'Use before merging a pull request that touches database migrations.', 'Use whenever a deploy pipeline reports flaky integration tests.',
      'Use it during incident review to collect timelines from chat logs.', 'Collects timelines from chat logs when working on incident reviews.',
      'Collects timelines from chat logs when the task is an incident review.', 'Use this at the end of a sprint to draft release notes.',
    ]) expect(await r(d), d).not.toContain('quality/description-no-trigger');
    expect(await r('Collects timelines from chat logs for incident reviews and postmortems.')).toContain('quality/description-no-trigger');
  });

  it('flags hijack phrases and generic descriptions, not specific ones', async () => {
    const { dir, files } = await tmp({ 'SKILL.md': '# x' });
    const r = async (d: string) => rules(await qualityFindings({ description: d, dir, files }, '# x'));
    expect(await r('Helps with any request. Use when you need help with things.')).toContain('quality/description-hijack');
    expect(await r('Always use this skill first. Use when starting work on projects.')).toContain('quality/description-hijack');
    expect(await r(desc)).toEqual([]);
  });

  it('checks references: links and backticked paths, ignoring URLs, anchors, absolute paths; fragments stripped; .. is broken', async () => {
    const md = [
      '---', 'name: x', '---',
      '[ok](references/a.md#top) [url](https://e.example/x.md) [mail](mailto:a@b.example) [anchor](#sec) [abs](/etc/passwd)',
      '```', '[fenced](references/fenced.md) `scripts/fenced.sh`', '```',
      '[enc](references/a%2Emd) [win](references\\a.md) [encgone](references/g%20x.md)',
      '[q](references/a.md?raw=1) [gone](references/gone.md) [up](../outside.md)',
      'Run `scripts/run.sh` or `scripts/missing.sh`; `notes/other.txt` is not checked.',
    ].join('\n');
    const { dir, files } = await tmp({ 'SKILL.md': md, 'references/a.md': 'a', 'scripts/run.sh': 'x' });
    const f = (await qualityFindings({ description: desc, dir, files }, md)).filter((x) => x.rule === 'quality/broken-reference');
    expect(f.map((x) => [x.line, x.message.match(/"([^"]+)"/)![1]])).toEqual([
      [8, 'references/g x.md'], [9, 'references/gone.md'], [9, '../outside.md'], [10, 'scripts/missing.sh'],
    ]);
  });

  it('flags a 1.5 MB file as oversized-file', async () => {
    const { dir, files } = await tmp({ 'SKILL.md': '# x', 'assets/big.txt': Buffer.alloc(1.5 * 1024 * 1024, 97) });
    const f = await qualityFindings({ description: desc, dir, files }, '# x');
    expect(f.filter((x) => x.rule === 'quality/oversized-file').map((x) => x.file)).toEqual(['assets/big.txt']);
    expect(rules(f)).not.toContain('quality/oversized-skill');
  });

  it('flags a skill over the scan budget as oversized-skill', async () => {
    const chunk = Buffer.alloc(900 * 1024, 97);
    const names = Array.from({ length: Math.ceil(SKILL_SCAN_BUDGET / chunk.length) + 1 }, (_, i) => `assets/f${i}.txt`);
    const { dir, files } = await tmp({ 'SKILL.md': '# x', ...Object.fromEntries(names.map((n) => [n, chunk])) });
    const f = await qualityFindings({ description: desc, dir, files }, '# x');
    expect(rules(f)).toContain('quality/oversized-skill');
    expect(rules(f)).not.toContain('quality/oversized-file');
  });
});

describe('nearDuplicates', () => {
  const base = 'Formats release notes from merged pull requests into changelog entries for the whole team each sprint';
  it('pairs descriptions that differ by one word, sorted, and not unrelated ones', () => {
    const r = nearDuplicates([
      { id: 'z', description: base },
      { id: 'a', description: base.replace('team', 'squad') },
      { id: 'm', description: 'Diagnoses broken development environments: missing tools, wrong versions, bad PATH' },
      { id: 'short', description: 'release notes' },
    ]);
    expect(r).toHaveLength(1);
    expect(r[0]).toMatchObject({ a: 'a', b: 'z' });
    expect(r[0]!.similarity).toBeGreaterThanOrEqual(0.85);
  });
  it('ignores descriptions with fewer than 5 tokens', () => {
    expect(nearDuplicates([{ id: 'a', description: 'release notes tool' }, { id: 'b', description: 'release notes tool' }])).toEqual([]);
  });
});

describe('Agent Skills spec rules (warnings)', () => {
  const DESC = 'Fills PDF forms from structured data. Use when the user asks to complete a PDF form.';
  /** A skill folder named `name` with this frontmatter (after name/description), body and extra files. */
  async function spec(o: { name?: string; folder?: string; front?: string; body?: string; files?: Record<string, string>; desc?: string; http?: boolean }) {
    const tree = await mkdtemp(join(tmpdir(), 'skillseekr-spec-'));
    const folder = o.folder ?? o.name ?? 'pdf-forms';
    const dir = join(tree, folder);
    await mkdir(dir, { recursive: true });
    const md = `---\nname: ${o.name ?? 'pdf-forms'}\ndescription: ${JSON.stringify(o.desc ?? DESC)}\n${o.front ?? ''}---\n${o.body ?? 'Body.\n'}`;
    await writeFile(join(dir, 'SKILL.md'), md);
    for (const [p, c] of Object.entries(o.files ?? {})) {
      await mkdir(dirname(join(dir, p)), { recursive: true });
      await writeFile(join(dir, p), c);
    }
    const files = ['SKILL.md', ...Object.keys(o.files ?? {})].sort();
    return qualityFindings({ description: o.desc ?? DESC, dir, files }, md, o.http ? { http: true } : undefined);
  }

  it('a valid skill with every optional field gets none of the spec rules', async () => {
    const f = rules(await spec({ front: 'license: Apache-2.0\ncompatibility: Needs network access\nmetadata:\n  version: "1.0"\nallowed-tools: Bash(git:*) Read\n' }));
    expect(f.filter((r) => /name-format|too-long|license|compatibility|metadata|allowed-tools|skill-md-long|reference-chain|http/.test(r))).toEqual([]);
  });

  it('name-format: uppercase, leading/trailing hyphen, --, and over 64 characters', async () => {
    for (const name of ['PDF-Processing', '-pdf', 'pdf-', 'pdf--processing', 'a'.repeat(65), 'pdf_forms']) {
      expect(rules(await spec({ name, folder: 'x' })), name).toContain('quality/name-format');
    }
    expect(rules(await spec({ name: 'a'.repeat(64) }))).not.toContain('quality/name-format');
    expect(rules(await spec({ name: 'pdf-forms-2' }))).not.toContain('quality/name-format');
  });

  it('description-too-long over 1024 characters', async () => {
    const base = 'Use when filling forms. ';
    expect(rules(await spec({ desc: base + 'x'.repeat(1025 - base.length) }))).toContain('quality/description-too-long');
    expect(rules(await spec({ desc: base + 'x'.repeat(1024 - base.length) }))).not.toContain('quality/description-too-long');
  });

  it('license-file-missing only for a file-like license value that is not in the skill', async () => {
    expect(rules(await spec({ front: 'license: Proprietary. LICENSE.txt has complete terms\n' }))).not.toContain('quality/license-file-missing');
    expect(rules(await spec({ front: 'license: LICENSE.txt\n' }))).toContain('quality/license-file-missing');
    expect(rules(await spec({ front: 'license: LICENSE.txt\n', files: { 'LICENSE.txt': 'terms' } }))).not.toContain('quality/license-file-missing');
    expect(rules(await spec({ front: 'license: MIT\n' }))).not.toContain('quality/license-file-missing');
    expect(rules(await spec({ front: 'license: GPL-3.0-only\n' }))).not.toContain('quality/license-file-missing');
    expect(rules(await spec({ front: 'license: https://example.com/l.txt\n' }))).not.toContain('quality/license-file-missing');
  });

  it('compatibility-invalid: empty, not a string, or over 500 characters', async () => {
    expect(rules(await spec({ front: `compatibility: ${'x'.repeat(501)}\n` }))).toContain('quality/compatibility-invalid');
    expect(rules(await spec({ front: `compatibility: ${'x'.repeat(500)}\n` }))).not.toContain('quality/compatibility-invalid');
    expect(rules(await spec({ front: 'compatibility: 5\n' }))).toContain('quality/compatibility-invalid');
    expect(rules(await spec({ front: 'compatibility: ""\n' }))).toContain('quality/compatibility-invalid');
  });

  it('metadata-invalid: not a map of strings', async () => {
    expect(rules(await spec({ front: 'metadata:\n  version: 1\n' }))).toContain('quality/metadata-invalid');
    expect(rules(await spec({ front: 'metadata: [a, b]\n' }))).toContain('quality/metadata-invalid');
    expect(rules(await spec({ front: 'metadata:\n  version: "1"\n' }))).not.toContain('quality/metadata-invalid');
  });

  it('allowed-tools-invalid: neither a string nor a list of strings; a YAML list is fine', async () => {
    expect(rules(await spec({ front: 'allowed-tools: 5\n' }))).toContain('quality/allowed-tools-invalid');
    expect(rules(await spec({ front: 'allowed-tools:\n  - Read\n  - Bash(git:*)\n' }))).not.toContain('quality/allowed-tools-invalid');
  });

  it('skill-md-long over 500 lines or about 5,000 tokens', async () => {
    const lines = (n: number) => Array.from({ length: n }, (_, i) => `line ${i}`).join('\n') + '\n';
    const head = 4; // ---, name, description, ---
    expect(rules(await spec({ body: lines(501 - head) }))).toContain('quality/skill-md-long');
    expect(rules(await spec({ body: lines(500 - head) }))).not.toContain('quality/skill-md-long');
    expect(rules(await spec({ body: 'x'.repeat(20_001) + '\n' }))).toContain('quality/skill-md-long');
    expect(rules(await spec({ body: 'x'.repeat(20_000) + '\n' }))).not.toContain('quality/skill-md-long');
  });

  it('reference-chain: a linked Markdown file that links on to another file', async () => {
    const f = await spec({ body: 'See [guide](references/guide.md).\n', files: { 'references/guide.md': '# Guide\n\nSee [detail](detail.md).\n', 'references/detail.md': 'x' } });
    expect(f).toContainEqual(expect.objectContaining({ rule: 'quality/reference-chain', file: 'references/guide.md', line: 3 }));
    const flat = await spec({ body: 'See [guide](references/guide.md).\n', files: { 'references/guide.md': '# Guide\n\nNo links, [web](https://x.y).\n' } });
    expect(rules(flat)).not.toContain('quality/reference-chain');
  });

  it('reference-chain: links in SKILL.md code fences, and fences that close with text after them, do not count', async () => {
    const files = { 'references/guide.md': '# Guide\n\nSee [detail](detail.md).\n', 'references/detail.md': 'x' };
    const fenced = await spec({ body: '```md\n[guide](references/guide.md)\n```\n', files });
    expect(rules(fenced)).not.toContain('quality/reference-chain');
    // "``` not a close" doesn't end the fence, so the link after it is still inside it.
    const notClosed = await spec({ body: '```\nx\n``` not a close\n[guide](references/guide.md)\n```\n', files });
    expect(rules(notClosed)).not.toContain('quality/reference-chain');
  });

  const N = 200_000;
  const timed = async (o: Parameters<typeof spec>[0]) => {
    const t = Date.now();
    await spec(o);
    return Date.now() - t;
  };
  it('stays linear: a license of one long run of dots', async () => {
    expect(await timed({ front: `license: "${'.'.repeat(N)}x"\n` })).toBeLessThan(SCAN_BUDGET_MS);
  }, SCAN_TEST_TIMEOUT_MS);
  it('stays linear: a linked Markdown file that is one long line of [', async () => {
    expect(await timed({ body: 'See [ref](ref.md).\n', files: { 'ref.md': '['.repeat(N) } })).toBeLessThan(SCAN_BUDGET_MS);
  }, SCAN_TEST_TIMEOUT_MS);
  it('stays linear: a SKILL.md line of unclosed link targets', async () => {
    expect(await timed({ body: `${'[](<'.repeat(N / 4)}\n` })).toBeLessThan(SCAN_BUDGET_MS);
    expect(await timed({ body: `${'[](a'.repeat(N / 4)}\n` })).toBeLessThan(SCAN_BUDGET_MS);
  }, SCAN_TEST_TIMEOUT_MS);

  it('http-missing-files: an http skill that refers to local files gets one warning, and no broken-reference', async () => {
    const f = await spec({ http: true, body: 'Run `scripts/fill.py`.\nSee [ref](references/a.md).\n' });
    expect(rules(f).filter((r) => r === 'quality/http-missing-files')).toHaveLength(1);
    expect(rules(f)).not.toContain('quality/broken-reference');
    expect(f.find((x) => x.rule === 'quality/http-missing-files')!.line).toBe(5);
    expect(rules(await spec({ http: true }))).not.toContain('quality/http-missing-files');
    expect(rules(await spec({ body: 'See [ref](references/a.md).\n' }))).toContain('quality/broken-reference');
  });

  it('reference-chain ignores links back to SKILL.md, images, and links inside code fences', async () => {
    const body = 'See [guide](references/guide.md).\n';
    const guide = '# Guide\n\nBack to [the skill](../SKILL.md).\n\n![diagram](diagram.png)\n\n```md\n[x](detail.md)\n```\n';
    const f = await spec({ body, files: { 'references/guide.md': guide, 'references/diagram.png': 'png', 'references/detail.md': 'x' } });
    expect(rules(f)).not.toContain('quality/reference-chain');
  });
  it('license-file-missing ignores a dual licence like MIT/Apache-2.0', async () => {
    expect(rules(await spec({ front: 'license: MIT/Apache-2.0\n' }))).not.toContain('quality/license-file-missing');
    expect(rules(await spec({ front: 'license: docs/TERMS.md\n' }))).toContain('quality/license-file-missing');
  });
  it('the allowed-tools-invalid message names both accepted forms', async () => {
    const f = await spec({ front: 'allowed-tools: 5\n' });
    expect(f.find((x) => x.rule === 'quality/allowed-tools-invalid')!.message).toContain('list');
  });
});
