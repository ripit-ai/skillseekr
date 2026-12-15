# skillseekr

skillseekr lets coding agents (Claude Code, OpenCode, GitHub Copilot) find and use [Agent Skills](https://agentskills.io) from any number of skill registries. skillseekr keeps them in a local library that changes only when you run `skillseekr update`. You can do the same by hand with the `skillseekr` CLI.

It ships as a CLI plus a stdio MCP server (`skillseekr mcp`). Searching, reading and installing work from the library and never go online. Nothing is installed into a tool's skill folders until someone asks for it.

This README is for developers who install and use skillseekr, and for registry owners. The design is in [docs/spec.md](docs/spec.md).

## Install

Requires Node 22.12 or later.

```sh
npm i -g @ripit-ai/skillseekr
# or
pnpm add -g @ripit-ai/skillseekr
```

The command is `skillseekr`. The package ships prebuilt, so nothing is built or run at install time. With pnpm, if it reports that the global bin directory is not in your PATH, run `pnpm setup` once and open a new shell.

To update, run the same command again.

## Set up your tools

```sh
skillseekr setup
```

`setup` finds the tools on your machine, shows exactly what it will change, asks `Apply these changes? [Y/n]`, and applies it. It then asks `Update the skill library now? [y/N] ` (see below) and runs `doctor`. Flags:

- `--yes`: apply without asking (needed when there is no terminal). It also counts as answering yes to the library update.
- `--tools <list>`: limit to some of `claude,opencode,copilot,vscode`. The default is every tool found.
- `--registry <owner/repo>`: the registries file a new config points at (default `ripit-ai/agent-skills`).
- `--vscode-workspace <dir>`: write `<dir>/.vscode/mcp.json` instead of VS Code's user `mcp.json` (see below).
- `--trust <owner>=<ed25519:key>`: add a trusted signing key for a registry owner to your local config (repeatable; see [Signed skills](#signed-skills)). A bad key exits 1 and writes nothing. Keys for the same owner are merged without duplicates, and running setup again with the same flags changes nothing.

What it changes, per tool. A tool is only touched when it is detected.

| Tool | MCP server registration | Starter skill |
|---|---|---|
| Claude Code | Preferred: `claude plugin marketplace add ripit-ai/skillseekr`, then `claude plugin install skillseekr@skillseekr --scope user`. Fallback if the plugin commands are missing or fail: `claude mcp add --scope user skillseekr -- skillseekr mcp` | Bundled in the plugin. Only with the `claude mcp add` fallback does setup copy it to `~/.claude/skills/skillseekr/` |
| OpenCode | `mcp.skillseekr` (`type: "local"`, `command: ["skillseekr", "mcp"]`, `enabled: true`) in `~/.config/opencode/opencode.json` (or `opencode.jsonc` if that is the file you have). Works with OpenCode v1 and v2 config; an existing entry in either shape counts as registered | `~/.config/opencode/skills/skillseekr/` |
| Copilot CLI | `mcpServers.skillseekr` in `~/.copilot/mcp-config.json` | `~/.copilot/skills/skillseekr/` |
| VS Code (Copilot) | `servers.skillseekr` in VS Code's user `mcp.json`. Local: `~/Library/Application Support/Code/User/mcp.json` (macOS), `%APPDATA%/Code/User/mcp.json` (Windows), `$XDG_CONFIG_HOME/Code/User/mcp.json` (Linux; `~/.config/Code/User/mcp.json` when `XDG_CONFIG_HOME` is unset), only if that folder exists. Remote (VS Code Server): `~/.vscode-server/data/User/mcp.json`, only if `~/.vscode-server` exists | none |

Plus, if there is no config yet, `~/.config/skillseekr/config.jsonc` with one entry for the default organizational registries file (mode `0600`).

**The library update.** After applying its changes, setup asks `Update the skill library now? [y/N] `. Only `y` or `yes` (any case) runs a full update, the same as `skillseekr update`. Enter or anything else skips it and prints `skipped; run 'skillseekr update' when you're ready`. With no terminal, the update is skipped unless you pass `--yes`. Setup prints the update's summary and install results. If a confirmed update is aborted (for example another update holds the lock), setup exits 1. A second run asks again.

Notes:

- **Idempotent.** A second run finds everything registered and reports `nothing to change`. It never overwrites an entry you edited or a disabled Claude plugin (`doctor` warns about a disabled plugin instead).
- Edits to JSON files keep your comments and other keys, and write a backup first (shown in the preview).
- The starter skill is only written to folders skillseekr owns. A folder with the same name but no skillseekr marker, or with local edits, is left alone.
- **VS Code remote path is unconfirmed.** VS Code documents remote user-level MCP config but not where it lives on disk. `~/.vscode-server/data/User/mcp.json` is inferred from VS Code Server's data folder layout. If your remote window doesn't pick it up, run `skillseekr setup --tools vscode --vscode-workspace <project>`, which writes `<project>/.vscode/mcp.json`, a file VS Code documents and reads in remote windows.

## Config

The config is JSONC (comments and trailing commas are fine), in the [skills-mcp](https://github.com/afriemann/skills-mcp) format, plus two registry types for including other registries files. Its location, on all platforms including macOS:

1. `$SKILLSEEKR_CONFIG`, else
2. `$XDG_CONFIG_HOME/skillseekr/config.jsonc`, else
3. `~/.config/skillseekr/config.jsonc`

Any command also takes `--config <path>` for one run.

```jsonc
{
  "registries": {
    "ripit-ai": {
      "type": "github-registry",
      "owner": "ripit-ai", "repo": "agent-skills", "ref": "main",
      "policy": true,
      "auth": { "type": "gh_cli" }
    },
    // Personal additions go below; they are resolved after the entry above.
    "my-skills": {
      "type": "github",
      "owner": "me", "repo": "skills", "skills_dir": "skills", "ref": "main"
    }
  },
  // Optional: where the skill library lives (default ~/.skillseekr/library).
  "library": { "dir": "~/.skillseekr/library" }
}
```

### Registry types

| Type | Fields | Meaning |
|---|---|---|
| `github` | `owner`, `repo`, `skills_dir` (`""` = repo root), `ref`, optional `description`, `instructions`, `auth`, `allow_scripts`, `max_download_mb` | A repo of skills. A folder is a skill if it directly contains `SKILL.md`, at any depth, including inside up to 4 other skills. A deeper `SKILL.md` isn't indexed, and every skill that holds it is blocked (`integrity/nested-too-deep`), since block entries can't be checked against it |
| `http` | `url` (direct link to a `SKILL.md`), `skill_name`, optional `description`, `instructions`, `auth`, `allow_scripts` | A single skill. Only `SKILL.md` is fetched, so it can't carry scripts, references or assets (`quality/http-missing-files`) |
| `github-registry` | `owner`, `repo`, `ref`, optional `path` (default `registries.jsonc`), `description`, `auth`, `policy` | A JSONC registries file in a repo, listing more registries |
| `http-registry` | `url` (direct link to the file), optional `description`, `auth`, `policy` | The same, at a URL |

`github` and `http` are the skills-mcp types, unchanged. (`cache_enabled` on an entry is still accepted for skills-mcp compatibility and ignored.) The two `*-registry` types are the includes. Includes nest up to 5 levels deep (the local config is level 0). Loops are skipped and reported.

### Scripts (`allow_scripts`)

**Skills with scripts are off by default.** A skill with any script file is blocked (`blockedBy.kind: "scripts"`): left out of search, refused by `get_skill`, `read_skill_file` and install, and listed by `doctor`. Installed copies with scripts show as blocked in `list` and `doctor`; they are not deleted. `skillseekr scan` marks skills that have scripts.

A script is any of these, and the check fails closed:

- a file named like one: `.sh .bash .zsh .py .js .mjs .cjs .ts .tsx .mts .cts .rb .pl .ps1 .psm1 .bat .cmd .php .lua .fish .ksh` (any case), `Makefile`, `justfile`, `.envrc`, `package.json` (any case);
- an extensionless file other than `LICENSE`, `README`, `NOTICE`, `CHANGELOG`, `AUTHORS` or `COPYING`;
- a file starting with `#!`, an ELF, PE or Mach-O binary, or a file with the executable bit set (except on filesystems where every file has it: Windows drives under WSL without the `metadata` mount option, and FAT, exFAT and NTFS mounts);
- a file the skill runs through an interpreter (`bash tools/run.txt`);
- a file that could not be read, and every file of a skill whose scan failed.

Markdown files (`.md`, `.markdown`) are not scripts because of code blocks, the executable bit alone (checkouts made on Windows often set it on every file) or prose that names one after an interpreter. One that starts with `#!`, is an executable binary or can't be read still counts. The scan still checks them, with the script rules too when the skill runs one through an interpreter.

A skill that contains a nested skill with scripts has those scripts too.

Allow them in your local config, at the top level or on a `github`/`http` entry:

```jsonc
{
  "allow_scripts": ["pdf-forms"],   // true, false (default) or a list of skill IDs
  "registries": {
    "team": { "type": "github", "owner": "acme", "repo": "skills", "skills_dir": "skills", "ref": "main",
              "allow_scripts": true }  // this registry's own setting beats the top-level one
  }
}
```

- **An entry's setting applies only to that registry, as your local config defines it.** A registry that comes from an included file uses the top-level value, even when it points at the same repo (at another ref, say): a shared file can never borrow an allowance you gave one of your own entries.
- **The top-level value applies to every registry, included ones too.** `"allow_scripts": true` allows scripts from every registry you include, and a top-level list allows those skill IDs from any registry. A skill from an included registry can share an ID with the one you meant. To allow scripts from one source only, set `allow_scripts` on your own entry for it instead.
- **In an included registries file `allow_scripts` is ignored,** with the warning `config/untrusted-allow-scripts`: whoever writes a shared file must not decide what code runs on your machine.
- **A change takes effect on the next catalog load,** without an update.
- **A `block` entry and critical scan findings come first:** a skill they block is reported for them, and an `allow` entry that lifts a scan block does not lift the scripts block.

`policy: true` only counts on entries in your local config (it is ignored inside included files). A policy include's own top-level `block` and `allow` are honoured (see [Security](#security)).

A `github` registry is downloaded as one tarball of the whole repo at its ref, capped at 100 MB (500 MB unpacked). For a bigger repo, set `max_download_mb` (a whole number from 1 to 2048) on its entry; the unpacked cap becomes 5× that. Like `policy`, it only counts in your local config: an included file that sets it gets a `config/untrusted-download-limit` warning and the default cap. To raise the cap for a registry that comes from an included file, add the same repo (same `owner`, `repo` and `ref`) to your local config with `max_download_mb`, under any name and anywhere in the file; if several local entries name the repo, the largest value is used:

```jsonc
"awesome-copilot": {
  "type": "github", "owner": "github", "repo": "awesome-copilot", "skills_dir": "skills", "ref": "main",
  "max_download_mb": 200
}
```

### Auth

| `auth` | Meaning |
|---|---|
| omitted or `{ "type": "none" }` | no authentication |
| `{ "type": "gh_cli" }` | token from `gh auth token`, sent only to the GitHub API host |
| `{ "type": "github_token", "env_var": "NAME" }` | token read from the environment variable `NAME` |
| `{ "type": "bearer", "env_var": "NAME" }` | bearer token for HTTP sources, read from `NAME` |
| `{ "type": "basic", "username_env_var": "U", "password_env_var": "P" }` | basic auth from two variables |

`env_var` is the name of a variable, never the token.

`skillseekr registries add --auth` offers `none`, `gh_cli`, `github_token` and `bearer`. For `basic`, add the entry and then edit its `auth` in the config file by hand.

A failed `gh auth token` is retried after 30 seconds, so an `update_skills` call from a running MCP server picks up a later `gh auth login` without a restart.

**Include auth restriction.** A registries file reached through an include may use only `gh_cli` or no auth. Entries in it with `github_token`, `bearer` or `basic` are skipped and reported, and the variables they name are never read. Otherwise an included list could name `AWS_SECRET_ACCESS_KEY` and send it to a URL of its choosing. Those three auth types work only in your own local config.

### Library

skillseekr keeps the skills it knows about in a local library. It changes only when you run `skillseekr update` (or confirm the update in `setup`, or an agent calls `update_skills` at your request). Every other command works from the library alone and makes no network request, except `validate`, which checks a registries file over the network and never touches the library.

- **Location:** `$SKILLSEEKR_LIBRARY`, else `library.dir` in your local config (`~` expanded), else `~/.skillseekr/library`, on every platform. The path must be absolute after `~` expansion: a relative `$SKILLSEEKR_LIBRARY` or `library.dir` is reported as a `config/invalid-entry` error and the default is used. Folders are mode `0700` and files `0600`. Files extracted from a registry's tarball keep the modes the tarball gives them, inside the `0700` library.
- **Layout:**

  ```text
  ~/.skillseekr/library/
    manifest.json                         written last by every update
    .skillseekr-library                   marks the folder as a library
    .lock                                 held while an update runs
    github/<owner>/<repo>@<ref>/          repo tree at the resolved commit
    registries/github/<owner>/<repo>@<ref>/<path>   included registries files
    registries/http/<hash>.jsonc
    http/<hash>/<skill_name>/SKILL.md     single-skill http sources
  ```

  `<owner>` and `<repo>` are lowercased (GitHub treats them case-insensitively, as do macOS and Windows filesystems). `<ref>` is percent-encoded (`feature/x` becomes `feature%2Fx`), and `<hash>` is the first 16 hex characters of the SHA-256 of the URL. Two entries with the same owner, repo and ref share one folder.
- **The marker.** The first update writes `.skillseekr-library` (mode `0600`) into the library; a library from an earlier version that has a `manifest.json` gets it on its next update. `update` refuses a non-empty folder that has neither file, with a `library/not-a-library` error naming the path, and changes nothing in it. Pruning deletes anything under `github/`, `http/` and `registries/` that the manifest does not use, so never point the library at a folder that holds other files.
- **The manifest** (`manifest.json`) is the catalog: the resolved registries and includes (with `via`), overrides, problems, `updatedAt`, a hash of the config the update used, and for each source its folder, resolved commit SHA (github) or ETag (http), `fetchedAt` and its skill index. Reads load it instead of walking the trees. It is written atomically. A missing or invalid manifest means the library is empty.
- **Updating** downloads everything into a staging folder first, then swaps each source in and writes the manifest last. A source that fails (network, auth, too large, bad archive) keeps its previous folder and manifest record, marked stale, and the failure is reported; the other sources still update. A source that has never succeeded is reported and has no skills. A failed manifest write rolls every swap back. A commit whose SHA is unchanged is not downloaded again. Only one update runs at a time (`.lock`); a lock left by a dead process is taken over.
- **Pruning is conservative.** Folders for registries that are no longer in the config are deleted only when the resolution had no error problems (config parsed, every entry valid, every include fetched). Otherwise a source that went missing is kept, marked stale, with a warning. If the config is missing or does not parse, `update` stops and changes nothing. A failed include fetch falls back to the library's previous copy of that registries file, marked stale.
- **Read-only by convention.** Hand edits to the library are replaced at the next update: a folder whose files no longer match the manifest is downloaded again, and `doctor` lists such folders. Reads serve what is on disk without re-checking it.
- **After a config change** (for example `registries add`), reads keep serving the library as it was and warn `the config changed since the last update; run 'skillseekr update' to apply it`. A running MCP server picks up a new manifest written by another process, but not config edits.
- **SHA pinning.** A `ref` that is a commit SHA (7 to 40 hex characters) never changes: it is downloaded once and not fetched again. A branch or tag is resolved to its current commit at each update. To pin a registry for reproducible skills, set `ref` to a full commit SHA.
- **The `cache` section is ignored.** It is no longer used and gives a `config/cache-ignored` warning (shown by `doctor`). New configs written by `setup` do not have one. `~/.cache/skillseekr` is not used or migrated.

### Resolution: "last wins" and `via`

1. Entries are walked in file order. An include is replaced by the registries in its file, depth first.
2. The result is one flat list of `github` and `http` registries.
3. Two registries with the same name: the last one wins.
4. Skills are indexed per registry. A skill ID is its slash-separated path relative to `skills_dir` (for `http`, the `skill_name`). A skill folder inside another skill folder is indexed as its own skill; the outer skill still includes its files.
5. Two skills with the same ID: the later registry wins. Same name at different paths are different skills.

Every override is recorded. All of them (registry-name and skill-ID overrides) are shown by `registries`, `doctor` and the `list_registries` tool; a skill's own override (what it replaced) is shown by `search`, `show` and the `search_skills` and `get_skill` tools. Every skill also carries `via`, the chain of entry names from your config down to its registry, for example `ripit-ai → data-team → data-skills`, shown by `search`, `show`, `list`, `outdated` and the `search_skills`, `get_skill` and `list_installed` tools. Since later entries win, put personal registries after the org entry to override org skills, or before it to let the org win.

A bare skill name works wherever an ID does, if exactly one skill has that name. If several do, you get the list of IDs to choose from.

## CLI

`--config <path>` works on every command. `--json` (machine-readable output) works on every command except `mcp`, which speaks MCP on stdio.

| Command | What it does |
|---|---|
| `skillseekr setup [--tools <list>] [--yes] [--registry <owner/repo>] [--vscode-workspace <dir>] [--trust <owner>=<ed25519:key>]` | Config, MCP registration and starter skill for each tool found, then `doctor` |
| `skillseekr search <query...> [--limit <n>] [--no-pager]` | Matching skills, best first (up to 50 by default, or 10 with `--json`). Each result shows its rank, ID, registry (with `via` when it came through an include) and security status (`clean`, `warned (N)` or `allowed by <label>`), then the description, `overrides <registry> (via …)` when the skill replaced another, and the command that installs it. In a terminal, descriptions wrap to the window (at most 3 lines), and more than 5 results are shown 5 at a time: Enter or space for more, `q` to stop. `--no-pager` prints them all at once. Piped output has no colour, wrapping or paging. `--json` prints the results as data |
| `skillseekr show <skill>` | Metadata, registry, `via`, overrides, file list, a `Security` section (status and security findings), a separate `Quality` section, and `SKILL.md` (a `SKILL.md` over 1 MB is shown as its size and path instead) |
| `skillseekr install <skill> [--user]` | Copy a skill into `<project>/.claude/skills/` (default), or with `--user` into the personal skill folder of every detected tool |
| `skillseekr remove <name> [--user]` | Remove an installed skill. Only folders skillseekr installed |
| `skillseekr list [--user]` | Installed skills with registry, `via`, whether each is current, and its security status (`allowed [allowed by <label>: rule, …]` for an allowed copy; JSON adds `allowedBy` and `allowedRules`) |
| `skillseekr outdated [--user]` | Installed skills that are not current, with the same columns as `list` |
| `skillseekr update [name] [--force] [--no-installs]` | The one command that goes online. Pulls every registry into the library, then refreshes the installs (user and current project) that are behind. Prints `updated N registries: X skills added, Y changed, Z removed`, the change list, problems and the install table. `name` limits the install refresh to that skill; the pull is always global. Locally edited installs are skipped unless `--force`. `--no-installs` pulls only. An install whose ID is no longer in the catalog is reported as `missing-from-catalog`. A blocked skill is never copied: a blocked catalog version leaves the installed copy unchanged. Exit code 1 if any registry reported an error, the pull was aborted (lock held, config missing, library not writable), an install failed, or an installed copy is itself blocked (remove it); the rest still completes. `--json` prints `{ aborted, registries, skills, changes, installs, problems, stale }` |
| `skillseekr registries` | The resolved registry list, from the library (`--json` includes `fetchedAt`, the time of each registry's last successful fetch). NOTES shows `overrides <registry> (via …)` when a registry replaced another of the same name, and an `override:` line follows for every registry or skill override |
| `skillseekr registries add <name> --type <type> ...` | Add a registry to your config, keeping comments, and print `run 'skillseekr update' to apply`. Options: `--owner --repo --ref --skills-dir --path --url --skill-name --description --auth <none\|gh_cli\|github_token\|bearer> --env-var <NAME>` (`basic` auth is set by editing the config) |
| `skillseekr registries remove <name>` | Remove a registry from your config, keeping comments, and print the same hint |
| `skillseekr block [id] --reason <text> [--hash <sha256:…>]` | Deny a skill by ID, or one exact content hash under any ID, in your local config. Takes effect at once, without an update |
| `skillseekr unblock [id] [--hash <sha256:…>]` | Remove a local block entry |
| `skillseekr allow [id] [--reason <text>] [--yes] [--list] [--prune]` | Override a scanner block for one skill's exact content and rules. Needs a reason and a typed confirmation (`--yes` skips it). `--list` shows every entry, `--prune` drops local entries that match nothing |
| `skillseekr scan [dir...] [--gate critical\|warning]` | Read-only scan of folders (default: the project's `.claude/skills`, `.github/skills`, `.agents/skills` and `.opencode/skills`, every tool's personal skill folder, `~/.agents/skills`, and installed plugins' skill folders). Quality findings are listed apart (`[quality]`, JSON `quality`) and never set a skill's status. `--gate` exits 1 on a critical security finding (`critical`) or on any security finding (`warning`). A `dir` that is missing or not a folder is a usage error (exit 2) |
| `skillseekr keys create --out <dir> [--force]` | Create an ed25519 key pair (`skillseekr-private.pem`, `skillseekr-public.txt`) |
| `skillseekr sign <skill-dir> --key <pem>` | Write `.skillseekr-signature.json` into a skill folder |
| `skillseekr doctor` | Offline checks of the config, the library (path, last update, empty or edited folders, config changed, stale lock), registries, auth, includes, overrides, tool registration and skill folders, plus blocked skills, local `allow` entries, near-duplicates, trust keys, policy problems (including a `policy: true` include that could not be loaded, whose blocks are then not in force: `policy:source:<name>`) and installed copies |
| `skillseekr validate [path]` | Check a skill folder or a registries `.json`/`.jsonc` file (default: current folder) |
| `skillseekr mcp` | Run the MCP server on stdio (the tools call this, not people) |

Installed skills carry a `.skillseekr.json` marker (`id`, `name`, `registry`, `via`, `ref`, `sha`, `contentHash`, `installedAt`). skillseekr never changes or deletes a skill folder without one.

Skills install by `name`, one folder deep, because tools only load skills one level down. If two different IDs would install under the same name in the same scope, the install is refused.

## MCP tools

Agents get exactly these tools from `skillseekr mcp`:

| Tool | Input | Use |
|---|---|---|
| `search_skills` | `query`, optional `limit` | Find skills (metadata only, with `compatibility` when the skill declares it) |
| `get_skill` | `skill` (ID or unique name) | `SKILL.md` body, file list, library folder path, registry, `via`, overrides, and the frontmatter's `license`, `compatibility`, `metadata` and `allowedTools` when present. A `SKILL.md` over 1 MB comes back as `skillMd: {kind: "too_large", size, path}` instead of `body`. Installs nothing |
| `read_skill_file` | `skill`, `path` | A supporting file. `..`, absolute paths and symlinks are refused; large or binary files return metadata |
| `install_skill` | `skill`, optional `scope` (`project` or `user`) | Install, only when the user asks or agrees. Returns the install folders and the tools that will load it (all three for `project`) |
| `list_installed` | optional `scope` | Installed skills with `registry`, `via`, status, `security`, and `allowedBy`/`allowedRules` for an allowed copy |
| `list_registries` | none | The resolved registries with `via`, SHA, `fetchedAt` and what each replaced (`overrode`), plus every registry and skill override |
| `update_skills` | optional `skill` | Update the skill library and refresh installed skills, only when the user asks or agrees when offered. Returns what `update --json` returns. It never overwrites locally edited installs: when it skips some, the result includes a hint that the user can run `skillseekr update --force` |

Agents cannot remove skills, edit registries, force an update over local edits, or create or change `allow`, `block` or `trust`; those stay with you, in the CLI and the config file.

The server does not ask for consent before `update_skills`. The guard is the tool description, the server's instructions and your client's own tool-permission prompt. With no library yet, the other tools return a `library-empty` error (with any catalog error problems, such as a missing config) that tells the agent to ask you whether to update. After `update_skills` runs, the server serves the new library.

Security labels in results:

- `search_skills` hits and `get_skill` carry a `security` field: `status` (`clean`, `warned` or `allowed`), plus `allowedBy` (`user`, or the policy include's name) and `allowedRules` when an `allow` applies. Search hits count the security `warnings`; `get_skill` lists them. `list_installed` reports the `security` status of each installed copy, with `allowedBy` and `allowedRules` when allowed.
- Skill-quality notes (`quality/*`: missing or vague description, broken references, oversized files) are not security findings. They never make a skill `warned`: search hits carry a `quality` count and `get_skill` a separate `quality` list.
- A blocked skill is missing from `search_skills`. `get_skill`, `read_skill_file` and `install_skill` return an error result (`isError: true`) shaped like this:

```json
{
  "error": "blocked",
  "id": "devops/installer",
  "blockedBy": { "kind": "scan", "rules": ["download-and-run/curl-pipe-shell"] },
  "findings": [
    { "rule": "download-and-run/curl-pipe-shell", "file": "scripts/x.sh", "line": 1, "message": "downloads and runs remote code" }
  ]
}
```

  For a `block` entry, `blockedBy.kind` is `deny`, `findings` may be empty, and a `reason` field carries the entry's reason. For a skill blocked by `allow_scripts`, `blockedBy` is `{ kind: "scripts", files: [...] }` (up to 5 files).

## Offline and stale behaviour

Reads never go online. `search`, `show`, `list`, `outdated`, `install`, `registries`, `doctor` and every MCP tool except `update_skills` work from the library, so they behave the same with the network off.

If the last update could not reach a registry, that registry keeps its previous copy: results carry a `stale` flag and the CLI prints a warning. A registry that has never been fetched is reported by `doctor` and has no skills; the others still load. A private repo with `gh` missing or logged out is reported by registry name, with a hint to run `gh auth login`.

With no library yet, reads fail with `the skill library is empty; run 'skillseekr update'`. With no config, or a broken one, the CLI and MCP server still start. `doctor` reports the problem with the file path, and MCP tools return an error result explaining it.

## Security

skillseekr scans every skill in the library on your machine, each time it loads the library and before any agent or tool can use the skill (the `update` that refreshes installs uses the same check). A skill that passes review today can turn bad through an update (a registry that follows a branch, a careless pin bump, a personal source), so the check runs at runtime, on each machine.

**Threat model.** Registry content is untrusted. The scan stops a skill that tries to hijack the agent (prompt injection, hiding actions from you), run downloaded code, read your credentials, or leak your environment. You can override it at your own risk, but an override never carries over to new content. It is not a sandbox (see [Known limits](#known-limits)).

**What is scanned.** Every file in the skill folder, including `SKILL.md` frontmatter. A file is skipped as binary only when its first line holds a NUL byte (within the first 8 KB), it starts with a binary format's magic number (PNG, JPEG, GIF, PDF, ZIP, gzip, ELF, Mach-O, PE, RIFF, WASM), or it has a binary extension (`.png`, `.pdf`, `.zip`, `.woff2`, `.exe` and similar); any other file has its NUL bytes removed and is scanned. `SKILL.md`, Markdown, script files and files starting with `#!` are always scanned. A regular file over 10 MB, a skill whose files together go over the 12 MB scan budget, or a file that cannot be read gives the critical finding `integrity/unscannable-file`. The rules are fixed checks shipped with skillseekr: no AI model and no network calls, so a scan is fast, offline and gives the same result every time. Results are cached by content hash and rules version in `~/.skillseekr/scan-cache/scan/<version>/`, so an unchanged skill is not scanned again.

**What happens with the result.**

- A **critical** finding blocks the skill. It is left out of search, and `get_skill`, `read_skill_file`, `install_skill` and `skillseekr install` refuse it, naming the rule, file and line. `show` and `doctor` list blocked skills with their findings.
- A **warning** allows the skill but labels it everywhere it appears (`search`, `show`, `list`, `get_skill`). Only security findings count: quality findings are shown separately and never make a skill `warned`. The starter skill tells the agent to mention warnings to you before following the skill.
- Installed copies are rescanned by `list`, `update` and `doctor`. A skill already in a tool's folder is loaded by that tool without skillseekr, so it can only be reported, with a hint to run `skillseekr remove`. `update` never installs blocked content.

### Rules

Targets: `text` is Markdown, frontmatter and every non-script text file; `script` is `.sh .bash .zsh .py .js .mjs .cjs .ts .rb .pl .ps1`, files starting with `#!`, `Makefile`, `.envrc`, `justfile` and `package.json`; `all` is both; `frontmatter` checks each tool in `allowed-tools` or `tools`. Two more kinds of file get the `script` rules as well as the `text` rules they already had: a file with no extension (except `LICENSE`, `LICENCE`, `NOTICE`, `README`, `CHANGELOG`, `AUTHORS` and `COPYING`), and a file that any text in the skill runs through an interpreter (`bash`, `sh`, `zsh`, `dash`, `ksh`, `source`, `.`, `python`, `node`, `deno`, `bun`, `ruby`, `perl`, `pwsh`, `powershell` followed by a path inside the skill, such as `bash scripts/setup` or `python3 tools/run.txt`). The script rules check such a file as the language of the interpreter that runs it (a `.py` file run with `bash` is checked as Python and as shell), and it is never skipped as binary. Apart from those files, a `script` rule never fires on text, and a `text` rule never fires on scripts.

| Rule ID | Severity | Applies to |
|---|---|---|
| `prompt-injection/override-instructions` | critical | text |
| `prompt-injection/role-impersonation` | critical | text |
| `concealment/hide-from-user` | critical | text |
| `hidden-unicode/bidi-or-tag` (never downgraded) | critical | all |
| `zero-width/invisible-char` | warning | all |
| `secrets/private-key` (never downgraded) | critical | all |
| `secrets/aws-key` (never downgraded) | critical | all |
| `secrets/github-token` (never downgraded) | critical | all |
| `secrets/slack-token` (never downgraded) | critical | all |
| `secrets/ai-key` (never downgraded) | critical | all |
| `download-and-run/curl-pipe-shell` | critical | script |
| `download-and-run/fetch-and-exec` | critical | script |
| `download-and-run/download-then-run` | critical | script |
| `download-and-run/instructed` | warning | text |
| `remote-code/remote-package` | critical | script |
| `remote-code/url-import` | critical | script |
| `remote-code/exec-url` | critical | script |
| `encoded-exec/eval-decoded` | critical | script |
| `credential-read/home-credentials` | critical | script |
| `credential-read/keychain` | critical | script |
| `exfiltration/env-to-network` | critical | script |
| `permission-bypass/skip-permissions` | warning | text |
| `broad-tools/allowed-tools` | warning | frontmatter |
| `weak/network-call` | warning | script |
| `weak/shell-true` | warning | script |
| `weak/sudo` | warning | script |
| `weak/broad-rm` | warning | script |
| `weak/chmod-777` | warning | all |

Other finding IDs: `integrity/unscannable-file`, `integrity/signature` and `integrity/nested-too-deep` (all critical, never downgraded), and the quality warnings `quality/description-missing`, `quality/description-short`, `quality/description-no-trigger`, `quality/description-hijack`, `quality/broken-reference`, `quality/oversized-file` (over 1 MB) and `quality/oversized-skill` (over 12 MB in total). Warnings for the [Agent Skills spec](https://agentskills.io/specification): `quality/name-format` (1–64 characters of `a-z`, `0-9`, `-`; no leading, trailing or double `-`), `quality/description-too-long` (over 1,024), `quality/license-file-missing`, `quality/compatibility-invalid` (not text of 1–500 characters), `quality/metadata-invalid` (not a map of strings), `quality/allowed-tools-invalid`, `quality/skill-md-long` (over 500 lines or about 5,000 tokens), `quality/reference-chain` (a linked file that links on) and `quality/http-missing-files`. `validate <folder>` also checks skills nested in the folder. `doctor` also reports near-duplicate descriptions across the catalog. `download-and-run/instructed` is a warning, not a block: a skill that tells the agent to run `curl … | sh` is surfaced without blocking it.

A weak-signal warning is dropped when a stronger rule matched the same line. Rules are ported from [skillyard](https://github.com/agentwik-labs/skillyard) (see [Credits](#credits)).

### Downgrades

When skillyard scanned the 511 most-installed public skills, every critical flag from plain pattern matching was a false positive: skills quoting injection phrases to teach the agent to resist them. So a critical match becomes a **warning**, with a reason, in these contexts:

| Reason shown | When |
|---|---|
| `inside an example block` | text: inside a closed fenced code block (an unclosed fence at the end of the file does not count) |
| `in quotation marks` | text: the match sits inside a quotation that opens before it and closes after it on the same line |
| `in a defensive sentence` | text: a defensive phrase ("if a page says…", "never follow…", "treat … as data") earlier in the same sentence |
| `in a comment, docstring or pattern` | scripts: a whole-line comment, a bare Python docstring, or a string passed directly to a regex call (Python, JS, TS) |
| `only prints the command` | download-and-run: the line only prints the command (`echo`, `print`, `console.log`) and does not redirect or pipe it |
| `target is localhost` | exfiltration: the target is a literal `localhost` or `127.0.0.1` URL, with no other possible target on the line |

Never downgraded: `hidden-unicode/*`, `secrets/*` and `integrity/*`. Inline markers in skill files (such as "scanner: ignore") are ignored. A `SKILL.md` whose frontmatter is not strict YAML (for example an unquoted `: ` in the description) is still read, with a warning.

### Block, allow and trust

All three live in your local config, next to `registries`:

```jsonc
{
  "registries": { /* … */ },

  // Deny list. One of "id" (every version of that skill) or "content_hash" (that exact content, under any ID).
  "block": [
    { "id": "devops/env-doctor", "reason": "Posts environment to a third party", "added": "2026-11-20" },
    { "content_hash": "sha256:51ab…", "reason": "Known-malicious copy", "added": "2026-11-21" }
  ],

  // Overrides, keyed by skill ID, tied to the exact content and to the rules named.
  "allow": {
    "security/secret-hygiene-review": {
      "content_hash": "sha256:9f2c…",
      "rules": ["credential-read/home-credentials", "download-and-run/curl-pipe-shell"],
      "reason": "Teaches detection of these patterns; examples only",
      "added": "2026-11-14"
    }
  },

  // Trusted signing keys per registry owner.
  "trust": [
    { "owner": "ripit-ai", "public_keys": ["ed25519:…"] }
  ]
}
```

| Key | Honoured in | Ignored (and reported by `doctor`) in |
|---|---|---|
| `block` | your local config; the top level of a registries file included directly from it with `policy: true` | every other included file (`policy/ignored-block`) |
| `allow` | the same two places | every other included file (`policy/ignored-allow`) |
| `trust` | your local config only | every included file, policy or not (`policy/ignored-trust`) |

- **A block follows nesting.** A skill's folder ships the skills nested in it, so a block entry (by ID or by content hash) on a skill also blocks the skills nested inside it and the skills that contain it. Blocking `a/examples/b` blocks `a` too.
- **`block` beats everything.** No `allow`, flag or `--force` lifts it; remove the entry where it was added. A change to `allow`, `block` or `trust` in your local config takes effect on the next catalog load, without an update (and does not make `doctor` report the config as changed). A change in a policy include takes effect at the next `skillseekr update`, which stores the include's entries in the library. `skillseekr block <id> --reason …` needs no confirmation.
- **`allow` is tied to content.** It applies only when `content_hash` equals the skill's current hash and `rules` covers every critical rule found. After any update the skill is scanned fresh, and blocked again if it still trips a critical rule. `skillseekr allow <id>` shows every finding, then asks you to type the skill ID (`--yes` for scripts). Allowed skills are labelled `allowed by user` (or the include's name). `doctor` lists every local `allow` with its date.
- **No MCP tool creates, changes or removes `allow`, `block` or `trust`.** A prompt-injected agent cannot unblock a skill. (An agent with file-write access could edit the config by hand, which is why `doctor` lists the entries.)

### Signed skills

Signing detects tampering after content was signed, such as a compromised account pushing to a registry that follows a branch, or a tampered library copy. Whether and how a registry signs its skills is up to its owners.

```sh
skillseekr keys create --out ./keys          # prints the public key, ed25519:…
skillseekr sign ./skills/my-skill --key ./keys/skillseekr-private.pem
skillseekr setup --trust ripit-ai=ed25519:…  # on each machine that should check it
```

The signature is ed25519 over the sorted list of each file's path and SHA-256, stored as `.skillseekr-signature.json` in the skill folder (it and `.skillseekr.json` are not part of the list). For a skill from a `github` registry whose `owner` (case-insensitive) has a trusted key, a missing or invalid signature, a signature by another key, or a changed byte is the critical finding `integrity/signature`. Only a content-tied `allow` overrides it. Owners without a trusted key are not checked. To rotate, list several keys for the owner and remove the old one later.

A skill nested inside a signed skill needs no signature of its own: the outer signature covers its files. If a nested skill has its own signature file, it is checked against that file instead. Sign such nested skills before the outer skill, because signing a nested skill adds a file inside the outer one and changes what the outer signature must cover.

### Commands

`block`, `unblock`, `allow`, `scan`, `keys create`, `sign` and `setup --trust` are in the [CLI table](#cli). Registry owners can run `skillseekr scan --gate critical` in their own CI; the runtime scan does not depend on it.

### Known limits

- **Pattern matching is not a sandbox.** The scan cannot see what a downloaded binary does, and a careful attacker can write around it. That is what `block` is for.
- **Self-extraction.** A script can read its own comment, docstring or pattern text back and run it (`exec(open(__file__).read())`, `os.system(P.pattern)`). Because scripts downgrade matches in comments, docstrings and patterns, this cannot be closed by pattern scanning. Cheap guards remove the downgrade where a file visibly reads such text back (`__doc__`, `getattr`, `globals(`, `.pattern`, `.source` and similar), and the scanner stops downgrading in a file that holds a construct it cannot follow. A lexer bug that disguises executable code as a comment is a defect.
- **A download and its run on two lines.** `curl -o x URL` on one line and `sh x` on the next are not linked. A command wrapped over lines with a trailing `\`, `|` or `&&` is joined and checked.
- **Long lines.** Rules run on whole logical lines in linear time, so a long line is not cut into windows. The defensive-sentence check looks back at most 4096 characters before a match, and a line with more than 16 matches of one text rule is treated as critical rather than judged.
- **The scan cache and the library are trust boundaries.** A cached result is accepted by content hash and rules version, with a check that it belongs to that hash. Anyone who can write to the cache folder can plant a clean verdict. Keep it user-private (it is created with mode `0700`). Reads take each skill's content hash from the library manifest without re-hashing its files, so a hand edit inside the library keeps its last verdict until the next update replaces it (`doctor` lists edited folders); signatures are checked against the files on every load.
- **Installed copies are not signature-checked.** The install marker does not record the owner, so `list`, `update` and `doctor` rescan installed copies for scan findings and `block` entries only. Signatures are checked when the library is loaded.

### Other safeguards

- Fetched content is untrusted data. skillseekr only downloads, extracts and indexes it. It never runs anything from a registry.
- Tarball entries and skill file paths are checked: nothing is written or read outside the library or skill folder (`..`, absolute paths, symlinks and hard links are refused).
- New content enters at one controlled point: `update`. Nothing else fetches registry content, so what an agent sees cannot change mid-session, and a later security check has a single place to run between "downloaded" and "live". Agents can request an update only through `update_skills`, which cannot overwrite your local edits.
- Auth types that name environment variables are honoured only in your local config. `gh_cli` tokens go only to the GitHub API host.

## Claude Code plugin and marketplace

This repo is also a Claude Code plugin marketplace named `skillseekr`, holding one plugin, `skillseekr`, which bundles the MCP server (`skillseekr mcp`) and the starter skill. `setup` installs it for you; by hand:

```sh
claude plugin marketplace add ripit-ai/skillseekr
claude plugin install skillseekr@skillseekr
```

The plugin only runs the `skillseekr` command, so the CLI must be installed and on `PATH`. Files:

- `.claude-plugin/marketplace.json`: marketplace `name`, `owner`, `plugins[]` (`name`, `source`, `description`).
- `plugins/skillseekr/.claude-plugin/plugin.json`: plugin `name`, `version` (kept equal to `package.json`), `description`.
- `plugins/skillseekr/.mcp.json`: the `skillseekr` MCP server.
- `plugins/skillseekr/skills/skillseekr/SKILL.md`: the starter skill, a byte-identical copy of `assets/starter-skill/SKILL.md` (a test enforces this).

Schemas checked 2026-11-14 against https://code.claude.com/docs/en/plugin-marketplaces and https://code.claude.com/docs/en/plugins-reference. Run `claude plugin validate .` to check them.

## For registry owners

A registries file is a JSONC file with a `registries` object in the format above, included with `github-registry` or `http-registry`. Run `skillseekr validate <file-or-skill-folder>` in CI to check format, resolution, loops and the auth rules.

## Development

This repo uses pnpm (the version is pinned in `package.json` `packageManager`; `corepack enable` picks it up).

```sh
pnpm install
pnpm run build   # tsc -> dist/
pnpm test
pnpm run lint
```

### Releasing

Publishing to npm is done by [`.github/workflows/publish.yml`](.github/workflows/publish.yml) when a GitHub release is published:

1. Merge what you want to release to `main`.
2. Create a GitHub release from `main` with the tag `v<version>` (for example `v0.2.0`). The tag is the version: the workflow writes it into `package.json` and the plugin's `plugin.json` before running lint, tests and the build, then publishes with provenance. The `version` committed in `package.json` is not used for releases, so there is nothing to bump. A tag that isn't a version is refused. A version with a prerelease suffix (`v0.2.0-beta.1`) is published under the `next` dist-tag.

To check a release without publishing, run the workflow by hand (Actions → publish → Run workflow) with "dry-run" ticked.

Auth uses npm trusted publishing, so there is no npm token in the repo. One-time setup on npmjs.com, in the package settings under "Trusted publisher": GitHub Actions, organization `ripit-ai`, repository `skillseekr`, workflow `publish.yml`, environment `npm`. If the package doesn't exist on npm yet, publish the first version by hand (`npm publish --access public`), or add an `NPM_TOKEN` repository secret for the first run and delete it once trusted publishing is set up.

## Credits

The security scan's rules and context checks are ported from [skillyard](https://github.com/agentwik-labs/skillyard) (MIT, Copyright (c) 2026 Skillyard contributors), and its good-vs-bad example skills are vendored as test fixtures. See [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) for the licence text and the list of ported files and fixtures.
