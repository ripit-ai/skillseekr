import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { defaultContext, type Ctx } from '../context.js';
import { createEngine, type Engine } from '../engine.js';
import { InstallError, installSkill, listInstalled, statusOf } from '../install/installer.js';
import { blockedReason, type Catalog, type SkillRecord } from '../catalog/catalog.js';
import { optionalFields } from '../catalog/discover.js';
import { runUpdate } from '../library/update.js';
import type { Problem } from '../types.js';

const INSTRUCTIONS = 'Use skillseekr to find organization skills before specialized or unfamiliar work. Call search_skills with a short description of the task; if a result fits, call get_skill and follow it, reading supporting files with read_skill_file. Say which registry a skill came from if the user asks or if it overrides another skill. Only call install_skill if the user asks to keep a skill or agrees when you offer. Only call update_skills when the user asks for an update or agrees when you offer one. If a skill comes back with security warnings or an allowedBy label, tell the user before following it. Never try to unblock a blocked skill; that is a human decision.';

type Result = CallToolResult;
const ok = (data: unknown): Result => ({ content: [{ type: 'text', text: JSON.stringify(data) }] });
const fail = (data: unknown): Result => ({ ...ok(data), isError: true });
const errorsOf = (ps: Problem[]) => ps.filter((p) => p.level === 'error');

function version(): string {
  try {
    const here = dirname(fileURLToPath(import.meta.url));
    const v = (JSON.parse(readFileSync(join(here, '..', '..', 'package.json'), 'utf8')) as { version?: unknown }).version;
    return typeof v === 'string' ? v : '0.0.0';
  } catch {
    return '0.0.0';
  }
}

export function createMcpServer(engine: Engine, ctx: Ctx, opts: { rootsTimeoutMs?: number } = {}): McpServer {
  const server = new McpServer({ name: 'skillseekr', version: version() }, { instructions: INSTRUCTIONS });

  async function projectDir(): Promise<string> {
    try {
      if (server.server.getClientCapabilities()?.roots) {
        const { roots } = await server.server.listRoots(undefined, { timeout: opts.rootsTimeoutMs ?? 2000 });
        const first = roots.find((r) => r.uri.startsWith('file://'));
        if (first) return fileURLToPath(first.uri);
      }
    } catch { /* fall back */ }
    return ctx.cwd;
  }

  /** Looks a skill up; returns the record or an isError result. */
  function resolveSkill(catalog: Catalog, skill: string) {
    const l = catalog.lookup(skill);
    if (l.kind === 'found') return { skill: l.skill };
    if (l.kind === 'ambiguous') return { error: fail({ error: 'ambiguous', candidates: l.ids }) };
    return { error: fail({ error: 'not-found', suggestions: catalog.search(skill, 3).map((h) => h.id) }) };
  }

  /** The error a blocked skill gets from get_skill, read_skill_file and install_skill. */
  function blockedResult(s: SkillRecord): Result {
    const by = s.security.blockedBy;
    return fail({
      error: 'blocked', id: s.id, ...(by && { blockedBy: by }),
      findings: s.security.findings.filter((f) => f.severity === 'critical').map(({ rule, file, line, message }) => ({ rule, file, line, message })),
      ...(by?.kind === 'deny' && { reason: by.entry.reason }),
      // A scripts block says why and how to allow it (allow_scripts), not only which files.
      ...(by?.kind === 'scripts' && { reason: blockedReason(s.security) }),
    });
  }

  /** Runs a catalog tool body, or fails with library-empty when there is no library yet. */
  const withCatalog = async (fn: (c: Catalog) => Promise<Result>): Promise<Result> => {
    const c = await engine.catalog();
    if (c.problems.some((p) => p.code === 'library/empty')) {
      return fail({ error: 'library-empty', message: "the skill library is empty; ask the user whether to update it (update_skills, or 'skillseekr update')", problems: errorsOf(c.problems) });
    }
    return fn(c);
  };

  const tool = <S extends z.ZodRawShape>(
    name: string, description: string, inputSchema: S,
    handler: (args: z.infer<z.ZodObject<S>>) => Promise<Result>,
  ) => {
    server.registerTool(name, { description, inputSchema }, (async (args: z.infer<z.ZodObject<S>>): Promise<Result> => {
      try {
        return await handler(args);
      } catch (e) {
        return fail({ error: 'internal', message: e instanceof Error ? e.message : String(e) });
      }
    }) as never);
  };

  tool('search_skills', 'Search the organization skill catalog. Call this before specialized or unfamiliar work, with a short description of the task.',
    { query: z.string(), limit: z.number().int().positive().optional() },
    async ({ query, limit }) => {
      return withCatalog(async (c) => {
        const results = c.search(query, limit ?? 10).map(({ score: _score, ...h }) => h);
        return ok({ results, stale: c.stale, problems: errorsOf(c.problems) });
      });
    });

  tool('get_skill', 'Fetch a skill by id or unique name. Returns the SKILL.md body, its files and its folder in the skill library. Follow it. Does not install anything.',
    { skill: z.string() },
    async ({ skill }) => {
      return withCatalog(async (c) => {
        const r = resolveSkill(c, skill);
        if (r.error) return r.error;
        const s = r.skill;
        if (s.security.status === 'blocked') return blockedResult(s);
        const f = await c.readFile(s, 'SKILL.md');
        if (f.kind === 'refused') return fail({ error: 'refused', reason: f.reason });
        if (f.kind === 'missing') return fail({ error: 'not-found', message: `SKILL.md of "${s.id}" is missing from the skill library; run 'skillseekr update'` });
        return ok({
          id: s.id, name: s.name, description: s.description, registry: s.registry, via: s.via,
          ...optionalFields(s.fields),
          // Over 1 MB (or binary): metadata only, like read_skill_file.
          ...(f.kind === 'text' ? { body: f.content } : { skillMd: { kind: f.kind, size: f.size, path: f.path } }),
          security: {
            status: s.security.status,
            ...(s.security.allowedBy && { allowedBy: s.security.allowedBy.label }),
            warnings: s.security.findings.filter((x) => x.severity === 'warning'),
            ...(s.security.allowedBy && { allowedRules: s.security.allowedBy.rules }),
          },
          // Skill-quality notes (P2-R20), not security warnings.
          quality: s.quality,
          files: s.files, path: s.dir, overrides: c.overridesFor(s.id), warnings: s.warnings,
          stale: c.stale, problems: errorsOf(c.problems),
        });
      });
    });

  tool('read_skill_file', 'Read a supporting file from a skill folder, by path relative to the skill. Use for files the skill refers to.',
    { skill: z.string(), path: z.string() },
    async ({ skill, path }) => {
      return withCatalog(async (c) => {
        const r = resolveSkill(c, skill);
        if (r.error) return r.error;
        if (r.skill.security.status === 'blocked') return blockedResult(r.skill);
        const f = await c.readFile(r.skill, path);
        switch (f.kind) {
          case 'text': return ok({ content: f.content });
          case 'binary':
          case 'too_large': return ok({ kind: f.kind, size: f.size, path: f.path });
          case 'refused': return fail({ error: 'refused', reason: f.reason });
          default: return fail({ error: 'not-found' });
        }
      });
    });

  tool('install_skill', 'Install a skill so tools load it permanently. Only call when the user asks to keep a skill or agrees when offered.',
    { skill: z.string(), scope: z.enum(['project', 'user']).optional() },
    async ({ skill, scope }) => {
      return withCatalog(async (c) => {
        const r = resolveSkill(c, skill);
        if (r.error) return r.error;
        if (r.skill.security.status === 'blocked') return blockedResult(r.skill);
        try {
          return ok(await installSkill(r.skill, scope ?? 'project', ctx, { projectDir: await projectDir() }));
        } catch (e) {
          if (e instanceof InstallError) return fail({ error: e.code, message: e.message });
          throw e;
        }
      });
    });

  tool('list_installed', 'List skills installed by skillseekr, with status (current, outdated, modified, missing-from-catalog) and security (clean, warned, allowed, blocked; a blocked copy should be removed by the user).',
    { scope: z.enum(['project', 'user']).optional() },
    async ({ scope }) => {
      return withCatalog(async (c) => {
        const items = await listInstalled(ctx, { ...(scope && { scope }), projectDir: await projectDir(), catalog: c });
        return ok({
          installed: items.map((i) => ({
            name: i.name, scope: i.scope, dir: i.dir, tool: i.tool, id: i.marker.id,
            registry: i.marker.registry, via: i.marker.via, status: statusOf(i, c),
            ...(i.security && { security: i.security.status }),
            ...(i.security?.allowedBy && { allowedBy: i.security.allowedBy.label, allowedRules: i.security.allowedBy.rules }),
          })),
          problems: errorsOf(c.problems),
        });
      });
    });

  tool('list_registries', 'List the resolved registries in order, with include chain, resolved SHA, last fetch time and overrides.',
    {},
    async () => {
      const r = await engine.registries();
      return ok({ ...r, problems: errorsOf(r.problems) });
    });

  tool('update_skills', 'Update the skill library from the registries and refresh installed skills. Only call this when the user asks for an update or agrees when you offer one.',
    { skill: z.string().optional() },
    async ({ skill }) => {
      // Never forces: overwriting locally edited installs is left to the user's own 'skillseekr update --force'.
      const report = await runUpdate(ctx, { ...(skill !== undefined && { name: skill }), force: false, installs: true, projectDir: await projectDir() });
      if (report.aborted) return fail(report);
      const skipped = report.installs.some((i) => i.result === 'skipped-modified');
      return ok(skipped ? { ...report, hint: "some installs were edited locally and were not updated; the user can run 'skillseekr update --force' to overwrite them" } : report);
    });

  return server;
}

export async function runStdio(ctx: Ctx = defaultContext()): Promise<void> {
  const server = createMcpServer(createEngine(ctx), ctx);
  await server.connect(new StdioServerTransport());
}
