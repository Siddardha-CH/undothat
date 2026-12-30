// Tests must never touch the real home folder. Import this first.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
process.env.HOME = process.env.USERPROFILE = fs.mkdtempSync(path.join(os.tmpdir(), "undothat-home-"));
// Windows keeps a folder in use for a moment after a program in it has ended, and Node doesn't retry that by itself.
export function sweep(dir) {
  for (let i = 0; ; i++) try { return fs.rmSync(dir, { recursive: true, force: true }); } catch (e) {
    if (process.platform !== "win32" || !/^(EBUSY|EPERM|ENOTEMPTY|EACCES)$/.test(e.code)) throw e;
    if (i > 40) return; // it is only a temporary folder
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100);
  }
}
process.on("exit", () => sweep(process.env.HOME));
