import type { AllowScripts, Config } from '../types.js';

/**
 * allow_scripts as the local config sets it: a default for every registry, and the value set on the local config's
 * own registry entries, by registry name.
 */
export interface ScriptsPolicy { global: AllowScripts; local: Array<{ registry: string; value: AllowScripts }> }

/** Where a skill came from: its registry's name and the chain of entries down to it (`via`, local config first). */
export interface ScriptsSource { registry: string; via: string[] }

/** Built from the local config's own entries only (included files never set allow_scripts). Default: false. */
export function scriptsPolicy(config: Pick<Config, 'registries' | 'allowScripts'>): ScriptsPolicy {
  const local: ScriptsPolicy['local'] = [];
  for (const [name, e] of config.registries) {
    if ((e.type === 'github' || e.type === 'http') && e.allow_scripts !== undefined) local.push({ registry: name, value: e.allow_scripts });
  }
  return { global: config.allowScripts ?? false, local };
}

/**
 * Whether skill `id` may load although it has scripts. An entry's own setting applies only to that registry as the
 * local config defines it (`via` is just its name): a registry from an included file, even one for the same repo,
 * uses the top-level value, so a shared file can never borrow an allowance.
 */
export function scriptsAllowed(p: ScriptsPolicy, source: ScriptsSource | undefined, id: string): boolean {
  const own = source !== undefined && source.via.length === 1 && source.via[0] === source.registry
    ? p.local.find((l) => l.registry === source.registry)?.value
    : undefined;
  const value = own ?? p.global;
  return Array.isArray(value) ? value.includes(id) : value;
}

/** Nothing allowed: the default. */
export const NO_SCRIPTS: ScriptsPolicy = Object.freeze({ global: false, local: Object.freeze([]) as unknown as ScriptsPolicy['local'] });
