import { describe, it, expect } from 'vitest';
import type { Io } from '../../src/cli/output.js';
import { keyAction, pageBlocks } from '../../src/cli/pager.js';

const blocks = (n: number) => Array.from({ length: n }, (_, i) => `block ${i + 1}\n`);
const FOOT = 'N results\n';

function fakeIo(answers?: Array<'next' | 'quit'>) {
  const out: string[] = [];
  const prompts: string[] = [];
  const io: Io = { out: (s) => { out.push(s); }, err: () => {} };
  if (answers) io.key = async (p) => { prompts.push(p); return answers.shift() ?? 'quit'; };
  return { io, out, prompts };
}

describe('pageBlocks', () => {
  it('5 or fewer blocks print at once with the footer, never asking', async () => {
    const f = fakeIo([]);
    await pageBlocks(f.io, blocks(5), FOOT);
    expect(f.prompts).toEqual([]);
    expect(f.out.join('')).toBe(blocks(5).join('') + FOOT);
  });

  it('more than 5 blocks are paged 5 at a time', async () => {
    const f = fakeIo(['next', 'next']);
    await pageBlocks(f.io, blocks(12), FOOT);
    expect(f.prompts).toEqual(['-- 1-5 of 12 · Enter: next 5 · q: quit --', '-- 6-10 of 12 · Enter: next 2 · q: quit --']);
    expect(f.out.join('')).toBe(blocks(12).join('') + FOOT);
  });

  it('quit stops before the next page and skips the footer', async () => {
    const f = fakeIo(['quit']);
    await pageBlocks(f.io, blocks(12), FOOT);
    expect(f.out.join('')).toBe(blocks(5).join(''));
  });

  it('without io.key everything prints at once', async () => {
    const f = fakeIo();
    await pageBlocks(f.io, blocks(12), FOOT);
    expect(f.prompts).toEqual([]);
    expect(f.out.join('')).toBe(blocks(12).join('') + FOOT);
  });
});

describe('keyAction', () => {
  it('Enter, Return and space go on, judged by the first byte even when keys arrive together', () => {
    for (const k of ['\r', '\n', ' ', '\n\n', '\r\r\r', '  ']) expect(keyAction(k)).toBe('next');
  });
  it('down arrow and Page Down go on; other escape sequences are ignored', () => {
    expect(keyAction('\u001b[B')).toBe('next');
    expect(keyAction('\u001bOB')).toBe('next');
    expect(keyAction('\u001b[6~')).toBe('next');
    expect(keyAction('\u001b[A')).toBe('ignore');
    expect(keyAction('\u001b[C')).toBe('ignore');
  });
  it('q, a lone Esc, Ctrl-C and Ctrl-D quit', () => {
    for (const k of ['q', 'Q', '\u001b', '\u0003', '\u0004']) expect(keyAction(k)).toBe('quit');
  });
  it('other keys are ignored', () => {
    for (const k of ['x', 'j', 'pasted text']) expect(keyAction(k)).toBe('ignore');
  });
});
