import fs from "node:fs";
import childProcess from "node:child_process";
import net from "node:net";
import { syncBuiltinESMExports } from "node:module";
const deny = (name: string) => (..._args: unknown[]): never => {
  process.stderr.write(`FORBIDDEN SIDE EFFECT: ${name}\n`);
  throw new Error(`forbidden ${name}`);
};
for (const name of ["writeFileSync", "appendFileSync", "mkdirSync", "rmSync", "renameSync", "unlinkSync", "copyFileSync", "cpSync", "createWriteStream", "writeFile", "appendFile", "mkdir", "rm", "rename", "unlink", "copyFile", "cp"]) {
  (fs as any)[name] = deny(name);
  const asyncName = name.replace(/Sync$/, "");
  if (asyncName in fs.promises) (fs.promises as any)[asyncName] = deny(asyncName);
}
for (const name of ["spawn", "spawnSync", "exec", "execSync", "execFile", "execFileSync", "fork"]) (childProcess as any)[name] = deny(name);
net.Server.prototype.listen = deny("listen") as any;
syncBuiltinESMExports();
