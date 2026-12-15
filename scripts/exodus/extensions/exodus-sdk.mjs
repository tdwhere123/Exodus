import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeHttp from "node:http";
import * as NodePath from "node:path";
import * as NodeSqlite from "node:sqlite";
import * as NodeModule from "node:module";
import * as NodeWorkerThreads from "node:worker_threads";
import * as Effect from "effect/Effect";
import { runDocumentWorker } from "../../../apps/server/src/platform/process/documentWorker.ts";
import { parseUniqueJson } from "../../../packages/observation-core/src/documentProgram.ts";
import {
  DOCUMENT_PACKAGE_BYTES,
  buildDocumentPackage,
  parseDocumentPackage,
  trialDocumentPackage,
} from "../../../packages/observation-core/src/documentPackage.ts";

export { buildDocumentPackage, parseDocumentPackage, trialDocumentPackage };

const digest = (bytes) => NodeCrypto.createHash("sha256").update(bytes).digest("hex");

function readPackage(path, compile) {
  const file = NodeFS.statSync(path);
  if (!file.isFile() || file.size > DOCUMENT_PACKAGE_BYTES) throw new Error("Invalid package file");
  // Preserve BOM and reject malformed UTF-8 rather than silently changing the published bytes.
  const json = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(
    NodeFS.readFileSync(path),
  );
  if (compile) {
    const source = parseUniqueJson(json);
    const { typescript, ...program } = source.program;
    if (typeof typescript !== "string" || Object.hasOwn(program, "javascript"))
      throw new Error("Expected a TypeScript function");
    source.program = { ...program, javascript: NodeModule.stripTypeScriptTypes(typescript) };
    return { json, pkg: parseDocumentPackage(JSON.stringify(source)) };
  }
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

function serve(db, port, signingKey, publicOrigin) {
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
        const index = { apiVersion: 1, releases };
        if (!signingKey) return response.end(JSON.stringify(index));
        // Immutable releases and permanent withdrawals each advance the feed once.
        const body = JSON.stringify({
          ...index,
          origin: publicOrigin ?? "http://127.0.0.1:" + server.address().port,
          sequence: releases.length + releases.filter((entry) => entry.withdrawn).length,
          expiresAt: Date.now() + 300_000,
        });
        response.setHeader(
          "X-Exodus-Signature",
          NodeCrypto.sign(null, Buffer.from(body), signingKey).toString("base64"),
        );
        return response.end(body);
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
    console.log(
      JSON.stringify({
        origin: publicOrigin ?? "http://127.0.0.1:" + server.address().port,
        ...(signingKey ? { publicKey: exportPublicKey(signingKey) } : {}),
      }),
    );
  });
}

function exportPublicKey(privateKey) {
  return NodeCrypto.createPublicKey(privateKey)
    .export({ type: "spki", format: "der" })
    .toString("base64");
}

async function run(args) {
  const [command, input, output, directory] = args;
  if (command === "keygen" && args.length === 2) {
    const { privateKey } = NodeCrypto.generateKeyPairSync("ed25519");
    NodeFS.writeFileSync(input, privateKey.export({ type: "pkcs8", format: "pem" }), {
      flag: "wx",
      mode: 0o600,
    });
    console.log(JSON.stringify({ publicKey: exportPublicKey(privateKey) }));
    return;
  }
  if (command === "serve" && args.length >= 2 && args.length <= 5) {
    const port = Number(output ?? 0);
    if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error("Invalid port");
    const key =
      directory === undefined
        ? undefined
        : NodeCrypto.createPrivateKey(NodeFS.readFileSync(directory));
    if (key && key.asymmetricKeyType !== "ed25519") throw new Error("Expected Ed25519 private key");
    const publicOrigin = args[4];
    if (publicOrigin !== undefined) {
      const url = new URL(publicOrigin);
      if (url.protocol !== "https:" || publicOrigin !== url.origin)
        throw new Error("Expected HTTPS origin");
    }
    return serve(openCatalog(input, command), port, key, publicOrigin);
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
    ((command === "build" || command === "build-ts" || command === "publish") && args.length === 3)
  ) {
    const { pkg, json } = readPackage(input, command === "build-ts");
    const { id, version } = pkg.manifest;
    const bytes = command.startsWith("build") ? buildDocumentPackage(pkg) : json;
    const trial =
      "javascript" in pkg.program
        ? await Effect.runPromise(runDocumentWorker({ operation: "trial", json: bytes }))
        : trialDocumentPackage(bytes);
    const release = { id, version, digest: digest(bytes) };
    if (!trial.passed) throw new Error("Failed tests: " + JSON.stringify(trial.tests));
    if (command.startsWith("build")) NodeFS.writeFileSync(output, bytes, { flag: "wx" });
    if (command === "publish") {
      using db = openCatalog(output, command);
      publish(db, release, bytes);
    }
    console.log(JSON.stringify({ ...release, tests: trial.tests.length }));
    return;
  }
  throw new Error(
    "Usage: build SOURCE OUTPUT | build-ts SOURCE OUTPUT | test PACKAGE | publish PACKAGE DIRECTORY | withdraw ID VERSION DIRECTORY | keygen NEW_PEM | serve DIRECTORY [PORT [PRIVATE_PEM [HTTPS_ORIGIN]]]",
  );
}

if (import.meta.main && NodeWorkerThreads.isMainThread) {
  try {
    await run(process.argv.slice(2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
