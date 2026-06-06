#!/usr/bin/env node
/**
 * Entry point. The Node version gate runs BEFORE anything that could pull in
 * `node:sqlite` loads — hence the dynamic import of the
 * server below. Do not add static imports here beyond dependency-free modules.
 */
import { TOOL_NAME } from "./constants.js";
import { meetsMinimumNode, MIN_NODE_VERSION } from "./node-version.js";

if (!meetsMinimumNode(process.versions.node)) {
  process.stderr.write(
    `${TOOL_NAME} requires Node >= ${MIN_NODE_VERSION} (found ${process.versions.node}).\n` +
      `It relies on the built-in node:sqlite module, which is only available from ${MIN_NODE_VERSION}.\n` +
      `Please upgrade Node and try again.\n`,
  );
  process.exit(1);
}

const { startStdioServer } = await import("./server.js");
await startStdioServer();
