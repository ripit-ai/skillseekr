import { describe, it, expect } from 'vitest';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseRegistriesFile, loadConfig } from '../../src/config/load.js';
import type { GithubEntry, GithubRegistryEntry, HttpEntry } from '../../src/types.js';
import type { Ctx } from '../../src/context.js';

const mkCtx = (env: Record<string, string | undefined>, home = '/home/u'): Ctx => ({
  env, home, cwd: '/w', http: { get: async () => { throw new Error('unexpected http request'); } }, exec: async () => ({ code: 0, stdout: '', stderr: '' }),
  now: () => 0, githubApi: 'https://api.github.com',
});
const opts = { file: 'f', isLocalConfig: true };

describe('parseRegistriesFile', () => {
  it('preserves file order, including digit-only keys', () => {
    const f = parseRegistriesFile(`{ "registries": { "b": {"type":"http","url":"https://x/SKILL.md","skill_name":"b"},
      "10": {"type":"http","url":"https://y/SKILL.md","skill_name":"ten"},
      "a": {"type":"http","url":"https://z/SKILL.md","skill_name":"a"}, } }`, opts);
    expect(f.registries.map(([n]) => n)).toEqual(['b', '10', 'a']);
  });

  it('accepts a skills-mcp format example config', () => {
    // Mirrors the documented skills-mcp config format (written by hand, not copied).
    const f = parseRegistriesFile(`{
      // skills-mcp style config
      "registries": {
        "team-skills": { "type": "github", "owner": "acme", "repo": "skills", "skills_dir": "skills", "ref": "main",
          "description": "Team skills" },
        "private-skills": { "type": "github", "owner": "acme", "repo": "private", "skills_dir": "", "ref": "v1.2.0",
          "auth": { "type": "github_token", "env_var": "GITHUB_TOKEN" } },
        "one-skill": { "type": "http", "url": "https://example.com/tdd/SKILL.md", "skill_name": "tdd" }
      }
    }`, opts);
    expect(f.registries).toHaveLength(3);
    expect(f.problems.filter((p) => p.level === 'error')).toEqual([]);
    const [a, b, c] = f.registries.map(([, e]) => e);
    expect((a as GithubEntry).auth).toEqual({ type: 'none' });
    expect(a.cache_enabled).toBe(true);
    expect((b as GithubEntry).auth).toEqual({ type: 'github_token', env_var: 'GITHUB_TOKEN' });
    expect((c as HttpEntry).auth).toEqual({ type: 'none' });
    expect(c.cache_enabled).toBe(true);
  });

  it('defaults github auth to none and cache_enabled to true', () => {
    const f = parseRegistriesFile(`{"registries":{"g":{"type":"github","owner":"o","repo":"r","skills_dir":"s","ref":"main"}}}`, opts);
    const e = f.registries[0][1] as GithubEntry;
    expect(e.auth).toEqual({ type: 'none' });
    expect(e.cache_enabled).toBe(true);
  });

  it('accepts max_download_mb on github entries from 1 to 2048', () => {
    const one = (v?: unknown) => {
      const extra = v === undefined ? '' : `,"max_download_mb":${JSON.stringify(v)}`;
      const f = parseRegistriesFile(`{"registries":{"g":{"type":"github","owner":"o","repo":"r","skills_dir":"s","ref":"main"${extra}}}}`, opts);
      expect(f.problems).toEqual([]);
      return (f.registries[0][1] as GithubEntry).max_download_mb;
    };
    expect(one(200)).toBe(200);
    expect(one(1)).toBe(1);
    expect(one(2048)).toBe(2048);
    expect(one()).toBeUndefined();
  });

  it('rejects max_download_mb that is not an integer from 1 to 2048', () => {
    for (const v of [0, 2049, 1.5, '200', -1]) {
      const f = parseRegistriesFile(`{"registries":{"g":{"type":"github","owner":"o","repo":"r","skills_dir":"s","ref":"main","max_download_mb":${JSON.stringify(v)}}}}`, opts);
      expect(f.registries).toEqual([]);
      expect(f.problems.map((p) => [p.code, p.registry])).toEqual([['config/invalid-entry', 'g']]);
    }
  });

  it('defaults github-registry path to registries.jsonc and policy to false', () => {
    const f = parseRegistriesFile(`{"registries":{"x":{"type":"github-registry","owner":"o","repo":"r","ref":"main"}}}`, opts);
    const e = f.registries[0][1] as GithubRegistryEntry;
    expect(e.path).toBe('registries.jsonc');
    expect(e.policy).toBe(false);
  });

  it('allow_scripts: top level and on github/http entries in the local config', () => {
    const f = parseRegistriesFile(`{"allow_scripts":["x"],"registries":{
      "g":{"type":"github","owner":"o","repo":"r","skills_dir":"s","ref":"main","allow_scripts":true},
      "h":{"type":"http","url":"https://x/SKILL.md","skill_name":"h","allow_scripts":["h"]}}}`, opts);
    expect(f.problems).toEqual([]);
    expect(f.allowScripts).toEqual(['x']);
    expect((f.registries[0]![1] as GithubEntry).allow_scripts).toBe(true);
    expect((f.registries[1]![1] as HttpEntry).allow_scripts).toEqual(['h']);
  });

  it('allow_scripts of the wrong type is an invalid entry (top level: the value is ignored)', () => {
    const e = parseRegistriesFile(`{"registries":{"g":{"type":"github","owner":"o","repo":"r","skills_dir":"s","ref":"main","allow_scripts":"yes"}}}`, opts);
    expect(e.problems).toContainEqual(expect.objectContaining({ level: 'error', code: 'config/invalid-entry', registry: 'g' }));
    const t = parseRegistriesFile(`{"allow_scripts":1,"registries":{}}`, opts);
    expect(t.problems).toContainEqual(expect.objectContaining({ level: 'error', code: 'config/invalid-entry' }));
    expect(t.allowScripts).toBeUndefined();
  });

  it('allow_scripts in an included file is ignored with a warning, top level and on entries', () => {
    const f = parseRegistriesFile(`{"allow_scripts":true,"registries":{"g":{"type":"github","owner":"o","repo":"r","skills_dir":"s","ref":"main","allow_scripts":true}}}`, { file: 'inc', isLocalConfig: false });
    expect(f.allowScripts).toBeUndefined();
    expect((f.registries[0]![1] as GithubEntry).allow_scripts).toBeUndefined();
    expect(f.problems.filter((p) => p.code === 'config/untrusted-allow-scripts').map((p) => [p.level, p.registry])).toEqual([['warning', undefined], ['warning', 'g']]);
  });

  it('an included file with a bad allow_scripts or max_download_mb still loads the entry, without them', () => {
    const f = parseRegistriesFile(`{"registries":{
      "g":{"type":"github","owner":"o","repo":"r","skills_dir":"s","ref":"main","allow_scripts":"yes","max_download_mb":4096},
      "h":{"type":"http","url":"https://x.example/SKILL.md","skill_name":"h","allow_scripts":7}}}`, { file: 'inc', isLocalConfig: false });
    expect(f.registries.map(([n]) => n)).toEqual(['g', 'h']);
    expect((f.registries[0]![1] as GithubEntry).max_download_mb).toBeUndefined();
    expect(f.problems.map((p) => [p.code, p.registry])).toEqual([
      ['config/untrusted-allow-scripts', 'g'], ['config/untrusted-download-limit', 'g'], ['config/untrusted-allow-scripts', 'h'],
    ]);
  });

  it('a bad max_download_mb in the local config is still an invalid entry', () => {
    const f = parseRegistriesFile(`{"registries":{"g":{"type":"github","owner":"o","repo":"r","skills_dir":"s","ref":"main","max_download_mb":4096}}}`, opts);
    expect(f.registries).toEqual([]);
    expect(f.problems.map((p) => p.code)).toEqual(['config/invalid-entry']);
  });

  it('honours policy:true in the local config', () => {
    const f = parseRegistriesFile(`{"registries":{"x":{"type":"github-registry","owner":"o","repo":"r","ref":"main","policy":true}}}`, opts);
    expect((f.registries[0][1] as GithubRegistryEntry).policy).toBe(true);
  });

  it('ignores policy:true when not the local config', () => {
    const f = parseRegistriesFile(`{"registries":{"x":{"type":"github-registry","owner":"o","repo":"r","ref":"main","policy":true}}}`, { file: 'inc', isLocalConfig: false });
    expect((f.registries[0][1] as GithubRegistryEntry).policy).toBe(false);
  });

  it('reports an unknown type as an error problem naming the entry and file, and skips it', () => {
    const f = parseRegistriesFile(`{"registries":{"bad":{"type":"ftp"},"ok":{"type":"http","url":"https://x/SKILL.md","skill_name":"ok"}}}`, { file: '/c.jsonc', isLocalConfig: true });
    expect(f.registries.map(([n]) => n)).toEqual(['ok']);
    expect(f.problems).toContainEqual(expect.objectContaining({ level: 'error', code: 'config/invalid-entry', registry: 'bad', file: '/c.jsonc' }));
  });

  it('reports a non-object entry as invalid', () => {
    const f = parseRegistriesFile(`{"registries":{"bad":42}}`, opts);
    expect(f.registries).toEqual([]);
    expect(f.problems).toContainEqual(expect.objectContaining({ code: 'config/invalid-entry', registry: 'bad' }));
  });

  it('reports a JSONC syntax error with file and offset, returning no registries', () => {
    const f = parseRegistriesFile(`{"registries": {"a": }`, { file: '/bad.jsonc', isLocalConfig: true });
    expect(f.registries).toEqual([]);
    expect(f.problems[0]).toMatchObject({ level: 'error', code: 'config/parse-error', file: '/bad.jsonc' });
    expect(f.problems[0].message).toMatch(/offset \d+/);
  });

  it('handles empty registries and a missing registries key', () => {
    expect(parseRegistriesFile(`{"registries":{}}`, opts)).toEqual({ registries: [], problems: [], policy: { allow: {}, block: [], trust: [] } });
    expect(parseRegistriesFile(`{}`, opts).registries).toEqual([]);
  });
});

describe('loadConfig', () => {
  it('on a missing file returns exists:false, no registries, and no throw', async () => {
    const cfg = await loadConfig(mkCtx({ SKILLSEEKR_CONFIG: '/nonexistent/c.jsonc' }));
    expect(cfg.exists).toBe(false);
    expect(cfg.registries).toEqual([]);
    expect(cfg.problems).toContainEqual({ level: 'error', code: 'config/missing', message: expect.any(String), file: '/nonexistent/c.jsonc' });
  });

  it('a cache section (valid or not) is ignored with one config/cache-ignored warning naming the file', async () => {
    const d = mkdtempSync(join(tmpdir(), 'ss-'));
    const p = join(d, 'c.jsonc');
    for (const cache of ['{"enabled":false,"ttl_seconds":10,"dir":"~/x"}', '{"ttl_seconds":"soon"}']) {
      writeFileSync(p, `{"registries":{},"cache":${cache}}`);
      const cfg = await loadConfig(mkCtx({ SKILLSEEKR_CONFIG: p }, '/home/me'));
      expect(cfg.exists).toBe(true);
      expect(cfg).not.toHaveProperty('cache');
      expect(cfg.problems).toEqual([{ level: 'warning', code: 'config/cache-ignored', file: p, message: expect.stringContaining('"cache"') }]);
    }
  });

  it('no cache section means no warning', async () => {
    const d = mkdtempSync(join(tmpdir(), 'ss-'));
    const p = join(d, 'c.jsonc');
    writeFileSync(p, `{"registries":{}}`);
    expect((await loadConfig(mkCtx({ SKILLSEEKR_CONFIG: p }))).problems).toEqual([]);
  });

  it('reports a parse error in an existing file', async () => {
    const d = mkdtempSync(join(tmpdir(), 'ss-'));
    const p = join(d, 'c.jsonc');
    writeFileSync(p, `{ nope`);
    const cfg = await loadConfig(mkCtx({ SKILLSEEKR_CONFIG: p }));
    expect(cfg.exists).toBe(true);
    expect(cfg.problems[0]).toMatchObject({ code: 'config/parse-error', file: p });
  });

  it.each([
    ['empty', ''],
    ['whitespace-only', '  \n\t \n'],
    ['comments-only', '// nothing here yet\n/* still nothing */\n'],
  ])('%s config file yields a parse-error problem with the file path, no throw', async (_n, content) => {
    const d = mkdtempSync(join(tmpdir(), 'ss-'));
    const p = join(d, 'c.jsonc');
    writeFileSync(p, content);
    const cfg = await loadConfig(mkCtx({ SKILLSEEKR_CONFIG: p }));
    expect(cfg.exists).toBe(true);
    expect(cfg.registries).toEqual([]);
    expect(cfg.problems).toHaveLength(1);
    expect(cfg.problems[0]).toMatchObject({ level: 'error', code: 'config/parse-error', file: p });
    expect(cfg.problems[0].message).toContain(p);
  });

  it('parses a config file with a BOM', async () => {
    const d = mkdtempSync(join(tmpdir(), 'ss-'));
    const p = join(d, 'c.jsonc');
    writeFileSync(p, '\uFEFF{"registries":{"a":{"type":"http","url":"https://x/SKILL.md","skill_name":"a"}}}');
    const cfg = await loadConfig(mkCtx({ SKILLSEEKR_CONFIG: p }));
    expect(cfg.problems).toEqual([]);
    expect(cfg.registries.map(([n]) => n)).toEqual(['a']);
  });

  it('parses a config file with CRLF line endings and comments', async () => {
    const d = mkdtempSync(join(tmpdir(), 'ss-'));
    const p = join(d, 'c.jsonc');
    writeFileSync(p, '{\r\n // c\r\n "registries": {\r\n  "a": {"type":"http","url":"https://x/SKILL.md","skill_name":"a"},\r\n }\r\n}\r\n');
    const cfg = await loadConfig(mkCtx({ SKILLSEEKR_CONFIG: p }));
    expect(cfg.problems).toEqual([]);
    expect(cfg.registries.map(([n]) => n)).toEqual(['a']);
  });
});

describe('loadConfig library.dir', () => {
  const withConfig = (text?: string) => {
    const dir = mkdtempSync(join(tmpdir(), 'skillseekr-lib-'));
    const p = join(dir, 'c.jsonc');
    if (text !== undefined) writeFileSync(p, text);
    return p;
  };
  it('reads library.dir, expanding ~', async () => {
    const p = withConfig('{ "library": { "dir": "~/mylib" }, "registries": {} }');
    expect((await loadConfig(mkCtx({ SKILLSEEKR_CONFIG: p }))).libraryDir).toBe('/home/u/mylib');
  });
  it('defaults with no config file', async () => {
    const p = withConfig();
    expect((await loadConfig(mkCtx({ SKILLSEEKR_CONFIG: p }))).libraryDir).toBe('/home/u/.skillseekr/library');
  });
  it('rejects a relative library.dir: config/invalid-entry naming it, default dir used', async () => {
    const p = withConfig('{ "library": { "dir": "mylib" }, "registries": {} }');
    const cfg = await loadConfig(mkCtx({ SKILLSEEKR_CONFIG: p }));
    expect(cfg.libraryDir).toBe('/home/u/.skillseekr/library');
    expect(cfg.problems).toEqual([expect.objectContaining({ level: 'error', code: 'config/invalid-entry', message: expect.stringContaining('"mylib"') })]);
  });
  it('rejects a relative $SKILLSEEKR_LIBRARY: config/invalid-entry naming it, default dir used', async () => {
    const p = withConfig('{ "registries": {} }');
    const cfg = await loadConfig(mkCtx({ SKILLSEEKR_CONFIG: p, SKILLSEEKR_LIBRARY: 'rel/lib' }));
    expect(cfg.libraryDir).toBe('/home/u/.skillseekr/library');
    expect(cfg.problems).toEqual([expect.objectContaining({ level: 'error', code: 'config/invalid-entry', message: expect.stringContaining('"rel/lib"') })]);
  });
});
