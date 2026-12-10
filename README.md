# myharness

A persistent multi-agent harness with a desktop app, Pi and Claude Code.

## Build your own

This source-only v1.5.1 release is paired with [BYOH v1.5.0](https://github.com/Build-Pilled/BYOH/tree/v1.5.0), whose spec and conformance suite are the contract. myharness and BYOH share major.minor; patch numbers are independent. Start with its [builder instructions](https://github.com/Build-Pilled/BYOH/blob/main/builder.md) and variation map. Keep this release in your source history and edit only what the interview changes; remove features you decline from the complete starting feature set.

There is no prebuilt Mac app. Build in the isolated Linux host; your Mac pulls, verifies and installs only with your approval.

## Local development

Use Node 26.12.1. Run plain `npm ci`; the project postinstall installs the locked
runtime for the Linux app and window tests. If you installed dependencies with
scripts disabled, run `node node_modules/electron/install.js` before those checks.
Then run `npm run typecheck`,
`npm test`, and `npm run build`. Start an isolated home with
`MYHARNESS_HOME=/absolute/disposable/home node packages/cli/bin/myharness.ts init`.
This code repository contains no starter crew. To install one, retain a BYOH
checkout in the isolated host and pass its `starter/` folder explicitly:
`MYHARNESS_HOME=/absolute/disposable/home node packages/cli/bin/myharness.ts init --starter /absolute/path/to/BYOH/starter`.
Use the BYOH checkout for the release paired with this source; see its builder
instructions. Existing home files are preserved.
Run `node packages/cli/bin/myharness.ts help` for the command reference.

The app and daemon are paired through the host connection. Never use a test home
as a live installation. Deployment, engine sign-in and host setup require the
person's explicit approval.

## Credits and notices

The Firstmate idea and implementation are borrowed from Kun Chen's Firstmate.
The starter crew lives only in BYOH; see [its starter notice](https://github.com/Build-Pilled/BYOH/blob/main/starter/NOTICE.md) for the MIT notice and Lavish credit. That notice accompanies the starter files, not this code tree.
Literata and Recursive retain their OFL notices in `packages/app/assets/fonts/`.
The completion sound is synthesized; its source is included beside it.

See [the home map](docs/layout.md), [app and host builds](docs/app-build.md),
and [command usage](docs/cli.md). The VM tooling is in `vm/`.
