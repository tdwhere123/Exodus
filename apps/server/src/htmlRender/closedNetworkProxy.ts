// @effect-diagnostics nodeBuiltinImport:off - Chromium requires a listening proxy endpoint to fail closed.
import * as NodeNet from "node:net";
import * as Effect from "effect/Effect";

export const closedNetworkProxy = Effect.acquireRelease(
  Effect.callback<{ readonly server: NodeNet.Server; readonly port: number }, Error>((resume) => {
    const server = NodeNet.createServer((socket) => socket.destroy());
    server.once("error", (error) => resume(Effect.fail(error)));
    server.listen(0, "127.0.0.1", () => {
      const address = server.address() as NodeNet.AddressInfo;
      resume(Effect.succeed({ server, port: address.port }));
    });
  }),
  ({ server }) =>
    Effect.callback<void>((resume) => {
      server.close(() => resume(Effect.void));
    }),
);
