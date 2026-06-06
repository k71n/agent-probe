import { describe, expect, it } from "vitest";
import { meetsMinimumNode, MIN_NODE_VERSION } from "./node-version.js";

describe("meetsMinimumNode", () => {
  it("accepts the exact floor", () => {
    expect(meetsMinimumNode("22.13.0")).toBe(true);
  });

  it("accepts newer minors and majors", () => {
    expect(meetsMinimumNode("22.14.1")).toBe(true);
    expect(meetsMinimumNode("24.13.1")).toBe(true);
  });

  it("rejects versions below the floor", () => {
    expect(meetsMinimumNode("22.12.9")).toBe(false);
    expect(meetsMinimumNode("21.99.0")).toBe(false);
    expect(meetsMinimumNode("18.20.0")).toBe(false);
  });

  it("exports the documented floor", () => {
    expect(MIN_NODE_VERSION).toBe("22.13.0");
  });
});
