/**
 * Golden demo backend — a tiny notes/entries API staging the classic
 * silent failure: the form saves (POST returns 200) but the list never
 * updates. This bug is DELIBERATE; do not fix it — the integration test
 * (src/integration/golden-demo.test.ts) and the README walkthrough depend
 * on reproducing it deterministically.
 *
 * Zero dependencies (node: builtins only), no package.json — run with:
 *   node server.mjs
 */
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";

const PORT = Number(process.env.PORT ?? 4280);
const WEB_ROOT = fileURLToPath(new URL("../web/", import.meta.url));
/** Fixed deferred-commit delay for the staged async race. */
const ASYNC_COMMIT_DELAY_MS = 50;

/** In-memory store — restarting the server resets the data. */
const entries = [];
let nextId = 1;

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".ts": "text/plain; charset=utf-8",
  ".css": "text/css; charset=utf-8",
};

function sendJson(res, value) {
  res.writeHead(200, { "content-type": "application/json" });
  res.end(JSON.stringify(value));
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url, `http://127.0.0.1:${PORT}`);

  if (req.method === "POST" && url.pathname === "/entries") {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    const entry = { id: nextId++, title: body.title, categoryId: body.categoryId ?? null };
    entries.push(entry);
    sendJson(res, entry);
    return;
  }

  if (req.method === "POST" && url.pathname === "/entries-async") {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    const pending = { id: nextId++, title: body.title, categoryId: body.categoryId ?? null };
    // DELIBERATE async-heavy bug (read-your-write race): respond 200 first,
    // commit the write after a fixed delay — a GET issued immediately after
    // the response does not yet see the entry. Do not fix; tests depend on it.
    setTimeout(() => {
      entries.push(pending);
    }, ASYNC_COMMIT_DELAY_MS);
    sendJson(res, pending);
    return;
  }

  if (req.method === "GET" && url.pathname === "/entries") {
    const category = url.searchParams.get("category");
    const result = category === null ? entries : entries.filter((e) => e.categoryId === category);
    sendJson(res, result);
    return;
  }

  if (req.method === "GET" && url.pathname === "/health") {
    res.writeHead(200, { "content-type": "text/plain" });
    res.end("ok");
    return;
  }

  if (req.method === "GET") {
    const file = url.pathname === "/" ? "index.html" : url.pathname.slice(1);
    const path = normalize(join(WEB_ROOT, file));
    if (path.startsWith(WEB_ROOT)) {
      try {
        const content = await readFile(path);
        res.writeHead(200, {
          "content-type": MIME[extname(path)] ?? "application/octet-stream",
        });
        res.end(content);
        return;
      } catch {
        // fall through to 404
      }
    }
  }

  res.writeHead(404, { "content-type": "text/plain" });
  res.end("not found");
});

server.listen(PORT, "127.0.0.1", () => {
  // Logs the ACTUAL bound port so PORT=0 (ephemeral) works for tests.
  console.log(`golden-demo api listening on http://127.0.0.1:${server.address().port}`);
});
