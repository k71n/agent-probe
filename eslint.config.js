// Enforcement rails: stdout purity and no-egress are
// lint rules first; CI greps are backstop only.
import tseslint from "typescript-eslint";

export default tseslint.config(
  {
    ignores: ["dist/", "node_modules/"],
  },
  {
    files: ["src/**/*.ts", "*.ts", "*.js"],
    languageOptions: {
      parser: tseslint.parser,
    },
    rules: {
      // stdout is sacred MCP framing; stderr is the only diagnostic channel.
      "no-console": ["error", { allow: ["error"] }],
      // No-egress invariant: ban net-client imports outright.
      // node:http is NOT banned -- the ingestion listener needs it.
      "no-restricted-imports": [
        "error",
        {
          paths: [
            { name: "axios", message: "No egress, ever. Localhost-only via node:http." },
            { name: "node-fetch", message: "No egress, ever. Localhost-only via node:http." },
            { name: "undici", message: "No egress, ever. Localhost-only via node:http." },
            { name: "got", message: "No egress, ever. Localhost-only via node:http." },
            { name: "superagent", message: "No egress, ever. Localhost-only via node:http." },
            { name: "request", message: "No egress, ever. Localhost-only via node:http." },
          ],
        },
      ],
    },
  },
);
