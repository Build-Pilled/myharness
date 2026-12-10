# Command reference

Run `myharness help` or `myharness <command> --help`.
The executable is `packages/cli/bin/myharness.ts`; the deployment launcher is `bin/myharness`.
Fork requires exactly one of --at and --before with a nonempty message entry.
Tidy stores its permanent archive inside the selected home, never a Mac login job.

`myharness init [--starter <path>]` creates the home and local Git history.
Bare `init` creates only the empty scaffold; it does not find or download a crew.
Pass an absolute or calling-directory-relative path to BYOH's `starter/` folder
(use the shell to expand `~`). `--starter=<path>` is also accepted. Existing
files and executable bits are preserved; `README.md` and `myharness.toml` at the
source root are not copied. The source is checked before any home write;
a missing, non-directory, unreadable or overlapping source fails with one
`error: starter folder ...` line and exit 1. Neither folder may contain the other,
including through existing parent symlinks. OS copy failures are reported too,
but copying is not transactional. Successful starter installation ends the
Created/Updated line with ` with the starter crew`. `--examples` is no longer a
flag; it, a missing value and an empty value are usage errors (exit 2).

Invalid command syntax exits 2. Runtime failures, including a terminal handoff
refused because its session is busy, exit 1. A successful terminal launch returns
the native engine's exit code. A surviving Pi terminal retries registration after
transport loss during a daemon restart; an explicit authentication or ownership
refusal stops mailbox listening and remains visible in the terminal.
