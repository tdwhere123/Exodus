import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeHttp from "node:http";
import * as NodePath from "node:path";
import * as NodeSqlite from "node:sqlite";
import {
  DOCUMENT_PACKAGE_BYTES,
  buildDocumentPackage,
  parseDocumentPackage,
  trialDocumentPackage,
} from "../../../packages/observation-core/src/documentPackage.ts";

export { buildDocumentPackage, parseDocumentPackage, trialDocumentPackage };

const digest = (bytes) => NodeCrypto.createHash("sha256").update(bytes).digest("hex");

function readPackage(path) {
  const file = NodeFS.statSync(path);
  if (!file.isFile() || file.size > DOCUMENT_PACKAGE_BYTES) throw new Error("Invalid package file");
  // Preserve BOM and reject malformed UTF-8 rather than silently changing the published bytes.
  const json = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(
    NodeFS.readFileSync(path),
  );
  return { json, pkg: parseDocumentPackage(json) };
}

function openCatalog(directory, command) {
  if (command === "publish") NodeFS.mkdirSync(directory, { mode: 0o700, recursive: true });
  const db = new NodeSqlite.DatabaseSync(NodePath.join(directory, "releases.sqlite"), {
    readOnly: command === "serve",
    timeout: 1000,
  });
  if (command === "publish") {
    db.exec(`CREATE TABLE IF NOT EXISTS releases (
      id TEXT NOT NULL, version TEXT NOT NULL,
      digest TEXT NOT NULL UNIQUE, contents BLOB NOT NULL,
      withdrawn INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY(id, version)
    ) STRICT`);
  }
  return db;
}

function publish(db, release, json) {
  const { id, version, digest } = release;
  if (id.startsWith("exodus.")) throw new Error("Reserved extension ID");
  // Serialize the capacity check and immutable version reservation across publishers.
  db.exec("BEGIN IMMEDIATE");
  const existing = db
    .prepare("SELECT digest, withdrawn FROM releases WHERE id=? AND version=?")
    .get(id, version);
  if (existing) {
    if (existing.withdrawn) throw new Error("Release withdrawn");
    if (existing.digest !== digest) throw new Error("Version conflict");
  } else {
    if (db.prepare("SELECT count(*) AS n FROM releases").get().n >= 64)
      throw new Error("Catalog full");
    db.prepare("INSERT INTO releases (id,version,digest,contents) VALUES (?,?,?,?)").run(
      id,
      version,
      digest,
      Buffer.from(json),
    );
  }
  db.exec("COMMIT");
}

function serve(db, port) {
  const catalog = db.prepare(
    "SELECT id, version, digest, withdrawn FROM releases ORDER BY rowid DESC",
  );
  const download = db.prepare("SELECT contents, withdrawn FROM releases WHERE digest=?");
  const server = NodeHttp.createServer((request, response) => {
    response.setHeader("Cache-Control", "no-store");
    response.setHeader("Content-Type", "application/json");
    const reject = (status) => response.writeHead(status).end();
    if (request.headers.host !== "127.0.0.1:" + server.address().port) return reject(403);
    if (request.method !== "GET") return reject(405);
    try {
      if (request.url === "/v1/catalog") {
        const releases = catalog
          .all()
          .map(({ withdrawn, ...entry }) => ({ ...entry, withdrawn: !!withdrawn }));
        return response.end(JSON.stringify({ apiVersion: 1, releases }));
      }
      const match = /^\/v1\/packages\/([0-9a-f]{64})$/.exec(request.url);
      const pkg = match && download.get(match[1]);
      if (!pkg) return reject(404);
      if (pkg.withdrawn) return reject(410);
      if (digest(pkg.contents) !== match[1]) return reject(500);
      return response.end(pkg.contents);
    } catch {
      return reject(503);
    }
  });
  server.on("close", () => db.close());
  server.listen(port, "127.0.0.1", () => {
    console.log(JSON.stringify({ origin: "http://127.0.0.1:" + server.address().port }));
  });
}

function run(args) {
  const [command, input, output, directory] = args;
  if (command === "serve" && (args.length === 2 || args.length === 3)) {
    const port = Number(output ?? 0);
    if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error("Invalid port");
    return serve(openCatalog(input, command), port);
  }
  if (command === "withdraw" && args.length === 4) {
    using db = openCatalog(directory, command);
    const result = db
      .prepare("UPDATE releases SET withdrawn=1 WHERE id=? AND version=?")
      .run(input, output);
    if (!result.changes) throw new Error("Unknown release");
    return;
  }
  if (
    (command === "test" && args.length === 2) ||
    ((command === "build" || command === "publish") && args.length === 3)
  ) {
    const { pkg, json } = readPackage(input);
    const { id, version } = pkg.manifest;
    const bytes = command === "build" ? buildDocumentPackage(pkg) : json;
    const trial = trialDocumentPackage(bytes);
    const release = { id, version, digest: digest(bytes) };
    if (!trial.passed) throw new Error("Failed tests: " + JSON.stringify(trial.tests));
    if (command === "build") NodeFS.writeFileSync(output, bytes, { flag: "wx" });
    if (command === "publish") {
      using db = openCatalog(output, command);
      publish(db, release, bytes);
    }
    console.log(JSON.stringify({ ...release, tests: trial.tests.length }));
    return;
  }
  throw new Error(
    "Usage: build SOURCE OUTPUT | test PACKAGE | publish PACKAGE DIRECTORY | withdraw ID VERSION DIRECTORY | serve DIRECTORY [PORT]",
  );
}

if (import.meta.main) {
  try {
    run(process.argv.slice(2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
