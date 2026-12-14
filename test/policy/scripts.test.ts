import { describe, it, expect } from 'vitest';
import { scriptsAllowed, scriptsPolicy, repoKey } from '../../src/policy/scripts.js';
import type { GithubEntry, HttpEntry, RegistryEntry } from '../../src/types.js';

const gh = (repo: string, extra: Partial<GithubEntry> = {}): GithubEntry =>
  ({ type: 'github', owner: 'Org', repo, skills_dir: 'skills', ref: 'main', auth: { type: 'none' }, cache_enabled: true, ...extra });
const http = (url: string, extra: Partial<HttpEntry> = {}): HttpEntry =>
  ({ type: 'http', url, skill_name: 'h', auth: { type: 'none' }, cache_enabled: true, ...extra });
const cfg = (registries: Array<[string, RegistryEntry]>, allowScripts?: boolean | string[]) => ({ registries, ...(allowScripts !== undefined && { allowScripts }) });

describe('allow_scripts resolution', () => {
  it('defaults to false', () => {
    expect(scriptsAllowed(scriptsPolicy(cfg([])), gh('r'), 'a')).toBe(false);
  });
  it('top level true, false and a list of ids', () => {
    expect(scriptsAllowed(scriptsPolicy(cfg([], true)), gh('r'), 'a')).toBe(true);
    expect(scriptsAllowed(scriptsPolicy(cfg([], false)), gh('r'), 'a')).toBe(false);
    const p = scriptsPolicy(cfg([], ['a', 'x/b']));
    expect([scriptsAllowed(p, gh('r'), 'a'), scriptsAllowed(p, gh('r'), 'x/b'), scriptsAllowed(p, gh('r'), 'c')]).toEqual([true, true, false]);
  });
  it('a repo entry overrides the top level, matched by owner/repo case-insensitively, any ref', () => {
    const p = scriptsPolicy(cfg([['mine', gh('r', { allow_scripts: ['a'], ref: 'dev' })]], true));
    const other = gh('R', { owner: 'org', ref: 'main' });
    expect(scriptsAllowed(p, other, 'a')).toBe(true);
    expect(scriptsAllowed(p, other, 'b')).toBe(false);
    expect(scriptsAllowed(p, gh('elsewhere'), 'b')).toBe(true);
  });
  it('an entry without allow_scripts does not override', () => {
    const p = scriptsPolicy(cfg([['mine', gh('r')]], true));
    expect(scriptsAllowed(p, gh('r'), 'a')).toBe(true);
  });
  it('http entries match by url', () => {
    const p = scriptsPolicy(cfg([['h', http('https://x/SKILL.md', { allow_scripts: true })]]));
    expect(scriptsAllowed(p, http('https://x/SKILL.md'), 'h')).toBe(true);
    expect(scriptsAllowed(p, http('https://y/SKILL.md'), 'h')).toBe(false);
  });
  it('an unknown source uses the top level', () => {
    expect(scriptsAllowed(scriptsPolicy(cfg([], ['a'])), undefined, 'a')).toBe(true);
    expect(repoKey(gh('R', { owner: 'O' }))).toBe('gh:o/r');
    expect(repoKey(http('https://x/SKILL.md'))).toBe('http:https://x/SKILL.md');
  });
});
