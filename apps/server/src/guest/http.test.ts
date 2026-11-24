import * as NodeHttpPlatform from "@effect/platform-node/NodeHttpPlatform";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { GUEST_ROUTE_PREFIX, guestSessionCookieName } from "@t3tools/contracts";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { HttpRouter } from "effect/http";

import { GuestShareService } from "./GuestShareService.ts";
import * as GuestHttp from "./http.ts";

it.effect("rejects guest text and file submissions without reading their bodies", () =>
  Effect.gen(function* () {
    const routes = GuestHttp.layer.pipe(
      Layer.provideMerge(Layer.mock(GuestShareService)({ check: () => Effect.void })),
      Layer.provideMerge(NodeHttpPlatform.layer),
      Layer.provideMerge(NodeServices.layer),
    );
    const { handler, dispose } = HttpRouter.toWebHandler(routes, { disableLogger: true });
    yield* Effect.addFinalizer(() => Effect.promise(dispose));

    const shareId = "share-1";
    const cookie = `${guestSessionCookieName(shareId)}=session`;
    const form = new FormData();
    form.append("shareId", shareId);
    form.append("file", new File(["example"], "example.txt", { type: "text/plain" }));

    const requests = [
      new Request(`https://env.t3.test${GUEST_ROUTE_PREFIX}/messages?share=${shareId}`, {
        method: "POST",
        headers: { cookie, "content-type": "application/json" },
        body: JSON.stringify({ shareId, text: "Hello" }),
      }),
      new Request(`https://env.t3.test${GUEST_ROUTE_PREFIX}/messages?share=${shareId}`, {
        method: "POST",
        headers: { cookie },
        body: form,
      }),
    ];
    for (const request of requests) {
      const response = yield* Effect.promise(() => handler(request));
      assert.equal(response.status, 404);
      assert.isFalse(request.bodyUsed);
    }
  }),
);
