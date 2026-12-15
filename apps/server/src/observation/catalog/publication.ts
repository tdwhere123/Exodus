// @effect-diagnostics-next-line nodeBuiltinImport:off -- Ed25519 SPKI pins and detached signatures over the exact index bytes.
import * as NodeCrypto from "node:crypto";
import { parseUniqueJson } from "@exodus/observation-core/documentProgram";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import { documentPackageDigest } from "../documentRegistry.ts";

const index = {
  apiVersion: Schema.Literal(1),
  releases: Schema.Array(
    Schema.Struct({
      id: Schema.String.check(Schema.isBetweenLength(1, 128)),
      version: Schema.String.check(Schema.isBetweenLength(1, 32)),
      digest: Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/)),
      withdrawn: Schema.Boolean,
    }),
  ).check(Schema.isMaxLength(64)),
};
const decode = Schema.decodeUnknownSync(Schema.Struct(index), { onExcessProperty: "error" });
const decodeSigned = Schema.decodeUnknownSync(
  Schema.Struct({
    ...index,
    origin: Schema.String,
    sequence: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
    expiresAt: Schema.Int,
  }),
  { onExcessProperty: "error" },
);

export function publication(
  url: string | undefined,
  encodedKey: string | undefined,
  port: string | undefined,
) {
  if (url === undefined && encodedKey === undefined) {
    if (port === undefined) return undefined;
    if (!/^[1-9][0-9]{0,4}$/.test(port) || Number(port) > 65535)
      throw new Error("Invalid catalog port");
    const endpoint = "http://127.0.0.1:" + port;
    return { endpoint, origin: endpoint, key: undefined };
  }
  if (!url || !encodedKey || port !== undefined) throw new Error("Expected a single pinned source");
  const endpoint = new URL(url);
  if (
    endpoint.origin !== url ||
    !(
      endpoint.protocol === "https:" ||
      (endpoint.protocol === "http:" && endpoint.hostname === "127.0.0.1")
    )
  )
    throw new Error("Expected a canonical HTTPS origin or loopback publisher");
  const key = NodeCrypto.createPublicKey({
    key: Buffer.from(encodedKey, "base64"),
    type: "spki",
    format: "der",
  });
  if (
    key.asymmetricKeyType !== "ed25519" ||
    key.export({ type: "spki", format: "der" }).toString("base64") !== encodedKey
  )
    throw new Error("Invalid publisher pin");
  return { endpoint: url, origin: url + "#ed25519=" + documentPackageDigest(encodedKey), key };
}
export type Publication = NonNullable<ReturnType<typeof publication>>;

export function verifyPublication(
  source: Publication,
  body: string,
  signature: string | null,
  now: number,
) {
  if (!source.key) {
    if (signature !== null) throw new Error("Missing publisher pin");
    return { ...decode(parseUniqueJson(body)), head: undefined };
  }
  if (
    !signature ||
    !NodeCrypto.verify(null, Buffer.from(body), source.key, Buffer.from(signature, "base64"))
  )
    throw new Error("Invalid catalog signature");
  const { releases, origin, sequence, expiresAt } = decodeSigned(parseUniqueJson(body));
  if (origin !== source.endpoint || expiresAt <= now || expiresAt > now + 600_000)
    throw new Error("Expired or misdirected index");
  // Exclude the short-lived expiry and signature when comparing reissued snapshots.
  const digest = documentPackageDigest(JSON.stringify(releases));
  return { releases, head: { origin: source.origin, sequence, digest } };
}

export const advancePublication = Effect.fn("ExtensionCatalog.advance")(function* (
  head: NonNullable<ReturnType<typeof verifyPublication>["head"]>,
) {
  const sql = yield* SqlClient.SqlClient;
  const [accepted] = yield* sql`INSERT INTO exodus_extension_catalog_heads (origin,sequence,digest)
    VALUES (${head.origin},${head.sequence},${head.digest})
    ON CONFLICT(origin) DO UPDATE SET sequence=excluded.sequence,digest=excluded.digest
    WHERE excluded.sequence>sequence OR (excluded.sequence=sequence AND excluded.digest=digest)
    RETURNING origin`;
  if (!accepted) return yield* Effect.fail({ reason: "catalog_unavailable" as const });
});
