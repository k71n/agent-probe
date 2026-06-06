#!/usr/bin/env node
/**
 * Build-time prose-asset injection.
 *
 * Reads the editable templates (assets/playbook.md, assets/skill/SKILL.md),
 * injects token values from the COMPILED constants module (dist/constants.js
 * — runs after tsc, so each token literal exists in exactly one source file
 * even at build time), and writes the shipped artifacts under dist/assets/.
 *
 * Fails loudly on template drift (zero placeholders found) or a surviving
 * placeholder after injection. CI greps the outputs as the final gate.
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";

const { MARKER_TOKEN, TOOL_NAME } = await import("./dist/constants.js");

const template = readFileSync("assets/playbook.md", "utf8");

const placeholders = (template.match(/\{\{MARKER_TOKEN\}\}/g) ?? []).length;
if (placeholders === 0) {
  console.error(
    "build-playbook: template drift — assets/playbook.md contains zero {{MARKER_TOKEN}} placeholders",
  );
  process.exit(1);
}

const injected = template.replaceAll("{{MARKER_TOKEN}}", MARKER_TOKEN);
if (injected.includes("{{MARKER_TOKEN}}")) {
  console.error("build-playbook: a {{MARKER_TOKEN}} placeholder survived injection");
  process.exit(1);
}

mkdirSync("dist/assets", { recursive: true });
writeFileSync("dist/assets/playbook.md", injected);
console.error(`build-playbook: injected ${placeholders} placeholder(s) -> dist/assets/playbook.md`);

// --- Agent Skill: same pipeline, second template ---

const skillTemplate = readFileSync("assets/skill/SKILL.md", "utf8");

const skillPlaceholders = (skillTemplate.match(/\{\{(TOOL_NAME|MARKER_TOKEN)\}\}/g) ?? []).length;
if (skillPlaceholders === 0) {
  console.error(
    "build-playbook: template drift — assets/skill/SKILL.md contains zero {{TOOL_NAME}}/{{MARKER_TOKEN}} placeholders",
  );
  process.exit(1);
}

const skillInjected = skillTemplate
  .replaceAll("{{TOOL_NAME}}", TOOL_NAME)
  .replaceAll("{{MARKER_TOKEN}}", MARKER_TOKEN);
if (skillInjected.includes("{{")) {
  console.error("build-playbook: a placeholder survived injection in assets/skill/SKILL.md");
  process.exit(1);
}

mkdirSync("dist/assets/skill", { recursive: true });
writeFileSync("dist/assets/skill/SKILL.md", skillInjected);
console.error(
  `build-playbook: injected ${skillPlaceholders} placeholder(s) -> dist/assets/skill/SKILL.md`,
);
