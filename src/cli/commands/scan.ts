import { stat } from 'node:fs/promises';
import { resolve, sep } from 'node:path';
import type { Command } from 'commander';
import { printable } from '../../printable.js';
import { scanCacheDir } from '../../paths.js';
import { defaultScanTargets } from '../../scan/folders.js';
import { scanFolder, type ScannedSkill } from '../../scan/scanFolders.js';
import { CliError, findingLine, isJson, printJson, type Cli } from '../output.js';

export function registerScan(program: Command, cli: Cli): void {
  program.command('scan [dir...]')
    .description('scan skill folders for security and quality problems (default: project, tool and plugin skill folders)')
    .option('--gate <level>', 'exit 1 on any critical security finding (critical) or any security finding at all (warning); quality findings never gate')
    .action(async (dirs: string[], opts: { gate?: string }, cmd: Command) => {
      if (opts.gate !== undefined && opts.gate !== 'critical' && opts.gate !== 'warning') throw new CliError('--gate must be "critical" or "warning"');
      for (const d of dirs) {
        let isDir = false;
        try { isDir = (await stat(resolve(cli.ctx.cwd, d))).isDirectory(); } catch { /* missing */ }
        if (!isDir) throw new CliError(`scan: "${d}" is not a directory (missing or not a folder)`, 2);
      }
      const config = await cli.engine().config();
      const targets = dirs.length > 0
        ? dirs.map((d) => ({ label: d, dir: resolve(cli.ctx.cwd, d) }))
        : await defaultScanTargets(cli.ctx, cli.ctx.cwd);
      // Never write into a scanned folder: a cache dir inside any target means no cache at all.
      const scanCache = scanCacheDir(cli.ctx);
      const inside = (dir: string) => { const c = resolve(scanCache); return c === dir || c.startsWith(dir.endsWith(sep) ? dir : dir + sep); };
      const cacheDir = config.exists && !targets.some((t) => inside(resolve(t.dir))) ? scanCache : undefined;
      const results: ScannedSkill[] = [];
      for (const t of targets) results.push(...await scanFolder(t.label, t.dir, cacheDir));
      if (isJson(cmd)) printJson(cli.io, results);
      else if (results.length === 0) cli.io.out('no skills found to scan\n');
      else {
        for (const r of results) {
          cli.io.out(`${r.status.toUpperCase()}  ${printable(r.skill)}  (${printable(r.target)})  ${printable(r.dir)}${r.scripts.length > 0 ? '  (has scripts)' : ''}\n`);
          for (const f of r.findings) cli.io.out(`  [${f.severity}] ${findingLine(f)}\n`);
          for (const f of r.quality) cli.io.out(`  [quality] ${findingLine(f)}\n`);
        }
      }
      const crit = results.filter((r) => r.status === 'critical').length;
      const any = results.filter((r) => r.status !== 'clean').length;
      if (opts.gate === 'critical' && crit > 0) throw new CliError(`${crit} ${crit === 1 ? 'skill has' : 'skills have'} critical findings`);
      if (opts.gate === 'warning' && any > 0) throw new CliError(`${any} ${any === 1 ? 'skill has' : 'skills have'} findings`);
    });
}
