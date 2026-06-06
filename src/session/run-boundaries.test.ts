import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { describe, expect, it } from "vitest";
import { clientSupportsElicitation } from "./run-boundaries.js";

describe("capability detection", () => {
  it("reports false when no client is connected (capabilities unknown)", () => {
    const server = new McpServer({ name: "t", version: "0" });
    expect(clientSupportsElicitation(server)).toBe(false);
  });
});
// The four ladder outcomes (accept/decline/timeout/no-capability) are covered
// end-to-end over real SDK elicitation in integration/run-boundaries.test.ts.
