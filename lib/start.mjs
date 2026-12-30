// Starts other programs. On Windows, a program without a window of its own would otherwise flash a black one for every git command.
import * as child from "node:child_process";
const quietly = (start) => (name, args, options) => start(name, ...(Array.isArray(args) ? [args, { windowsHide: true, ...options }] : [{ windowsHide: true, ...args }]));
export const spawn = quietly(child.spawn), spawnSync = quietly(child.spawnSync);
