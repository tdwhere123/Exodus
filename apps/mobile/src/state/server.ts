import { createServerEnvironmentAtoms } from "@exodus/client-runtime/host";
import {
  createOutdatedServerDescriptionCommand,
  createOutdatedServerUpdateCommand,
} from "@exodus/client-runtime/host/connection";
import { createEnvironmentServerConfigsAtom } from "@exodus/client-runtime/execution";
import type { EnvironmentId } from "@exodus/contracts/protocol/identity";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { AsyncResult, Atom } from "effect/reactivity";

import { environmentCatalog } from "../connection/catalog";
import { connectionAtomRuntime } from "../connection/runtime";
import type { ScheduledTaskListResult } from "../legacy-ade/contracts";
import { environmentSession } from "./session";

class RetiredScheduledTaskCommandError extends Schema.TaggedError<RetiredScheduledTaskCommandError>()(
  "RetiredScheduledTaskCommandError",
  { label: Schema.String },
) {}

const retiredScheduledTaskCommand = (label: string) => ({
  label,
  permissionAtom: (_environmentId: EnvironmentId) => Atom.make(false),
  run: (_input?: unknown) => Effect.fail(new RetiredScheduledTaskCommandError({ label })),
});

export const serverEnvironment = {
  ...createServerEnvironmentAtoms(connectionAtomRuntime, {
    initialConfigValueAtom: environmentSession.initialConfigValueAtom,
    usageLimitsCommand: true,
    providerCatalogsOnDemand: true,
    providerCatalogDigests: true,
    providerStatusDeltas: true,
    omitRefreshedProviders: true,
  }),
  scheduledTasksLive: (_target: unknown) =>
    Atom.make(AsyncResult.success<ScheduledTaskListResult, unknown>({ tasks: [] })),
  scheduledTaskWebhookDeliveries: (_target: unknown) =>
    Atom.make(AsyncResult.success({ deliveries: [] })),
  scheduledTaskWebhookDelivery: (_target: unknown) =>
    Atom.make(AsyncResult.initial<unknown, unknown>()),
  upsertScheduledTask: retiredScheduledTaskCommand("retired:scheduled-task:upsert"),
  setScheduledTaskEnabled: retiredScheduledTaskCommand("retired:scheduled-task:set-enabled"),
  deleteScheduledTask: retiredScheduledTaskCommand("retired:scheduled-task:delete"),
  runScheduledTaskNow: retiredScheduledTaskCommand("retired:scheduled-task:run-now"),
  rotateScheduledTaskWebhookToken: retiredScheduledTaskCommand(
    "retired:scheduled-task:rotate-webhook-token",
  ),
};
export const describeOutdatedServer = createOutdatedServerDescriptionCommand(connectionAtomRuntime);
export const updateOutdatedServer = createOutdatedServerUpdateCommand(connectionAtomRuntime);
export const environmentServerConfigsAtom = createEnvironmentServerConfigsAtom({
  catalogValueAtom: environmentCatalog.catalogValueAtom,
  serverConfigValueAtom: serverEnvironment.configValueAtom,
});
