import type { SearchHit } from '../catalog/catalog.js';

/** `columns` undefined: output is not a terminal, so descriptions are neither wrapped nor cut. */
export interface ViewOpts { columns?: number; color: boolean }

const INDENT = '    ';
const MIN_COLUMNS = 40;
const MAX_DESC_LINES = 3;
const MAX_ID = 40;

/** Registry text is untrusted: whitespace runs become one space, then every C0/C1 control character is dropped. */
export function clean(s: string): string {
  return s.replace(/\s+/g, ' ').replace(/[\u0000-\u001f\u007f-\u009f]/g, '').trim();
}

const SAFE_ARG = /^[A-Za-z0-9._@+\/-]+$/;

/**
 * The install line. The ID comes from a registry, so it is shell-quoted unless it is plainly safe, and an ID that
 * printing would change (control characters, tabs, runs of spaces) gets no command at all: what is shown would not be
 * what runs.
 */
function installLine(rawId: string): string {
  if (clean(rawId) !== rawId) return 'install: this ID has control characters or unusual spaces and cannot be shown as a command';
  const arg = SAFE_ARG.test(rawId) ? rawId : `'${rawId.replace(/'/g, "'\\''")}'`;
  return `skillseekr install ${arg}`;
}

const sgr = (on: boolean, open: number, close: number) => (s: string) => (on ? `\u001b[${open}m${s}\u001b[${close}m` : s);

function statusText(h: SearchHit): { text: string; code: number } {
  const s = h.security;
  if (s.status === 'warned') return { text: `warned (${s.warnings})`, code: 33 };
  if (s.status === 'allowed') return { text: `allowed by ${clean(s.allowedBy ?? 'user')}`, code: 36 };
  return { text: s.status, code: 32 };
}

/** Greedy word wrap; a word longer than `width` is split into `width`-sized pieces. */
function wrap(text: string, width: number): string[] {
  const out: string[] = [];
  let line = '';
  for (let word of text.split(' ').filter(Boolean)) {
    while (word.length > width) {
      if (line) { out.push(line); line = ''; }
      out.push(word.slice(0, width));
      word = word.slice(width);
    }
    if (!word) continue;
    if (!line) line = word;
    else if (line.length + 1 + word.length <= width) line += ` ${word}`;
    else { out.push(line); line = word; }
  }
  if (line) out.push(line);
  return out;
}

function descriptionLines(desc: string, columns: number | undefined): string[] {
  if (!desc) return [];
  if (columns === undefined) return [desc];
  const width = Math.max(columns, MIN_COLUMNS) - INDENT.length;
  const all = wrap(desc, width);
  if (all.length <= MAX_DESC_LINES) return all;
  const kept = all.slice(0, MAX_DESC_LINES);
  const last = kept[MAX_DESC_LINES - 1]!;
  kept[MAX_DESC_LINES - 1] = (last.length + 1 > width ? last.slice(0, width - 1) : last) + '…';
  return kept;
}

/** One block per hit: header line (rank, id, registry, status), description, overrides, install command, blank line. */
export function renderBlocks(hits: SearchHit[], opts: ViewOpts): string[] {
  const bold = sgr(opts.color, 1, 22);
  const dim = sgr(opts.color, 2, 22);
  const rows = hits.map((h) => {
    const id = clean(h.id);
    const registry = clean(h.registry);
    const via = h.via.map(clean);
    return {
      install: installLine(h.id),
      shownId: id.length > MAX_ID ? `${id.slice(0, MAX_ID - 1)}…` : id,
      where: via.length === 1 && via[0] === registry ? registry : via.join(' → '),
      status: statusText(h),
      desc: clean(h.description),
      needs: h.compatibility !== undefined ? [`needs: ${clean(h.compatibility)}`] : [],
      overrides: h.overrode.map((o) => `overrides ${clean(o.registry)} (via ${o.via.map(clean).join(' → ')})`),
    };
  });
  const rankW = Math.max(2, String(rows.length).length);
  const idW = Math.max(0, ...rows.map((r) => r.shownId.length));
  const whereW = Math.max(0, ...rows.map((r) => r.where.length));
  return rows.map((r, i) => {
    const head = `${String(i + 1).padStart(rankW)}  ${bold(r.shownId)}${' '.repeat(idW - r.shownId.length)}  `
      + `${r.where.padEnd(whereW)}  ${sgr(opts.color, r.status.code, 39)(r.status.text)}`;
    const body = [
      ...descriptionLines(r.desc, opts.columns),
      ...r.needs,
      ...r.overrides,
    ].map((l) => `${INDENT}${l}\n`).join('');
    return `${head}\n${body}${INDENT}${dim(`→ ${r.install}`)}\n\n`;
  });
}

/** `N results`, or how many of how many were shown when the limit cut the list. */
export function footer(shown: number, total: number): string {
  if (shown < total) return `showing ${shown} of ${total}; use --limit to see more\n`;
  return `${total} ${total === 1 ? 'result' : 'results'}\n`;
}
