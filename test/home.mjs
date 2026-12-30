// Tests must never touch the real home folder. Import this first.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
process.env.HOME = process.env.USERPROFILE = fs.mkdtempSync(path.join(os.tmpdir(), "undothat-home-"));
process.on("exit", () => fs.rmSync(process.env.HOME, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }));
