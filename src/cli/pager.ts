import type { Io } from './output.js';

/**
 * Prints `blocks`, `pageSize` at a time when `io.key` can read a keypress and there is more than one page;
 * otherwise all at once. The footer follows the last block; quitting early skips it.
 */
export async function pageBlocks(io: Io, blocks: string[], footer: string, pageSize = 5): Promise<void> {
  const key = io.key;
  if (!key || blocks.length <= pageSize) {
    io.out(blocks.join('') + footer);
    return;
  }
  for (let start = 0; start < blocks.length; start += pageSize) {
    const end = Math.min(start + pageSize, blocks.length);
    io.out(blocks.slice(start, end).join(''));
    if (end === blocks.length) break;
    const next = Math.min(pageSize, blocks.length - end);
    if ((await key(`-- ${start + 1}-${end} of ${blocks.length} · Enter: next ${next} · q: quit --`)) === 'quit') return;
  }
  io.out(footer);
}

const NEXT_SEQUENCES = new Set(['\u001b[B', '\u001bOB', '\u001b[6~']); // down arrow (two modes), Page Down

/**
 * What one read from a raw-mode terminal means. Judged by the first byte, since keys pressed quickly or pasted
 * arrive together: Enter, Return or space → next; down arrow and Page Down → next; q, a lone Esc, Ctrl-C and
 * Ctrl-D → quit; any other key or escape sequence → ignore (keep waiting).
 */
export function keyAction(chunk: string): 'next' | 'quit' | 'ignore' {
  const first = chunk[0];
  if (first === '\r' || first === '\n' || first === ' ') return 'next';
  if (first === '\u001b') return chunk.length === 1 ? 'quit' : NEXT_SEQUENCES.has(chunk) ? 'next' : 'ignore';
  if (first === 'q' || first === 'Q' || first === '\u0003' || first === '\u0004') return 'quit';
  return 'ignore';
}
