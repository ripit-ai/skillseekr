# Per-registry download limit

## Why

The download of a GitHub registry's tarball is capped at 100 MB (`MAX_DOWNLOAD_BYTES` in `src/sources/github.ts`).
The cap protects the user's machine from a huge or hostile repo: the whole download is held in memory. Some real
registries are over it: `github/awesome-copilot`'s tarball is 113.7 MB, mostly website GIFs, with 16 MB of skills, so
`update` refuses it with `source/too-large`. The owner wants a per-registry setting to raise the limit.

## Goals

- A `github` registry in the user's own config can raise its download limit.
- Included (untrusted) registries files cannot raise it: whoever writes such a file must not decide how much the user
  downloads.
- When the limit is hit, the error says how to raise it.

## Non-goals

- A setting on `github-registry` / `http-registry` include entries (their single-file fetch has its own small limit).
- A global limit for all registries.
- Downloading only the registry's `skills_dir` (GitHub has no per-folder tarball; per-file API fetches hit rate limits).

## Approaches

1. **Local config only (chosen by the owner).** The setting is honoured only on entries in the local config. A
   registry that comes from an included file is raised by adding the same repo to the local config with the setting.
2. Included files too, up to a hard ceiling. Team files could fix a big repo for everyone, but the file's author
   would decide how much each user downloads.
3. Raise the hard-coded cap for everyone. Simplest, but every registry gets the larger cap and the next big repo
   needs another release.

## Design

- **Setting:** `max_download_mb` on `github` entries: an integer from 1 to 2048 (MB, 1 MB = 1024 × 1024 bytes),
  default 100. A value outside the range is a config error like any other schema error.
- **Local config:** the value is the byte cap for that repo's tarball download.
- **Included files:** the value is ignored, the default is used, and the entry gets a warning
  `config/untrusted-download-limit` saying to set it in the local config instead (same pattern as the untrusted
  env-var auth warning). The registry still loads.
- **Shared repos:** when several registries share a repo/ref, the download already goes through the local-config
  entry if there is one (`pull.ts`: `fetcher = trusted ?? first`), so its limit is the one used.
- **Unpacked size:** the extraction cap becomes 5 × the download limit, never below today's 500 MB.
- **Error message:** `source/too-large` names the limit actually used and says: set `max_download_mb` for this
  registry in your config to raise it.
- **Docs:** README registry section documents the setting and that included files cannot set it.

## Left to the builder

Where the ignore-and-warn happens (config load vs. resolve), how the limit is passed to the fetcher, and test layout.
