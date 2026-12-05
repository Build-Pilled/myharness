import { myharnessHome } from "../../shared/src/home.ts";
import { UsageError } from "./args.ts";
import { cmdBotNew, cmdInit, cmdLog, cmdMark, cmdPi, cmdPrompt, cmdValidate } from "./local.ts";
import { cmdActivity } from "./activity.ts";
import { cmdMcp } from "./mcp.ts";
import { cmdTidy } from "./tidy.ts";
import { cmdBots, cmdBridges, cmdConnect, cmdDaemon, cmdDisconnect, cmdFork, cmdNew, cmdRoutineRun, cmdRoutines, cmdSay, cmdSessions } from "./remote.ts";

import { commandHelp, input } from "./contracts.ts";

const HELP = `myharness: persistent, configurable bots on Pi and Claude Code

Setup
  myharness init [--examples]                create ~/.myharness-home (git repository); --examples adds the example crew
  myharness bot new <id> [--name N] [--description D] [--model M]
  myharness validate                         check every configuration file
  myharness prompt <bot>                     print the exact system prompt
  myharness mark <bot> [--light] [--size n]  print the bot's mark as SVG
  myharness log                              configuration history

Daemon
  myharness daemon [--port n]                run myharnessd in the foreground
  myharness bots                             bots, rosters, live sessions, unread

Sessions
  myharness new <bot> [--folder f] [--title t]
  myharness sessions <bot> [--folder f] [--all]
  myharness say <bot|team> [--session s] [--no-wait] <text>   default session: the most recent one; a team means its lead
  myharness fork <bot> <session> (--at entry | --before entry)
  myharness pi <bot> [session]               the engine's own terminal UI on a bot session (Pi's, or Claude Code's for claude-code/ models)
  myharness tidy [--days 15]                 archive sessions idle for more than that many days to
                                           <home>/session-archive/<date>/ (permanent; their work/ scratch is deleted)
  myharness tidy --list                      archived sessions
  myharness tidy --put-back <session id>     move one of them back (without its work/)

Connections between bots
  myharness bridges [bot]                    connections, who made them and why
  myharness activity [--since 24h] [--bot id] [--grep text] [--limit 50] [--full]
                                           every message between bots as one timeline, with session titles
  myharness connect <a> <b> [--note text]    connect two bots yourself
  myharness disconnect <a> <b>

Routines
  myharness routines [bot]                   routines, schedules, next occurrences
  myharness routine run <bot>/<name>         fire a routine now, enabled or not


Environment
  MYHARNESS_HOME                             defaults to ~/.myharness-home
`;

export async function main(argv: string[]): Promise<number> {
  const home = myharnessHome();
  try {
    if (!argv.length || ["help", "--help", "-h"].includes(argv[0])) {
      if (argv.length > 1) throw new UsageError("error: unexpected argument\nusage: myharness --help");
      process.stdout.write(HELP);
      return 0;
    }
    const { name, args, help } = input(argv);
    if (help) { console.log(commandHelp(name)); return 0; }
    switch (name) {
      case "init":
        cmdInit(home, args);
        return 0;
      case "bot new":
        cmdBotNew(home, args);
        return 0;
      case "validate":
        return cmdValidate(home);
      case "prompt":
        cmdPrompt(home, args);
        return 0;
      case "mark":
        cmdMark(home, args);
        return 0;
      case "log":
        cmdLog(home);
        return 0;
      case "pi":
        return await cmdPi(home, args);
      case "mcp":
        return await cmdMcp(home);
      case "daemon":
        return await cmdDaemon(home, args);
      case "bots":
        await cmdBots(home);
        return 0;
      case "new":
        await cmdNew(home, args);
        return 0;
      case "sessions":
        await cmdSessions(home, args);
        return 0;
      case "tidy":
        cmdTidy(home, args);
        return 0;
      case "say":
        await cmdSay(home, args);
        return 0;
      case "fork":
        await cmdFork(home, args);
        return 0;
      case "bridges":
        await cmdBridges(home, args);
        return 0;
      case "activity":
        cmdActivity(home, args);
        return 0;
      case "connect":
        await cmdConnect(home, args);
        return 0;
      case "disconnect":
        await cmdDisconnect(home, args);
        return 0;
      case "routines":
        await cmdRoutines(home, args);
        return 0;
      case "routine run":
        await cmdRoutineRun(home, args);
        return 0;
      default:
        throw new UsageError(`unknown command "${name}". Run myharness help.`);
    }
  } catch (err) {
    if (err instanceof UsageError) {
      console.error(err.message.startsWith("error:") ? err.message : `error: ${err.message}`);
      return 2;
    }
    console.error(`myharness: ${(err as Error).message}`);
    return 1;
  }
}
