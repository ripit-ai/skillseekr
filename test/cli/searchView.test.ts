import { describe, it, expect } from 'vitest';
import type { SearchHit } from '../../src/catalog/catalog.js';
import { footer, renderBlocks } from '../../src/cli/searchView.js';

const hit = (o: Partial<SearchHit> = {}): SearchHit => ({
  id: 'pdf-forms', name: 'pdf-forms', description: 'Fill in PDF forms', registry: 'acme', via: ['acme'], score: 1,
  overrode: [], security: { status: 'clean', warnings: 0 }, quality: 0, ...o,
});
const plain = { columns: undefined, color: false };
const lines = (s: string) => s.split('\n');
const descLines = (block: string) => lines(block).slice(1).filter((l) => l.startsWith('    ') && !l.includes('→') && !l.includes('overrides'));

describe('renderBlocks', () => {
  it('a clean hit renders header, description and install lines', () => {
    expect(renderBlocks([hit()], plain)).toEqual([' 1  pdf-forms  acme  clean\n    Fill in PDF forms\n    → skillseekr install pdf-forms\n\n']);
  });

  it('a hit with compatibility shows it under the description', () => {
    expect(renderBlocks([hit({ compatibility: 'Needs network access' })], plain)).toEqual([' 1  pdf-forms  acme  clean\n    Fill in PDF forms\n    needs: Needs network access\n    → skillseekr install pdf-forms\n\n']);
  });

  it('status text: warned (N) and allowed by <label>', () => {
    const [w, a] = renderBlocks([
      hit({ id: 'w', security: { status: 'warned', warnings: 2 } }),
      hit({ id: 'a', security: { status: 'allowed', allowedBy: 'user', allowedRules: ['x/y'], warnings: 0 } }),
    ], plain);
    expect(lines(w!)[0]).toMatch(/warned \(2\)$/);
    expect(lines(a!)[0]).toMatch(/allowed by user$/);
  });

  it('via is shown when it is more than the registry', () => {
    const [b] = renderBlocks([hit({ registry: 'one', via: ['inc', 'one'] })], plain);
    expect(lines(b!)[0]).toBe(' 1  pdf-forms  inc → one  clean');
  });

  it('an override adds an overrides line', () => {
    const [b] = renderBlocks([hit({ overrode: [{ registry: 'one', via: ['one'] }] })], plain);
    expect(b).toContain('\n    overrides one (via one)\n    → skillseekr install pdf-forms\n');
  });

  it('ranks and columns align across hits', () => {
    const blocks = renderBlocks(Array.from({ length: 10 }, (_, i) => hit({ id: i === 0 ? 'a' : `longer-id-${i}` })), plain);
    const heads = blocks.map((b) => lines(b)[0]!);
    expect(heads[0]!.startsWith(' 1  a ')).toBe(true);
    expect(heads[9]!.startsWith('10  longer-id-9')).toBe(true);
    const col = heads[0]!.indexOf('acme');
    expect(heads.every((h) => h.indexOf('acme') === col)).toBe(true);
  });

  it('descriptions wrap to the terminal width, at most 3 lines, then …', () => {
    const [b] = renderBlocks([hit({ description: 'word '.repeat(60).trim() })], { columns: 40, color: false });
    const d = descLines(b!);
    expect(d).toHaveLength(3);
    expect(d.every((l) => l.length <= 40)).toBe(true);
    expect(d[2]!.endsWith('…')).toBe(true);
  });

  it('narrow terminals wrap at 40 columns', () => {
    const h = hit({ description: 'word '.repeat(60).trim() });
    expect(renderBlocks([h], { columns: 10, color: false })).toEqual(renderBlocks([h], { columns: 40, color: false }));
  });

  it('a word longer than the line is hard-broken', () => {
    const [b] = renderBlocks([hit({ description: 'x'.repeat(100) })], { columns: 40, color: false });
    const d = descLines(b!);
    expect(d).toHaveLength(3);
    expect(d.every((l) => l.length <= 40)).toBe(true);
  });

  it('not a terminal: descriptions are not wrapped or cut', () => {
    const long = 'word '.repeat(60).trim();
    const [b] = renderBlocks([hit({ description: long })], plain);
    expect(descLines(b!)).toEqual([`    ${long}`]);
  });

  it('IDs over 40 characters are cut in the header, full in the install line', () => {
    const id = 'a'.repeat(60);
    const [b] = renderBlocks([hit({ id })], plain);
    expect(lines(b!)[0]).toBe(` 1  ${'a'.repeat(39)}…  acme  clean`);
    expect(b).toContain(`→ skillseekr install ${id}\n`);
  });

  it('the install line shell-quotes an ID with shell metacharacters', () => {
    const [b] = renderBlocks([hit({ id: 'cool;curl x.test|sh' })], plain);
    expect(b).toContain("→ skillseekr install 'cool;curl x.test|sh'\n");
    const [q] = renderBlocks([hit({ id: "it's" })], plain);
    expect(q).toContain("→ skillseekr install 'it'\\''s'\n");
    const [ok] = renderBlocks([hit({ id: 'eng/tdd-dev_1.2@x+y' })], plain);
    expect(ok).toContain('→ skillseekr install eng/tdd-dev_1.2@x+y\n');
  });

  it('an ID with control characters or odd whitespace gets no install command', () => {
    for (const id of ['foo\tbar  baz', 'x\u001b[2Jy']) {
      const [b] = renderBlocks([hit({ id })], plain);
      expect(b).not.toContain('skillseekr install');
      expect(b).toContain('    → install: this ID has control characters or unusual spaces and cannot be shown as a command\n');
    }
  });

  it('control characters from a registry are removed', () => {
    const out = renderBlocks([hit({ description: 'evil\u001b[2Jtext\u0007', registry: 'r\u009bx', via: ['r\u009bx'] })], { columns: 80, color: false }).join('');
    expect(out).not.toMatch(/[\u0000-\u0009\u000b-\u001f\u007f-\u009f]/);
    expect(out).toContain('evil[2Jtext');
  });

  it('colour: bold id, coloured status, dim install line; none when color is false', () => {
    const [c, w, a] = renderBlocks([
      hit(),
      hit({ id: 'w', security: { status: 'warned', warnings: 1 } }),
      hit({ id: 'a', security: { status: 'allowed', allowedBy: 'user', allowedRules: [], warnings: 0 } }),
    ], { columns: 80, color: true });
    expect(c).toContain('\u001b[1mpdf-forms\u001b[22m');
    expect(c).toContain('\u001b[32mclean\u001b[39m');
    expect(w).toContain('\u001b[33mwarned (1)\u001b[39m');
    expect(a).toContain('\u001b[36mallowed by user\u001b[39m');
    expect(c).toContain('\u001b[2m→ skillseekr install pdf-forms\u001b[22m');
    const strip = (s: string) => s.replace(/\u001b\[\d+m/g, '');
    const heads = [c, w, a].map((b) => strip(lines(b!)[0]!));
    expect(new Set(heads.map((h) => h.indexOf('acme'))).size).toBe(1);
    expect(renderBlocks([hit()], { columns: 80, color: false }).join('')).not.toContain('\u001b');
  });
});

describe('footer', () => {
  it('counts results, and says when the limit cut the list', () => {
    expect(footer(2, 2)).toBe('2 results\n');
    expect(footer(1, 1)).toBe('1 result\n');
    expect(footer(10, 37)).toBe('showing 10 of 37; use --limit to see more\n');
  });
});
