import { describe, expect, it } from "vitest";
import { resolveStateRoot } from "./state-dir.js";

describe("resolveStateRoot", () => {
  it("prefers XDG_STATE_HOME when set", () => {
    expect(
      resolveStateRoot("linux", { XDG_STATE_HOME: "/custom/state", HOME: "/home/u" }),
    ).toBe("/custom/state/agent-probe");
  });

  it("falls back per platform when XDG_STATE_HOME is unset", () => {
    expect(resolveStateRoot("linux", { HOME: "/home/u" })).toBe(
      "/home/u/.local/state/agent-probe",
    );
    expect(resolveStateRoot("darwin", { HOME: "/Users/u" })).toBe(
      "/Users/u/Library/Application Support/agent-probe",
    );
    expect(
      resolveStateRoot("win32", { LOCALAPPDATA: "C:\\Users\\u\\AppData\\Local" }),
    ).toBe("C:\\Users\\u\\AppData\\Local/agent-probe");
  });
});
