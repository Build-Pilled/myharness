# App and host artifacts

For Linux app/host development and the real-window suite, run plain `npm ci`;
the project postinstall installs the locked Linux runtime. If dependency scripts
were intentionally disabled, run `node node_modules/electron/install.js` first.
The Mac artifact build below fetches its own checksum-checked Darwin Electron archive;
the artifact-only deploy command may still use `npm ci --ignore-scripts`.

Run `npm run build` on the Linux host for the daemon renderer and Electron shell,
then `npm run build:mac-app` for the Apple Silicon desktop artifact. `MYHARNESS_APP_OUT`
selects the output directory; default `out/`. Build tools are required on the host:
Node 26.12.1, npm, GNU tar and unzip. The checksum-checked signer is rcodesign 0.29.0;
Electron is the exact version from package-lock.json, using its official archive checksums.
Artifacts are `myharness.app.tar.gz` and `myharness.app.tar.gz.sha256`.
No build or signer is required on the Mac. Native OS verification remains necessary.
Bundle copies preserve symlink targets verbatim, including Electron's relative
framework links; the artifact must remain self-contained when moved off the build host.

The source-root interview.json answer display_name supplies the app display name;
without a record, it defaults to My Harness. The bundle remains myharness.app.
Its production profile is independently fixed at Application Support/myharness.
Pairing uses its owner-token file; the app never creates a daemon or migrates another profile.
The bundled clean-stop program uses ~/.local/bin/limactl for myharness-vm. It refuses
unknown daemon busy state and requires an explicit force action for running turns.

The vm directory contains the pinned host step, VM template and app pull helper.
The own-host shell uses one supervised SSH forward; it shows connection states and
last SSH output, retries failed startup only on Try again, and stops its child at quit.
The own-host variant exposes no Shutdown VM action. SSH verbose forwarding confirmation
is used to distinguish its own listening forward from another process on that port.

Helper property lists name their own existing Mach-O executable before signing.
The build fails on missing-executable signer diagnostics, even with a zero tool exit.
Linux signs but does not verify. The Linux rcodesign verify command gave the same
CMS error for an invalid bundle with broken framework links and a corrected bundle
that passed Apple's check, so it provided no signal and is not run by the builder.
Pinned signing, archive checksum checks and missing-executable failures remain required.
On the Mac, Apple's `codesign --verify --deep --strict` is mandatory and blocking
before installing or launching the app. A successful host build or signing log is
not a substitute for that check; stop if it fails.
