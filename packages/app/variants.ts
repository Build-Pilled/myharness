import { existsSync,readFileSync } from "node:fs";
const interview = new URL("../../interview.json",import.meta.url);
const displayName = existsSync(interview) ? JSON.parse(readFileSync(interview,"utf8")).answers?.display_name : "My Harness";
if (typeof displayName !== "string" || !displayName.trim() || [...displayName.trim()].length>64 || /\p{Cc}/u.test(displayName)) throw new Error("Invalid display_name");
export interface HostVariant {
  name: string;
  ownHost?:boolean;
  bundleId: string;
  installDest: string;
  icon: { icns: string; png: string; tray: string };
  daemonUrl: string;
  vmHome: string;
  sshAlias: string;
  tokenFile: string;
  vmTokenPath: string;
}

export const HOST: HostVariant = {
  name: displayName.trim(),
  bundleId: "local.myharness.app",
  installDest: "/Applications/myharness.app",
  icon: { icns: "host.icns", png: "host.png", tray: "host-tray.png" },
  daemonUrl: "http://127.0.0.1:7797",
  vmHome: "/home/myharness-user/.myharness-home",
  sshAlias: "myharness-ssh",
  tokenFile: "owner-token",
  vmTokenPath: "/home/myharness-user/.myharness-home/secrets/owner-token",
};

export interface HostRuntime {
  name: string;
  ownHost?:boolean;
  daemonUrl: string;
  vmHome: string;
  sshAlias: string;
  tokenFile: string;
  vmTokenPath: string;
  iconPng: string;
  iconTray: string;
}

export const hostRuntime = (v: HostVariant = HOST): HostRuntime => ({
  ownHost:v.ownHost, name: v.name, daemonUrl: v.daemonUrl, vmHome: v.vmHome, sshAlias: v.sshAlias, tokenFile: v.tokenFile, vmTokenPath: v.vmTokenPath, iconPng: v.icon.png, iconTray: v.icon.tray,
});
