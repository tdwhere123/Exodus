// Written the way an agent with only the skill would write it.
// @effect-diagnostics globalDateInEffect:off globalJsonInEffect:off
const { workflow, agent, stop, webhook, WebhookRequest } = T3;

export default [
  workflow(
    "deploy-watch",
    {
      version: 1,
      payload: WebhookRequest,
      // @ts-expect-error authored files use plain ids
      agent: { botId: "bot-1", projectId: "proj-1", target: { kind: "worker" } },
      triggers: [webhook("deploys", { key: (request) => request.headers["x-delivery-id"] })],
    },
    Effect.fn(function* (request) {
      const event = JSON.parse(request.body);
      if (event.status !== "failed") return yield* stop("the deploy did not fail");
      yield* agent("investigate", {
        project: "proj-1",
        brief: `The deploy of ${event.service} failed. Find out why and report the cause.`,
      });
    }),
  ),
];
