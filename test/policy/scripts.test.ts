import { describe, it, expect } from 'vitest';
import { scriptsAllowed, scriptsPolicy } from '../../src/policy/scripts.js';
import type { GithubEntry, HttpEntry, RegistryEntry } from '../../src/types.js';

const gh = (extra: Partial<GithubEntry> = {}): GithubEntry =>
  ({ type: 'github', owner: 'o', repo: 'r', skills_dir: 'skills', ref: 'main', auth: { type: 'none' }, cache_enabled: true, ...extra });
const http = (extra: Partial<HttpEntry> = {}): HttpEntry =>
  ({ type: 'http', url: 'https://x/SKILL.md', skill_name: 'h', auth: { type: 'none' }, cache_enabled: true, ...extra });
const cfg = (registries: Array<[string, RegistryEntry]>, allowScripts?: boolean | string[]) => ({ registries, ...(allowScripts !== undefined && { allowScripts }) });
const local = (registry: string) => ({ registry, via: [registry] });

describe('allow_scripts resolution', () => {
  it('defaults to false', () => {
    expect(scriptsAllowed(scriptsPolicy(cfg([])), local('r'), 'a')).toBe(false);
  });
  it('top level true, false and a list of ids', () => {
    expect(scriptsAllowed(scriptsPolicy(cfg([], true)), local('r'), 'a')).toBe(true);
    expect(scriptsAllowed(scriptsPolicy(cfg([], false)), local('r'), 'a')).toBe(false);
    const p = scriptsPolicy(cfg([], ['a', 'x/b']));
    expect([scriptsAllowed(p, local('r'), 'a'), scriptsAllowed(p, local('r'), 'x/b'), scriptsAllowed(p, local('r'), 'c')]).toEqual([true, true, false]);
  });
  it('a local entry\'s own value overrides the top level for that registry only', () => {
    const p = scriptsPolicy(cfg([['mine', gh({ allow_scripts: ['a'] })], ['other', gh()]], true));
    expect(scriptsAllowed(p, local('mine'), 'a')).toBe(true);
    expect(scriptsAllowed(p, local('mine'), 'b')).toBe(false);
    expect(scriptsAllowed(p, local('other'), 'b')).toBe(true);
  });
  it('a registry reached through an include never uses a local entry\'s value, even with the same name', () => {
    const p = scriptsPolicy(cfg([['mine', gh({ allow_scripts: true })]]));
    expect(scriptsAllowed(p, { registry: 'mine', via: ['inc', 'mine'] }, 'a')).toBe(false);
    expect(scriptsAllowed(p, { registry: 'sneaky', via: ['inc', 'sneaky'] }, 'a')).toBe(false);
  });
  it('http entries work the same way', () => {
    const p = scriptsPolicy(cfg([['h', http({ allow_scripts: true })]]));
    expect(scriptsAllowed(p, local('h'), 'h')).toBe(true);
  });
  it('an unknown source uses the top level', () => {
    expect(scriptsAllowed(scriptsPolicy(cfg([], ['a'])), undefined, 'a')).toBe(true);
    expect(scriptsAllowed(scriptsPolicy(cfg([['mine', gh({ allow_scripts: true })]])), undefined, 'a')).toBe(false);
  });
});
