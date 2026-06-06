/**
 * Runtime Node version gate: `engines` is advisory; this
 * check is the real gate. It must run before any module that imports
 * `node:sqlite` loads — keep this module dependency-free.
 */

/** Floor where `node:sqlite` runs flag-free. */
export const MIN_NODE_VERSION = "22.13.0";

export function meetsMinimumNode(version: string): boolean {
  const [major = 0, minor = 0, patch = 0] = version
    .split(".")
    .map((part) => Number.parseInt(part, 10) || 0);
  const [minMajor = 0, minMinor = 0, minPatch = 0] = MIN_NODE_VERSION.split(".").map(Number);

  if (major !== minMajor) return major > minMajor;
  if (minor !== minMinor) return minor > minMinor;
  return patch >= minPatch;
}
