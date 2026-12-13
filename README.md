# @sdegongzuo/dsh-rtk

```
git clone https://github.com/sdegongzuo/dsh-rtk
```

Then add `"@sdegongzuo/dsh-rtk": "link:<path to the clone>"` to the profile's
`dependencies`, put `@sdegongzuo/dsh-rtk` in its `dsh.profile.bundles`, and run
`pnpm install` in the profile directory.

Shortens `bash` and `pwsh` results after the command has run. C1: the command, the session log, and the tool card keep exactly what the model wrote. C2: the original text stays retrievable. C3: nothing starts for short output; one `rtk pipe` may run for long output that matched a known command.

## Why the canonical value

DSH freezes and logs `exec.arguments` before `tools/execute`, so replacing the command leaves the log showing one command while another ran. This plugin filters the result instead.

The result is replaced through the canonical `value`, not `content`: a program calling a shell tool receives `value`, and the pipeline refuses a decision carrying both. Replacing `value` makes the pipeline re-render the content from it, so the model and any program both see the short text.

## Three levels

| Level | Condition | Action | Cost |
|---|---|---|---|
| 1. Pass through | shorter than `minChars`, failed tool, non-text blocks, tool outside `tools` | untouched | 0 ms, no process |
| 2. Semantic | long successful output matching command and shape | Cargo tests run in process, other filters use `rtk pipe` | Cargo budget 10 ms including storage, external timeout up to 200 ms |
| 3. Generic | everything else, or level 2 refused/passthrough | in-process ANSI strip, progress drop, blank collapse, dedupe, line cap | 0 ms |

C5, C6, C7. Failed commands always pass through. Cargo tests bypass generic filtering even when semantic filtering is disabled. Other successful commands fall back to generic filtering if no filter matches or an external filter fails, times out or saves less than 10%.

### Semantic filters (measured on rtk 1.3.0)

| Filter | Command | Compresses | On failure |
|---|---|---|---|
| `cargo-test` | `cargo test` | drops only explicit passing test names, keeps warnings and suite totals | no |
| `pytest` | `pytest` | 12-item session -> 1 line | no |
| `git-diff` | `git diff` | drops `index`/`---`/`+++` headers, adds `+N -M` | no |
| `find` | `find`, `fd` | 200 paths -> grouped by directory with counts | no |
| `vitest` | `vitest`, `pnpm test`, `npm test` | passing run -> `PASS (n)` | no |

Passthrough filters (`grep`, `rg`, `go-test`, `tsc`, `mypy`, `ruff-check`, `git-status`) are deliberately absent: measured output equals input, so calling them only adds latency. C7. `git-log` is absent too: on a repo whose commits carry multi-paragraph bodies, rtk printed a few body lines of the newest commit with no hash, author, or date — less than the generic filter keeps. C6.

## What the generic filter does

| Step | Effect |
|---|---|
| ANSI strip | removes terminal colour and cursor sequences |
| Progress drop | keeps the last segment of carriage-return updates and drops pure progress bars |
| Blank collapse | collapses runs of blank lines |
| Dedupe | collapses consecutive identical lines into `line  (xN)` |
| Line cap | over `maxLines`, keeps `headLines` + `tailLines` and marks the elided middle |

## What is never touched

C5: everything from the first of these lines onward is preserved byte for byte, because the Web client parses exit status from the end of the text: `[stderr]`, `[output truncated; full output: …]`, `[sandbox: …]`, `[timed out after …]`, `[stopped: …]`, `[killed by signal: …]`, `[exit code: N]`, `[still running after …]`, and DSH's own `(Omitted … Full formatted result stored at: …)` notice. A failed run whose stdout shows a build error (`error[E…]`, `could not compile`) never gets a semantic filter.

## Recovering the original

C2: each replacement requires a saved original and a retrieval path. If storage is disabled, unavailable or unsuccessful, the original stays visible. Changes below `spillMinBytes` pass through unless the generic line cap applies.

```
[rtk filter: 6292 -> 2878 chars (cargo-test). Full output: <path>. <retrieval hint>]
```

The model reads or greps that path for the unfiltered text. What is saved is the result as this plugin received it, which already includes DSH's own truncation: when a command prints more than DSH keeps (64,000 characters in the measured build), DSH drops the middle before any plugin runs, so the saved file holds DSH's truncated text, not the command's complete output.

## Limits

- A command that outlives the tool's timeout is moved to a background job by DSH. Its output is then read with `job_output`, which does not pass through `tools/post-execute`, so that output is not filtered.
- A result whose canonical value has no `stdout.text` is left untouched and no file is saved for it.
- `rtk gain` does not count these compressions, because the command itself never runs through `rtk`.

## Configuration

The plugin declares no configuration schema, so there is no settings form. Add fields to the plugin row's `config` in the profile patch:

| Field | Default | Meaning |
|---|---|---|
| `tools` | `["bash", "pwsh"]` | Tool names whose results are filtered |
| `minChars` | `512` | Shorter results are returned untouched |
| `semantic` | `true` | Enable level 2. When disabled Cargo tests pass through and other commands use generic filtering |
| `semanticFilters` | all five | Which filters may run; e.g. `["cargo-test", "pytest"]` |
| `pipeTimeoutMs` | `200` | External filter timeout in ms, capped at 200 (C3) |
| `maxLines` | `200` | Bodies longer than this are elided in the middle |
| `headLines` | `100` | Lines kept at the start |
| `tailLines` | `100` | Lines kept at the end |
| `stripAnsi` | `true` | Remove ANSI escape sequences |
| `dropProgress` | `true` | Drop progress bars and carriage-return updates |
| `dedupe` | `true` | Collapse consecutive identical lines |
| `spill` | `true` | Save the original text for recovery |
| `spillMinBytes` | `1024` | Removed bytes needed before the original is saved |
| `logStats` | `false` | Log every filtered result at info level |
