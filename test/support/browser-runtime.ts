import { accessSync, constants } from "node:fs";
export const browserPath = process.env.MYHARNESS_BROWSER ?? (process.platform === "linux" ? "/usr/bin/chromium" : "/Applications/Brave Browser.app/Contents/MacOS/Brave Browser");
export function browserSkip(): string | false {
  try { accessSync(browserPath, constants.X_OK); return false; }
  catch { return `Headless Chromium unavailable at ${browserPath}; install chromium or set MYHARNESS_BROWSER to an executable Chromium-family browser`; }
}
