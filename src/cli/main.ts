#!/usr/bin/env node
import { printableLines } from '../printable.js';
import { readFileSync, realpathSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { Command, CommanderError } from 'commander';
import { defaultContext, type Ctx } from '../context.js';
import { createEngine, type Engine } from '../engine.js';
import { keyAction } from './pager.js';
import { registerAllow } from './commands/allow.js';
import { registerBlock } from './commands/block.js';
import { registerInstall } from './commands/install.js';
import { registerKeys } from './commands/keys.js';
import { registerList } from './commands/list.js';
import { registerMcp } from './commands/mcp.js';
import { registerOutdated } from './commands/outdated.js';
import { registerRegistries } from './commands/registries.js';
import { registerRemove } from './commands/remove.js';
import { registerScan } from './commands/scan.js';
import { registerSearch } from './commands/search.js';
import { registerShow } from './commands/show.js';
import { registerSign } from './commands/sign.js';
import { registerDoctor } from './commands/doctor.js';
import { registerSetup } from './commands/setup.js';
import { registerUpdate } from './commands/update.js';
import { registerValidate } from './commands/validate.js';
import { CliError, type Cli, type Io } from './output.js';

export type { Io } from './output.js';

/** Command registrars, in help order. */
export const commands: Array<(program: Command, cli: Cli) => void> = [
  registerSetup, registerSearch, registerShow, registerInstall, registerRemove, registerList, registerOutdated,
  registerUpdate, registerBlock, registerAllow, registerRegistries, registerDoctor, registerScan, registerValidate, registerKeys, registerSign, registerMcp,
];

function version(): string {
  try {
    const here = dirname(fileURLToPath(import.meta.url));
    const v = (JSON.parse(readFileSync(join(here, '..', '..', 'package.json'), 'utf8')) as { version?: unknown }).version;
    return typeof v === 'string' ? v : '0.0.0';
  } catch {
    return '0.0.0';
  }
}

export function buildProgram(ctx: Ctx, io: Io): Command {
  let engine: Engine | undefined;
  const cli: Cli = { ctx, io, engine: () => (engine ??= createEngine(ctx)) };
  const program = new Command('skillseekr')
    .description('find, inspect and install skills from registries')
    .version(version())
    .option('--config <path>', 'config file (default: $SKILLSEEKR_CONFIG or ~/.config/skillseekr/config.jsonc)')
    .option('--json', 'machine-readable output')
    .showHelpAfterError()
    .exitOverride()
    .configureOutput({ writeOut: (s) => io.out(s), writeErr: (s) => io.err(s) });
  program.hook('preAction', (_this, action) => {
    const path = action.optsWithGlobals().config as string | undefined;
    // R1: set on the injected ctx only (a copy of env), never on process.env.
    if (path) { ctx.env = { ...ctx.env, SKILLSEEKR_CONFIG: resolve(ctx.cwd, path) }; engine = undefined; }
  });
  for (const register of commands) register(program, cli);
  // Subcommands inherit the output and exit behaviour.
  const apply = (c: Command) => {
    for (const sub of c.commands) { sub.exitOverride().configureOutput({ writeOut: (s) => io.out(s), writeErr: (s) => io.err(s) }); apply(sub); }
  };
  apply(program);
  return program;
}

async function promptLine(question: string): Promise<string> {
  const rl = createInterface({ input: process.stdin, output: process.stderr });
  try {
    return await new Promise<string>((res) => {
      rl.once('close', () => res(''));
      rl.question(question, res);
    });
  } finally {
    rl.close();
  }
}

/**
 * Waits in raw mode (no Enter needed) for a key that `keyAction` maps to next or quit; ignored keys keep waiting.
 * Ctrl-C arrives as a byte, not SIGINT, and quits. Raw mode is always restored and the prompt cleared.
 */
async function rawKey(prompt: string): Promise<'next' | 'quit'> {
  const stdin = process.stdin;
  process.stderr.write(prompt);
  stdin.setRawMode(true);
  stdin.resume();
  try {
    for (;;) {
      const chunk = await new Promise<Buffer>((res) => stdin.once('data', res));
      const action = keyAction(chunk.toString('utf8'));
      if (action !== 'ignore') return action;
    }
  } finally {
    stdin.setRawMode(false);
    stdin.pause();
    process.stderr.write('\r\u001b[2K');
  }
}

/**
 * What the terminal allows: width and colour need stdout to be a terminal; paging also needs stdin (to read the key)
 * and stderr (where the prompt goes), so `2>/dev/null` or piped input never leaves search waiting on an unseen prompt.
 */
export function terminalCaps(t: { stdin: boolean; stdout: boolean; stderr: boolean; columns: number | undefined; noColor: string | undefined }):
  { columns?: number; color?: boolean; paging: boolean } {
  if (!t.stdout) return { paging: false };
  return { ...(t.columns !== undefined && { columns: t.columns }), color: !t.noColor, paging: t.stdin && t.stderr };
}

const caps = terminalCaps({
  stdin: process.stdin.isTTY === true, stdout: process.stdout.isTTY === true, stderr: process.stderr.isTTY === true,
  columns: process.stdout.columns, noColor: process.env.NO_COLOR,
});
const stdIo: Io = {
  out: (s) => { process.stdout.write(s); }, err: (s) => { process.stderr.write(s); }, prompt: promptLine,
  ...(caps.columns !== undefined && { columns: caps.columns }),
  ...(caps.color !== undefined && { color: caps.color }),
  ...(caps.paging && { key: rawKey }),
};

export async function main(argv: string[], deps: { ctx?: Ctx; io?: Io } = {}): Promise<number> {
  const io = deps.io ?? stdIo;
  const program = buildProgram(deps.ctx ?? defaultContext(), io);
  try {
    await program.parseAsync(argv, { from: 'user' });
    return 0;
  } catch (e) {
    if (e instanceof CommanderError) return e.exitCode === 0 ? 0 : 1;
    // Messages can carry ids and names from registries: each line is printed with control characters as \xNN.
    if (e instanceof CliError) { io.err(`error: ${printableLines(e.message)}\n`); return e.code; }
    io.err(`error: ${printableLines(e instanceof Error ? e.message : String(e))}\n`);
    return 2;
  }
}

function isEntryPoint(): boolean {
  try {
    return process.argv[1] !== undefined && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isEntryPoint()) process.exitCode = await main(process.argv.slice(2));
