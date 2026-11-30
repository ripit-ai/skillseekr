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
