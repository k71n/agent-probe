/**
 * OS state-dir resolution: $XDG_STATE_HOME if set; else
 * Linux ~/.local/state, macOS ~/Library/Application Support, Windows
 * %LOCALAPPDATA% — with `<tool>/sessions/` under each.
 */
import { join } from "node:path";
import { TOOL_NAME } from "../constants.js";

type Env = Record<string, string | undefined>;

export function resolveStateRoot(
  platform: NodeJS.Platform = process.platform,
  env: Env = process.env,
): string {
  if (env.XDG_STATE_HOME) return join(env.XDG_STATE_HOME, TOOL_NAME);

  const home = env.HOME ?? "";
  switch (platform) {
    case "darwin":
      return join(home, "Library", "Application Support", TOOL_NAME);
    case "win32":
      return join(env.LOCALAPPDATA ?? join(home, "AppData", "Local"), TOOL_NAME);
    default:
      return join(home, ".local", "state", TOOL_NAME);
  }
}

export function sessionsDir(stateRoot: string): string {
  return join(stateRoot, "sessions");
}

export function locksDir(stateRoot: string): string {
  return join(stateRoot, "locks");
}
