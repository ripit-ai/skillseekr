import type { Command } from 'commander';
import { pageBlocks } from '../pager.js';
import { footer, renderBlocks } from '../searchView.js';
import { CliError, isJson, loadCatalog, printJson, type Cli } from '../output.js';

export function registerSearch(program: Command, cli: Cli): void {
  program.command('search <query...>').description('search the resolved catalog')
    .option('--limit <n>', 'maximum results (default 50; 10 with --json)')
    .option('--no-pager', 'print every result at once')
    .action(async (words: string[], opts: { limit?: string; pager: boolean }, cmd: Command) => {
      // --json keeps its old default of 10, so scripts get what they always got.
      const limit = Number(opts.limit ?? (isJson(cmd) ? 10 : 50));
      if (!Number.isInteger(limit) || limit < 1) throw new CliError(`--limit must be a positive integer`);
      const catalog = await loadCatalog(cli);
      const { hits, total } = catalog.searchWithTotal(words.join(' '), limit);
      if (isJson(cmd)) return printJson(cli.io, hits);
      if (hits.length === 0) return cli.io.out('no matching skills\n');
      const blocks = renderBlocks(hits, { ...(cli.io.columns !== undefined && { columns: cli.io.columns }), color: cli.io.color === true });
      const io = opts.pager ? cli.io : { ...cli.io, key: undefined };
      await pageBlocks(io, blocks, footer(hits.length, total));
    });
}
