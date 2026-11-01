import { createServer } from "node:http";
import { ErrorCode } from "@exodus/contracts";

const port = Number(process.env.EXODUS_RUNTIME_PORT ?? "0");

/**
 * Bootstrap-only shell: listen for a health stub and print ready.
 * Pi adapter / lifecycle / biz store are intentionally out of scope.
 */
const server = createServer((req, res) => {
  if (req.url === "/health" && req.method === "GET") {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ ok: true, service: "exodus-runtime" }));
    return;
  }
  res.writeHead(404, { "content-type": "application/json" });
  res.end(JSON.stringify({ error: ErrorCode.NOT_FOUND }));
});

server.listen(port, "127.0.0.1", () => {
  const addr = server.address();
  const bound =
    addr && typeof addr === "object" ? `127.0.0.1:${addr.port}` : String(addr);
  process.stdout.write(`exodus-runtime ready on http://${bound}\n`);
});

function shutdown(): void {
  server.close(() => process.exit(0));
}
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
