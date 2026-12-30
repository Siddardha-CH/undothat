import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// A copy of the project at some moment needs what git leaves out: installed packages and local settings.
// They are linked, not copied. Anything a tool writes next to them, such as a cache, stays in the copy.
export function outfit(root, dir, { secrets = true, real = false } = {}) {
  const link = (from, to) => { try { 
    if (process.platform === "win32" && fs.statSync(from, { throwIfNoEntry: false })?.isFile()) fs.copyFileSync(from, to); // there, only folders can be linked without special rights
    else fs.symlinkSync(from, to, "junction");
  } catch (e) { if (e.code !== "EEXIST") throw e; } };
  const inside = (p, of) => p === of || p.startsWith(of + path.sep);

  function packages(from, to) {
    fs.mkdirSync(to, { recursive: true });
    for (const e of fs.readdirSync(from, { withFileTypes: true })) {
      const a = path.join(from, e.name), b = path.join(to, e.name);
      if (/^\.(vite|cache|vitest|parcel-cache)/.test(e.name)) continue; // caches describe the present, not this moment
      if (e.name[0] === "@" && e.isDirectory()) { packages(a, b); continue; }
      // A package that is really part of this project must come from the same moment.
      let real = a;
      if (e.isSymbolicLink()) { try { real = fs.realpathSync(a); } catch { continue; } }
      const own = real !== a && inside(real, root) && !real.slice(root.length).split(path.sep).includes("node_modules");
      link(own ? path.join(dir, path.relative(root, real)) : a, b);
    }
  }

  // Some tools refuse linked packages. Give them real files that share the disk space: a clone where the disk can, else a hard link.
  let way = fs.constants.COPYFILE_FICLONE_FORCE;
  function put(a, b) {
    if (way !== "link") try { return fs.copyFileSync(a, b, way); } catch (e) { if (!way) throw e; way = "link"; }
    try { fs.linkSync(a, b); } catch (e) { if (e.code !== "EXDEV" && e.code !== "EPERM" && e.code !== "EMLINK") throw e; way = 0; fs.copyFileSync(a, b); }
  }
  function tree(from, to) {
    fs.mkdirSync(to, { recursive: true });
    for (const e of fs.readdirSync(from, { withFileTypes: true })) {
      const a = path.join(from, e.name), b = path.join(to, e.name);
      if (/^\.(vite|cache|vitest|parcel-cache)/.test(e.name)) continue;
      if (e.isDirectory()) tree(a, b); else if (e.isSymbolicLink()) link(fs.readlinkSync(a), b); else if (e.isFile()) put(a, b);
    }
  }

  (function walk(d) {
    const from = path.join(root, d), to = path.join(dir, d);
    if (!fs.existsSync(from)) return;
    for (const e of fs.readdirSync(from, { withFileTypes: true })) {
      const a = path.join(from, e.name), b = path.join(to, e.name);
      if (e.name === "node_modules" && fs.statSync(a, { throwIfNoEntry: false })?.isDirectory()) (real ? tree : packages)(a, b);
      else if (/^\.?venv$/.test(e.name) && e.isDirectory()) link(a, b);
      else if (secrets && /^\.env(\.|$)/.test(e.name) && e.isFile()) link(a, b);
      else if (e.isDirectory() && e.name !== ".git" && e.name !== ".undothat" && fs.existsSync(b)) walk(path.join(d, e.name));
    }
  })("");
}

export const tempFolder = (label, base = os.tmpdir()) => { fs.mkdirSync(base, { recursive: true }); return fs.mkdtempSync(path.join(fs.realpathSync(base), `undothat-${label}-`)); };
