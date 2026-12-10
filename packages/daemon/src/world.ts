import { loadAll, type BotConfig, type Problem, type Team, type MyharnessConfig } from "../../shared/src/config.ts";

export class World {
  readonly home: string;
  url = "";
  config!: MyharnessConfig;
  teams: Team[] = [];
  problems: Problem[] = [];
  private bots = new Map<string, BotConfig>();
  private lastGood = new Map<string, BotConfig>();
  botIds: string[] = [];

  constructor(home: string) {
    this.home = home;
    this.reload();
  }

  reload(): void {
    const all = loadAll(this.home);
    this.config = all.config;
    this.teams = all.teams;
    this.problems = all.problems;
    this.bots = all.bots;
    for (const [id, bot] of all.bots) {
      const invalid = all.problems.some((p) => p.file.includes(`/bots/${id}/`));
      if (!invalid) this.lastGood.set(id, bot);
    }
    this.botIds = [...all.bots.keys()];
  }

  bot(id: string): BotConfig | undefined {
    const invalid = this.problems.some((p) => p.file.includes(`/bots/${id}/`));
    return invalid ? this.lastGood.get(id) : this.bots.get(id) ?? this.lastGood.get(id);
  }

  allBots(): BotConfig[] {
    return this.botIds.map((id) => this.bots.get(id)!).filter(Boolean);
  }

  problemsOf(id: string): Problem[] {
    return this.problems.filter((p) => p.file.includes(`/bots/${id}/`));
  }
}
