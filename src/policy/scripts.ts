import type { AllowScripts, Config, SourceEntry } from '../types.js';

/** allow_scripts as the local config sets it: a default for every registry, and overrides per repo. */
export interface ScriptsPolicy { global: AllowScripts; repos: Array<{ key: string; value: AllowScripts }> }

/** The repo a source comes from: `gh:<owner>/<repo>` (lowercase, any ref) or `http:<url>`. */
export function repoKey(e: SourceEntry): string {
  return e.type === 'github' ? `gh:${e.owner.toLowerCase()}/${e.repo.toLowerCase()}` : `http:${e.url}`;
}

/** Built from the local config's own entries only (included files never set allow_scripts). Default: false. */
export function scriptsPolicy(config: Pick<Config, 'registries' | 'allowScripts'>): ScriptsPolicy {
  const repos: ScriptsPolicy['repos'] = [];
  for (const [, e] of config.registries) {
    if ((e.type === 'github' || e.type === 'http') && e.allow_scripts !== undefined) repos.push({ key: repoKey(e), value: e.allow_scripts });
  }
  return { global: config.allowScripts ?? false, repos };
}

/** Whether skill `id` from `entry` may load although it has scripts. A repo's own setting beats the top-level one. */
export function scriptsAllowed(p: ScriptsPolicy, entry: SourceEntry | undefined, id: string): boolean {
  const key = entry ? repoKey(entry) : undefined;
  const value = (key !== undefined ? p.repos.find((r) => r.key === key)?.value : undefined) ?? p.global;
  return Array.isArray(value) ? value.includes(id) : value;
}

/** Nothing allowed: the default. */
export const NO_SCRIPTS: ScriptsPolicy = Object.freeze({ global: false, repos: Object.freeze([]) as unknown as ScriptsPolicy['repos'] });
