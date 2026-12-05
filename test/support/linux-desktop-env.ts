import { mkdirSync } from "node:fs";
import { join } from "node:path";
export function linuxDesktopEnv(profile: string): NodeJS.ProcessEnv {
  if (process.platform !== "linux") return {};
  const env = {
    XDG_CONFIG_HOME: join(profile, "config"), XDG_CACHE_HOME: join(profile, "cache"),
    XDG_DATA_HOME: join(profile, "data"), XDG_STATE_HOME: join(profile, "state"),
  };
  for (const dir of Object.values(env)) mkdirSync(dir, { recursive: true });
  return env;
}
