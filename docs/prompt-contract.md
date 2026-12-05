# Prompt contract

This file is the complete list of text Myharness may put in front of a model. If it is not here, Myharness does not send it. Changing this file is a design change and gets a version bump.

## 1. System prompt

The extension replaces Pi's system prompt with three parts, joined by one blank line each. Parts that are empty are omitted entirely, including their surrounding blank lines.

### Part 1: `SYSTEM.md`

The file `~/.myharness-home/bots/<id>/SYSTEM.md`, byte for byte, trailing whitespace trimmed. If the file is missing or empty, Part 1 is omitted; Myharness does not substitute a default persona.

### Part 2: the Myharness block

Rendered from this template. `{...}` placeholders are the only variable content. Lines marked "(leads only)" are omitted for a bot that leads no team.

```
## Myharness

You are the bot `{id}` ({name}). Your files are in {bot_dir}. Notes you keep for yourself belong in {bot_dir}/notes/; nothing there is loaded into your context. Temporary files belong in $MYHARNESS_WORKSPACE, a directory of this session's own that is not kept in git.

Bots you lead, reachable with send_message:                      (leads only)
- {member_id}: {member_description}                              (leads only, one per roster member)

A user message that begins with a line in square brackets was not written by the person you work for: `[from <bot> · <session>]` is another bot, `[routine <name> · <time>]` is one of your routines, `[incident · <bot> · <session>]` reports that a bot's run failed. Messages without such a line are from the person. Your plain text reaches only your own transcript; another bot hears from you only through send_message.
```

The template above shows the lead framing. For a bot with an empty roster, omit the comma and clause beginning `` `[incident ``; its framing instead reads "`[routine <name> · <time>]` is one of your routines. Messages without such a line are from the person." The from/routine framing and the plain-text delivery sentence stay unchanged.

Line budget: three fixed nonblank lines; a nonempty lead roster adds one heading and one line per member (four fixed lines plus members). An empty roster adds nothing. Blank lines are not counted. The roster is the members of the team the bot leads, sorted by id. `{member_description}` is the member's `bot.toml description`, truncated at 200 characters.

A bot that is not a lead is never told about teams, rosters or other bots in its system prompt. It learns of another bot only from a message: one that bot sends, or one that names it (typically its lead's task). It can message any bot in its team without being told about it first only when that team has a lead (the team definition).

### Part 3: skills

Present only when the bot has at least one skill that is not manual (`disable-model-invocation: true`); manual skills are never listed. Rendered in the format Pi uses for its own skills section, so a bot's skills appear to the model exactly as they would in a plain Pi session. Myharness adds no words of its own to this part.

### What Claude Code adds

On the Claude Code engine (`claude-code/` models), Claude Code sends some text of its own alongside the prompt. Everything after the two fixed lines is exactly the prompt above. Rechecked on Claude Code 2.1.307; the subscription-account email behaviour below was measured on 2.1.287.

What Claude Code adds and Myharness cannot remove:

- **Two lines before the system prompt**: a billing header and "You are a Claude agent, built on Anthropic's Claude Agent SDK.". They are how Claude Code runs on a subscription.
- **Tool descriptions**: Claude Code's own descriptions and input schemas for its built-in tools (Read, Bash, Edit, Write, WebSearch, WebFetch, Glob, Grep). There is no way to replace them, so the only control is which tools a bot has (`tools` in `bot.toml`). They are the largest part of what Claude Code adds: about 1,800–2,500 tokens for the default set.
- **The "# Environment" message**, with the first user message: the working directory, whether it is a git repository, the platform, shell and OS version, the model's name, ID and knowledge cutoff, and today's date. On 2.1.307 it also instructs the model to treat downloaded files and extracted archives as untrusted: put each in a new empty directory, keep scripts separate, pass paths as arguments rather than running interpreters or build tools inside those directories, and run Python that reads them with `-I` to avoid planted modules being imported from script or current directories. The paragraph exempts code the user asked the model to build or run. This is Claude Code's safety guidance, not Myharness-authored text. The environment message is sent again in shorter form when the working directory changes.
- **The account's email address**: a `<system-reminder>` on the first user message ("The user's email address is …"), taken from the Claude Code login. Claude Code 2.1.287 has no way to turn it off that works with a subscription: only bare mode removes it, and bare mode cannot use a subscription login.
- **After compaction**: the complete continuation summary, including “read the full transcript at <path>” and “Continue the conversation…” lines, plus the native `<local-command-caveat>`, `<command-name>` / `<command-args>` and `<local-command-stdout>` records. These reach the model as context, not as new requests from the person.
- **Background-task notices**: when a command a bot started in the background finishes, Claude Code tells the model with a `<system-reminder>` message.

What Myharness turns off with environment variables on every launch (`launch()` in `packages/shared/src/engines/claude-code.ts`):

| Variable | Removes |
| --- | --- |
| `CLAUDE_CODE_DISABLE_ATTACHMENTS=1` | Claude Code's per-turn context notes: the `<total_tokens>` counter (repeated every turn), the bypass-mode guidance to work through Bash instead of Read, Edit and Write, the "The user hasn't heard from you in a while" nudge, and the `DeferredToolPlaceholder` tool. It also turns off Claude Code features Myharness does not use: plan mode, to-do reminders, IDE and diagnostics notes, skill listings and memory notes. |
| `CLAUDE_CODE_DISABLE_AUTO_MEMORY=1` | Claude Code's auto memory and its memory instructions. A replaced system prompt already leaves them out; this keeps them out if a later Claude Code version sends them some other way. |
| `CLAUDE_CODE_DISABLE_GIT_INSTRUCTIONS=1` | The Git and pull-request section of the Bash tool description, the commit and pull request attribution lines ("Co-Authored-By: …", "Generated with Claude Code"), and the git status snapshot sent when the working directory is a repository. How a bot commits belongs in its `SYSTEM.md`. |
| `CLAUDE_CODE_DISABLE_CLAUDE_MDS=1` (unless `context_files`) | CLAUDE.md files. |

Claude Code's default system prompt (its tone, text output, memory, session and context management sections) is never sent: `--system-prompt-file` replaces all of it. These variables are not documented by Anthropic. Check them against each new Claude Code version.

### Deliberately absent

- Tool usage guidelines: Pi's tool schemas carry their own descriptions.
- Date, time, operating system, user name, working directory: write them into `SYSTEM.md` if a bot needs them. (Claude Code adds some of these itself; see above.)
- Memory instructions, note-taking instructions, "remember" instructions.
- Delegation policy, which teammate a task should involve, communication style, escalation rules: these belong in `SYSTEM.md`.
- Lists of bridges or contacts. A bot knows whom it has talked to from its own sessions.
- Descriptions of the app, of sessions, of forking, of routines, of git: bots that configure bots load the `myharness-config` skill; other bots never hear about any of it.
- Myharness-authored safety boilerplate and prompt-injection warnings. Pi does not add them either; Claude Code adds its own untrusted-downloads guidance in the `# Environment` message described above.

### What Pi adds after compaction

Pi wraps its stored summary in its own compaction prefix and suffix. Myharness displays that text through Pi’s public `convertToLlm`, not a copy of its wrapper.

## 2. Message framing

A person’s text is a compact command when, after leading whitespace is trimmed, it begins with `/compact` followed by whitespace or end of text. The remaining text, trimmed (including multi-line instructions), goes only to the engine’s summarizer. It is never delivered as a person message. `/compactness`, mid-text mentions and framed bot/routine/incident messages are not commands.

Messages use native engine input. Individual automated messages carry the sender framing below; bot-only batches additionally use the versioned envelope described after the table. Person input is not given an automation framing line.

| Origin | First line |
| --- | --- |
| Person (app, `myharness say`, `myharness pi`) | none |
| Another bot (individual message) | `[from research · "T12 flaky login test"]` (the title of the sender's session) |
| Bot-only FIFO batch | `[bot-message batch v1]` followed by a JSON array of `{id,text}` items |
| Routine | `[routine heartbeat · 2026-09-30 06:06 +05:30]` |
| Incident | `[incident · research · "T1 course check"]` (the failed bot and the title of its session) |

Daemon-managed bot traffic uses a batch envelope when the recipient is busy, or when an idle dispatch contains multiple bot messages. The header is one line, followed by one JSON-array line. Each item's `id` is its stable bridge message ID and `text` is the complete original sender-framed message, including `[from <bot> · <sender session title>]` and its body, JSON-escaped without rewriting that text. The snapshot is FIFO; later arrivals belong to a later snapshot. A lone idle message keeps its original frame, and terminal-attached delivery remains the original mailbox text. Person/routine routing and batching are unchanged. Native Claude steering may wrap the envelope in a system reminder; that engine-owned wrapper does not change the embedded sender identity into person input. Native transcript/app/search/export readers retain the original sender labels. See [input delivery](input-delivery.md) for pickup/unknown-delivery semantics. No system-prompt text or hook is changed by this envelope.

A person's message that begins with `/skill:<name>`, for a skill the bot has, is replaced by that skill's body in Pi's `<skill name="…" location="…">` block, followed by the rest of the message. Pi does this on its engine; on Claude Code, Myharness does the same.

A person's message sent from the app with annotations (text they selected in bot replies, each with an optional comment) ends with this block, after what they typed and a blank line, or is only this block when they typed nothing. It comes before any `Attached files:` list. Items are numbered in the order they were made. `{time}` is the reply's local time label: clock time for today (`1:23 PM`), with an English `MMM DD` date for other days (`Oct 04, 1:23 PM`), adding the year before the calendar anniversary last year (`Oct 04 2025, 1:23 PM`), as in the chat display rules. It is left out with its `at` when the reply has no timestamp. `{opening}` is the reply's first four words, with `…` when it goes on. The selection is quoted with whitespace collapsed. The occurrence part appears only when the selected text occurs more than once within that reply or post text. Its context is up to 40 characters on each side, with the selection in brackets and `…` where it was cut. The block adds no indentation. `Selected:` is alone on its line, followed by the quoted selection on the next line (with the optional occurrence/context suffix). A nonempty comment follows a blank line and `Comment:` on its own line; the user’s comment text is included verbatim, preserving its own whitespace and line breaks. An item with no comment omits the Comment part entirely. Items are separated by a blank line. Positions on screen are never sent.

```
<annotations>
The user annotated text shown in this chat. Each item gives the exact text they selected, then their comment about it. An item with no comment still means the user is pointing at that text.
{n}. In your reply at {time} starting "{opening}":
Selected:
"{selected text}" (occurrence {k} of {count}; context: "…{before}[{selected text}]{after}…")

Comment:
{comment}
</annotations>
```

Reply and post items share one numbering and one block. A post item names the author and canonical link, and includes the full fetched post text captured at annotation time (whitespace collapsed). Only the post text is selectable, not the author, date, counts, photos or Open on X link. A selection spanning a card and anything outside its text is rejected. Post items use this shape, with the same optional occurrence/context suffix on the quoted selection and the same line-break-only structure as reply items:

```
{n}. In the X post by @{handle} (https://x.com/{handle}/status/{id}):
Post: "{full post text, whitespace collapsed}"
Selected:
"{selected text}" (occurrence {k} of {count}; context: "…{before}[{selected text}]{after}…")

Comment:
{comment}
```

For messages from bots and routines, the rest of the message is the sender's text, untouched. Myharness never appends instructions such as "reply to the sender".

An incident is delivered only to the failed bot's team lead: to its `reply_to` session if that belongs to the lead and still exists, otherwise to the lead's "Team incidents" inbox. If there is no lead (including a lead's own failure), nobody receives an incident. A lead already told of a delivery failure by `send_message` receives no duplicate incident. The failed marker is still updated, and at most three incidents per failed session per hour are delivered.

An incident is a message Myharness writes entirely. It states facts and nothing else; what the lead does about it belongs in its `SYSTEM.md`:

```
[incident · {bot} · "{title}"]
Run failed ({bot}, session "{title}"): turn returned an error.   (or: message could not begin a turn / process exited before the turn finished)
Error detail: {error summary}                                  (when there is one)
Request: "{last message to it, without its framing line}"       (when there is one)
Last reply ({bot}): "{its last reply}"                          (when there is one)
Session incidents in the last hour: {n}.                       (from the second on)
```

The error, request and reply summaries omit paired triple-backtick blocks, collapse whitespace and are limited to 300 characters (including a trailing ellipsis when shortened). A native bot batch uses its last original message as the request.

Introductions (`[introduction · {lead}]`) were retired in 0.5. Sessions from before then may still contain them; the app keeps rendering their framing.

Forking adds nothing: a forked session contains the source history as Pi copied it, and the next message in it is whatever the person types.

## 3. Tool surface

| Condition | Tools Myharness adds |
| --- | --- |
| No roster, no bridges, no MCP servers | none |
| In a team with a lead (as lead or member), or at least one bridge | `send_message(to, text, session?, new_session?)` |
| MCP servers listed | one tool per MCP tool with direct exposure, named `mcp__<server>__<tool>` (subject to the engine’s name sanitization and length limits), description from the server |

A bot that gains its first bridge while a session is running gets `send_message` registered at that point.

On the Claude Code engine the same tools come from Myharness's MCP server, so the model sees them as `mcp__myharness__send_message`, with the same description and parameters.

Tool descriptions, which are the full text the model sees for them:

> **send_message**: Send a message to another bot you can reach. Delivery is asynchronous: the reply, if any, arrives later as a message in this session. Use `new_session` with a short title to start a new thread with that bot, for work that should run on its own. Without `session` or `new_session` the message continues the one thread this session already has with that bot (a reply goes back where the work came from); if there is none, or several, nothing is sent and the result says what to do.

Pi's `promptSnippet` and `promptGuidelines` are not used, so registering this tool does not change the system prompt text.

The extension also registers the command `/myharness-fork` for the daemon's use. Commands are not tools; the model never sees it.

## 4. Tool results that Myharness writes

- `send_message` success: `Delivered to research, session "T12 flaky login test".`
- `send_message` error: names the problem and the bots this bot can reach, for example `You cannot message "reviewer". You can message: firstmate, research.`
- `send_message` with neither `session` nor `new_session`, when this session has no thread with the receiver: `Not sent: this session has no thread with dev yet. Start one with \`new_session\` and a short title, or name an existing session of dev with \`session\`.`
- `send_message` with neither, when several sessions of the receiver answer this one: `Not sent: several sessions of dev answer this session (0199a3c4-0000-7000-8000-000000000001 "T21", 0199a3c9-0000-7000-8000-000000000002 "T22"). Name one with \`session\`, or start a new one with \`new_session\`.`

Writes to configuration files return Pi's normal `write`/`edit` results. Myharness observes them for attribution and adds nothing.

## 5. Version

Contract version 24. 4 added `[incident · …]`; 5 added the session workspace line (`$MYHARNESS_WORKSPACE`); 6 added `/skill:<name>` expansion; 7 (0.5) removed `introduce` and the `[introduction · …]` framing, and gave `send_message` to every bot in a team; 8 (0.5) made a message either continue an existing thread or start one with `new_session` (no standing `from <sender>` session), with a new `send_message` description and the "no thread" and "several sessions" results. 9 adds auto-reply framing, the two fact lines and the Myharness block explanation. 10 turns off Claude Code's per-turn context notes, auto memory and git instructions, and lists what Claude Code still adds (including the account's email). 11 exempts runs whose consumed inputs are all auto-replies, limiting the safety net to one hop, child to parent. 12 excludes routine-origin parent sessions from auto-reply delivery. 13 adds the optional per-message `auto_reply` boolean to both tool surfaces; `false` exempts that bot message from automatic forwarding without changing framing or stopping real replies. 14 adds the `<annotations>` block that the app appends to a person's message with annotations. 15 stops auto-replies from runs of a bot that leads a team; the framing and fact lines are unchanged. 16 reverses 12: a routine-origin parent session (or its live continuation) receives auto-replies again, and the routine-session sentence is removed from §2; a lead's runs still never auto-reply (15). 17 raises the roster description limit from 160 to 200 characters. 18 limits team-granted `send_message` to teams with a lead; a team without one is display-only and grants no tool or reach. 19 removes auto-replies: the `[auto-reply · …]` framing and fact lines, the Myharness block clause and the `auto_reply` parameter of `send_message`; it adds one sentence to the Myharness block: "Your plain text reaches only your own transcript; another bot hears from you only through send_message." 20 adds the person’s `/compact [instructions]` control operation and documents the native compaction summary and command records the engines add. 21 limits incident delivery to the failed bot's team lead and includes the incident framing clause only for bots with a nonempty lead roster. 22 adds X post annotation items with full post text and a neutral opening line shared by every annotations block. 23 changes annotation items to unindented labels and values on separate lines, blank lines between items and before comments, verbatim comment text, and no Comment part for items without a comment. 24 documents the untrusted-downloads paragraph Claude Code 2.1.307 adds to the `# Environment` message; that revision did not change Myharness's own text.

Later changes landed without a version bump: `0ef2c37` rewrote the model-facing incident template (§2), and `ad29b81` documented dated annotation reply-locator times (§2). The contract version remains 24. The daemon writes the contract version into each session's metadata, but version 24 alone cannot distinguish the original templates from these later changes; use the repository revision as well when identifying the exact text that produced a transcript.
