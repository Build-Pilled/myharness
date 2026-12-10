# Home and source layout

`MYHARNESS_HOME` selects the harness data home, default `~/.myharness-home`.
`myharness init` creates its configuration and local instruction history.
`myharness init --starter <path>` copies a starter folder without replacing existing files.
The crew is supplied separately by BYOH's `starter/` folder, not this source tree.
It installs the bots, team, skills, executable `bin/myharness-task-db` and a single
home-root `NOTICE.md`. Bare `init` creates no crew or task database.

- `bots/<id>/`: bot.toml, SYSTEM.md, skills, routines, notes and runtime sessions.
- `teams/`, shared `skills/` and `mcp/`: editable instructions and definitions.
- `secrets/`: owner authentication and terminal ownership; never instruction history.
- `log/`: discovery, event logs and draft/input recovery, outside instruction history.
- `tasks/factory.db` and `tasks/task-edits.jsonl`: the crew's task store and human-edit journal.
- `session-archive/`: permanent tidy archive; tidy deletes the original work scratch.

The source is under `packages/`: cli, daemon, shared, pi-extension and app.
Use the desktop app with its paired host, not an unrelated local daemon.
Files read or edited through the app and local images are confined to the harness
data home; credential and Git paths are not served. Explicit file-link opens and
Copy path use the VM user home as their lexical boundary, including paths outside
the harness data directory. Opens go only to VM VS Code, never a Mac file handler
or shell; authored non-HTTP(S), non-file schemes invoke no program. New actions refuse existing names. Ordinary Save replaces the
captured file draft. A terminal owner excludes another native writer on that session.

Instructions are versioned, but runtime conversations and credentials are not a backup.
Never store irreplaceable work in session work directories. Deploy and host operations
are human-approved; development commands are not an automatic updater.

Task data is also excluded from instruction history. Recursive file listings filter
each child by its lexical and canonical boundary, including dangling links.

Roster descriptions are truncated at 200 characters. The bot editor shows a 200-character counter.

Changes keeps the list and diff previews bounded. Revert consent loads every affected path through owner `GET /changes/<sha>/files?offset=<n>` in pages of at most 100; each reply has `files` and, only when more remain, `next`. Confirm remains disabled until the complete list loads. A failed page has a Reload control; Cancel sends no revert.

The renderer exposes unnamed layout boxes through `data-layout` values:
`composer`, `transcript`, `tool-steps` and `tool-result`. A BYOH verification
mapping may select these data attributes for measurement; user actions still
use the spec's roles and accessible names. Each Tools destination exposes its
complete content as a main landmark named from its heading; no mapping is needed
for that page. The tool-steps box includes its top
spacing, so its height is the space it adds above the reply when opened.

The header bot mark is a button named Bot settings. It and the Configuration gear
open the current bot's settings panel and expose the same expanded state.
Bot action regions and queued-message cards use their stable ids as scopes.
Recorded model labels expose a Model group only when the displayed model changes.

Folder actions `Delete…` opens the in-app dialog `Delete folder`. Its warning
explains that sessions return to unfiled and neither sessions nor transcripts
are deleted. Cancel leaves the folder intact. Pending deletion keeps the dialog
open and disables its buttons; a failure stays visible for cancellation or retry.

All sessions has a separate non-archived count, a named dialog, Search sessions,
Origin and Include archived controls. Results have exact bot/UUID scopes with
Open and Session actions; Close or outside dismissal writes nothing. Row clicks
still open the exact result. Session actions and Folder actions name their menus.
Session Delete… opens the in-app Delete session confirmation with the irreversible
transcript warning, and names any unstarted Claude Code branches still reading it.
Cancel writes nothing; pending deletion guards Escape/duplicate requests, and a
failure remains visible for retry. The existing deletion endpoint is unchanged.

Assistant Markdown auto-links absolute VM-user-home paths and `~/` paths across
that whole home, not only the harness data directory. A generated file target
must pass the same lexical user-home, encoding/control and length guards as an
explicit file open. This is display-only: copying and archives keep literal text.

Active sessions is a named nonmodal dialog with expanded trigger state, Close
and UUID-scoped Open actions showing bot, session title and status. Context
figures are named read-only Context groups. Draft/sent image buttons are numbered
within their message or draft; compaction toggles keep their name independent of
engine/count detail and their record region carries the transcript entry id.
Eligible pointer-selected reply text exposes Annotate selection within the visible
scrollport, including when selecting a lower reply in a long transcript; it shares the
existing shortcut's draft path, with a named Annotation dialog and Annotations
tray. Dropping a member on a team's lead card retains that target team's id;
leads themselves remain non-draggable and first.

Each thread keeps its reading position for the life of the window: returning to a thread
scrolled up reopens at the same message and offset, a thread left at the bottom reopens at
the bottom, and a first open, a linked message, Find and sending from the composer take
precedence over a remembered position.
