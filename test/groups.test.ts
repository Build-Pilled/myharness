import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { Switchboard } from "../packages/daemon/src/switchboard.ts";
import { leadOf } from "../packages/daemon/src/incidents.ts";
import { installMessaging } from "../packages/pi-extension/src/messaging.ts";
import { loadAll, type Team } from "../packages/shared/src/config.ts";
import { assemblePrompt } from "../packages/shared/src/prompt.ts";
import { leadsOf, rosterOf, teammatesOf } from "../packages/shared/src/roster.ts";
import { MockLLM } from "./support/mock-llm.ts";
import { makeHome, REPO } from "./support/fixture.ts";

const mock = new MockLLM();

function validate(home: string, env: NodeJS.ProcessEnv) {
  return spawnSync(process.execPath, [join(REPO, "packages/cli/bin/myharness.ts"), "validate"], {
    env: { ...env, MYHARNESS_HOME: home },
    encoding: "utf8",
  });
}

test("a team without a lead parses and validates but grants the same roster, reach, and incident routing as no team", () => {
  const { home, env } = makeHome(mock, [{ id: "alpha" }, { id: "beta" }, { id: "solo" }], {
    teams: { group: { members: ["alpha", "beta"] } },
  });
  const all = loadAll(home);
  assert.deepEqual(all.problems, []);
  assert.deepEqual(all.teams, [{ id: "group", name: "group", members: ["alpha", "beta"] }]);

  const switchboard = new Switchboard({ world: { home, teams: all.teams } } as any);
  for (const bot of ["alpha", "beta"]) {
    assert.deepEqual(rosterOf(bot, all.teams), rosterOf("solo", all.teams), `${bot} has no roster`);
    assert.deepEqual(leadsOf(bot, all.teams), leadsOf("solo", all.teams), `${bot} has no lead`);
    assert.deepEqual(teammatesOf(bot, all.teams), teammatesOf("solo", all.teams), `${bot} has no teammates for reach`);
    assert.deepEqual(switchboard.reachable(bot), switchboard.reachable("solo"), `${bot} has no team-granted reach`);
    assert.equal(leadOf(bot, all.teams), leadOf("solo", all.teams), `${bot} has no incident route`);
  }
  assert.doesNotMatch(assemblePrompt(home, "alpha"), /\bbeta\b/, "a display-only group does not expose another member in the prompt");

  const valid = validate(home, env);
  assert.equal(valid.status, 0, valid.stderr);
  assert.match(valid.stdout, /OK: 3 bots, 1 team\./);

  writeFileSync(join(home, "teams", "malformed.toml"), "lead = \"\"\nmembers = []\n");
  assert.equal(loadAll(home).teams.some((team) => team.id === "malformed"), false, "an empty lead is not a second no-lead representation");
  const malformed = validate(home, env);
  assert.equal(malformed.status, 1);
  assert.match(malformed.stdout, /teams\/malformed\.toml: "lead" must be a non-empty string/);
});

test("a live Pi session removes and restores send_message as its team loses and gains a lead", () => {
  const { home } = makeHome(mock, [{ id: "lead" }, { id: "member" }]);
  const led: Team[] = [{ id: "crew", name: "Crew", lead: "lead", members: ["member"] }];
  let state = { teams: led };
  let active = ["read"];
  const handlers = new Map<string, Array<() => void>>();
  const pi = {
    registerTool: ({ name }: { name: string }) => { active.push(name); },
    getActiveTools: () => [...active],
    setActiveTools: (next: string[]) => { active = next; },
    on: (name: string, handler: () => void) => handlers.set(name, [...(handlers.get(name) ?? []), handler]),
  };
  const fire = (name: string) => { for (const handler of handlers.get(name) ?? []) handler(); };

  installMessaging(pi, { home, botId: "member", getState: () => state });
  assert.deepEqual(active, ["read", "send_message"]);

  state = { teams: [{ id: "crew", name: "Crew", members: ["lead", "member"] }] };
  fire("before_agent_start");
  assert.deepEqual(active, ["read"], "display-only membership deactivates a previously registered tool");

  state = { teams: led };
  fire("before_agent_start");
  assert.deepEqual(active, ["read", "send_message"], "restoring the lead reactivates the registered tool");
});

test("one-team membership is enforced across teams without leads", () => {
  const { home } = makeHome(mock, [{ id: "shared" }], {
    teams: { alpha: { members: ["shared"] }, beta: { members: ["shared"] } },
  });
  const all = loadAll(home);
  assert.deepEqual(all.teams.find((t) => t.id === "alpha")?.members, ["shared"]);
  assert.deepEqual(all.teams.find((t) => t.id === "beta")?.members, []);
  assert.ok(all.problems.some((p) => p.file.endsWith("beta.toml") && /"shared" is already in team "alpha"; a bot belongs to one team/.test(p.message)));
});

test("a team with a lead keeps its roster and reach", () => {
  const teams: Team[] = [{ id: "crew", name: "Crew", lead: "lead", members: ["alpha", "beta"] }];
  assert.deepEqual(rosterOf("lead", teams), ["alpha", "beta"]);
  assert.deepEqual(teammatesOf("lead", teams), ["alpha", "beta"]);
  assert.deepEqual(teammatesOf("alpha", teams), ["beta", "lead"]);
  assert.deepEqual(leadsOf("alpha", teams), ["lead"]);
  assert.equal(leadOf("alpha", teams), "lead");
});
