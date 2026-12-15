import { describe, it, expect } from 'vitest';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { secureSkills } from '../../src/library/secure.js';
import { contentHash } from '../../src/catalog/hash.js';
import { UNSCANNABLE_RULE } from '../../src/scan/scan.js';
import type { Policy } from '../../src/policy/types.js';
import type { GithubEntry } from '../../src/types.js';
import { tmpDir } from '../helpers/tmp.js';

const entry: GithubEntry = { type: 'github', owner: 'o', repo: 'r', skills_dir: '', ref: 'main', auth: { type: 'none' }, cache_enabled: true };

describe('secureSkills', () => {
  it('a skill whose scan throws counts as having scripts: an allow entry for the unscannable rule does not let it load', async () => {
    const dir = await tmpDir();
    await writeFile(join(dir, 'SKILL.md'), '---\nname: a\ndescription: d\n---\n');
    const { hash, files } = await contentHash(dir);
    const policy: Policy = {
      sources: [{ source: { kind: 'local', file: '/c' }, block: [], allow: { a: { content_hash: hash, rules: [UNSCANNABLE_RULE], reason: 'r', added: '2026-12-14' } } }],
      trust: [],
    };
    const skill = { id: 'a', name: 'a', description: 'd', dir, files, contentHash: hash, warnings: [] };
    const scan = async (): Promise<never> => { throw new Error('boom'); };
    const [out] = await secureSkills([skill], entry, policy, await tmpDir(), { scan }, { registry: 'r', via: ['r'] });
    expect(out!.security).toMatchObject({ status: 'blocked', blockedBy: { kind: 'scripts' } });
    const [ok] = await secureSkills([skill], entry, { ...policy, scripts: { global: true, local: [] } }, await tmpDir(), { scan }, { registry: 'r', via: ['r'] });
    expect(ok!.security!.status).toBe('allowed');
  });
});
