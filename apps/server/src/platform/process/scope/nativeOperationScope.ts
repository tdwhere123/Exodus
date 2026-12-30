// @effect-diagnostics nodeBuiltinImport:off -- The loopback socket is exclusively a cross-process lock.
import * as NodeNet from "node:net";
import { uuidV4Unsafe } from "effect/crypto/SecureRandom";
import type { DomainLock } from "./linuxOperationScope.ts";

function lockPhysicalDomain(): Promise<DomainLock | null> {
  return new Promise((resolve) => {
    const socket = NodeNet.createServer((client) => client.destroy());
    socket.once("error", () => resolve(null));
    socket.listen({ host: "127.0.0.1", port: 48763, exclusive: true }, () => {
      socket.unref();
      resolve({ close: () => new Promise<void>((done) => socket.close(() => done())) });
    });
  });
}

// A native lease coordinates load and workspace use. It cannot attest to OS containment.
export const nativeOperationScope = {
  kind: "native" as const,
  lockPhysicalDomain,
  operationScopeDirectory: () => "native-" + uuidV4Unsafe(),
};
