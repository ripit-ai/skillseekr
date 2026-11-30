# Search output: readable results, install commands and a pager

## Why

`skillseekr search` prints a bare space-padded table: no header, descriptions that run to any length and wrap
across lines, security labels glued onto the end of the description, and no hint of how to install a result.
It is hard to read and gives you nothing to act on.

## Goals

- Each result is easy to read in an 80-column terminal and shows the command that installs it.
- Security status is visible at a glance and is never mixed into the description.
- More than 5 results are shown a page (5 results) at a time, in a terminal.
- Output to a pipe or file stays plain and complete for scripts; `--json` is unchanged.

## Non-goals

- Ranking and speed with thousands of skills. They are separate work (the catalog load, not the ranking, is what
  costs time at that size).
- A full-screen pager (scrolling back, searching inside the results).
- Changes to `show`, `list` or other commands.

## Approaches (the owner picked two-line rows)

1. **Two-line rows (chosen).** A header line per result (rank, ID, registry, status), then indented description and
   install lines. Readable descriptions even at 80 columns; longer output.
2. Single-row table with an INSTALL column. Dense, but the install command takes ~30 columns, so descriptions are cut
   to a few words on a normal terminal.
3. Single-row table with one install hint in a footer. Most room for descriptions, but the per-result command the
   owner asked for is not shown.

## Design

```
$ skillseekr search pdf

 1  pdf-forms        acme          clean
    Fill in and flatten PDF forms, including
    signatures and checkboxes
    → skillseekr install pdf-forms

 2  pdf-extract      acme/tools    warned (2)
    Extract tables and text from scanned PDFs
    → skillseekr install pdf-extract

2 results
```

- **Header line:** rank (right-aligned), skill ID, registry, status. ID and registry columns are aligned across the
  results shown. When a skill's `via` path differs from just its registry, the registry column shows the path
  (`org → acme`).
- **Status:** `clean`, `warned (N)` (N security warnings) or `allowed by <label>`. Blocked skills never appear in
  search, as today. Quality findings are not shown here (`show` has them).
- **Overrides:** a skill that replaced another gets an extra indented line, `overrides <registry> (via …)`.
- **Description:** whitespace collapsed, word-wrapped to the terminal width at the indent, at most 3 lines, then `…`.
- **Install line:** `→ skillseekr install <id>`, the exact command for that result.
- **Footer:** `N results`, or `showing 10 of 37; use --limit to see more` when the limit cut the list. This needs the
  number of matches, which `Catalog.search` doesn't give today; the catalog gains a way to report it.
- **Terminal vs pipe:** in a terminal, the width comes from the terminal and colour is used: bold ID, dim install
  line, status coloured (green/yellow/cyan). Colour is off when `NO_COLOR` is set or output is not a terminal. When
  output is not a terminal, the same blocks are printed without colour and descriptions are not wrapped or cut.
- **No results:** `no matching skills` (unchanged).
- `Io` gains the output's terminal width and whether colour is wanted, so tests can set both.

### Pager

```
 1  pdf-forms ...
 ...
 5  pdf-merge ...

-- 1-5 of 23 · Enter: next 5 · q: quit --
```

- Only when output is a terminal and there are more than 5 results to show. Otherwise everything is printed at once
  (pipes, files, `--json`, 5 or fewer results).
- After each page of 5, a prompt line on stderr: Enter (or space) shows the next 5, `q`, Esc or Ctrl-C stops. The
  keypress is read in raw mode, so no Enter is needed for `q`; the prompt line is cleared before the next page.
  The last page ends with the footer instead of a prompt.
- `--no-pager` prints everything at once in a terminal too.
- `--limit` still caps how many results are found. Its default goes from 10 to 50, since the pager keeps a long list
  readable. *(Builder's call; the owner may change it.)*
- Rank numbers continue across pages (6, 7, ...), and the ID column is aligned across all results, not per page, so
  pages line up.

Why built in rather than piping through `$PAGER`/`less` (like git): the owner wants a page of 5 results, not a
screenful of lines, and a built-in prompt works the same on macOS, Linux and Windows terminals without depending on
`less` being installed.

## Left to the builder

Exact colours, column padding, and how the ID column caps a very long ID (truncate with `…` past ~40 characters,
full ID still in the install line).
