import { describe, it, expect } from 'vitest';
import { terminalCaps } from '../../src/cli/main.js';

const all = { stdin: true, stdout: true, stderr: true, columns: 100, noColor: undefined };

describe('terminalCaps', () => {
  it('all three streams are terminals: width, colour and paging', () => {
    expect(terminalCaps(all)).toEqual({ columns: 100, color: true, paging: true });
  });
  it('stderr not a terminal: no paging, since the prompt would be invisible', () => {
    expect(terminalCaps({ ...all, stderr: false })).toEqual({ columns: 100, color: true, paging: false });
  });
  it('stdin not a terminal: no paging', () => {
    expect(terminalCaps({ ...all, stdin: false }).paging).toBe(false);
  });
  it('stdout not a terminal: nothing', () => {
    expect(terminalCaps({ ...all, stdout: false })).toEqual({ paging: false });
  });
  it('NO_COLOR turns colour off', () => {
    expect(terminalCaps({ ...all, noColor: '1' }).color).toBe(false);
  });
});
