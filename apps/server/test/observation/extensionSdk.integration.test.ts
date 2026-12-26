import { expect, it } from "@effect/vitest";
import {
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  AuthSettingsWriteScope,
} from "@exodus/contracts/access";
import type { DocumentExtensionRequest } from "@exodus/contracts/observation";
import { BotId, ConversationId, RunId } from "@exodus/contracts/protocol/identity";
import { extensionAssistant } from "../../src/observation/extensionRequests.ts";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Effect from "effect/Effect";
import { verifyHumanOperatePrincipal } from "../../src/access/session/HumanPrincipal.ts";
import {
  makeDocumentExecutor,
  manageDocumentExtensions,
} from "../../src/observation/documentExtensions.ts";
import * as Sqlite from "../../src/platform/sqlite/Sqlite.ts";
import { startExtensionPublisher } from "./extensionPublisher.testkit.ts";

const lines = { name: "studio.lines", major: 2 };
const events = {
  id: "studio.events",
  provides: lines,
  input: "document",
  step: { op: "jsonField", field: "events" },
  example: { input: '{"events":"sample"}', expected: "sample" },
} as const;
const totals = {
  id: "studio.totals",
  provides: { name: "studio.counts", major: 1 },
  input: lines,
  step: { op: "countLines" },
  example: { input: "a\na", expected: "2 × a" },
} as const;
const alternate = { ...events, id: "independent.events" };

it.live("installs and composes signed declarative and TypeScript services on a clean Host", () =>
  Effect.gen(function* () {
    const { config, withdraw } = yield* startExtensionPublisher(
      [
        ...[events, totals, alternate].map(
          ({ id, provides, input, step, example }) =>
            ({
              manifest: { apiVersion: 1, id, version: "1.0.0", provides, input },
              title: id,
              view: "lines",
              permissions: ["selection", "manualInput"],
              program: { apiVersion: 1, steps: [step] },
              tests: [example],
            }) as const,
        ),
        {
          manifest: {
            apiVersion: 1,
            id: "studio.size",
            version: "1.0.0",
            provides: { name: "studio.characters", major: 1 },
            input: lines,
          },
          title: "Character count",
          permissions: ["selection", "manualInput"],
          component: "badge",
          program: {
            apiVersion: 1,
            typescript: "(value: string): string => String(Array.from(value).length)",
          },
          tests: [{ input: "🌍!", expected: "2" }],
        },
      ],
      true,
    );
    const owner = verifyHumanOperatePrincipal({
      subject: "owner",
      sessionId: "sdk-owner",
      scopes: [AuthSettingsWriteScope, AuthOrchestrationReadScope, AuthOrchestrationOperateScope],
    });
    const executor = yield* makeDocumentExecutor();
    const manage = (input: DocumentExtensionRequest) =>
      manageDocumentExtensions(owner, input, executor).pipe(
        Effect.provideService(ConfigProvider.ConfigProvider, config),
      );
    const search = extensionAssistant(
      { action: "search", query: events.id },
      {
        botId: BotId.make("reader"),
        conversationId: ConversationId.make("original"),
        runId: RunId.make("lookup"),
      },
      executor,
      Effect.succeed(true),
    );
    expect(
      yield* search.pipe(
        Effect.provideService(
          ConfigProvider.ConfigProvider,
          ConfigProvider.fromUnknown({ EXODUS_EXTENSION_CATALOG_PORT: "invalid" }),
        ),
      ),
    ).toMatchObject({ kind: "matches", items: [], sources: [{ status: "unavailable" }] });
    yield* manage({ action: "discover" });
    expect(
      yield* search.pipe(Effect.provideService(ConfigProvider.ConfigProvider, config)),
    ).toMatchObject({ kind: "matches", items: [{ id: events.id, source: "registry" }] });
    const catalog = yield* manage({ action: "list" });
    if (catalog.kind !== "catalog") throw new Error("Missing SDK catalog");
    const activate = Effect.fn("SdkTest.activate")(function* (id: string) {
      const item = catalog.extensions.find((entry) => entry.id === id);
      const release = item?.releases[0];
      if (!item || !release) throw new Error("Expected published version");
      expect(release.source).toBe("registry");
      const { digest } = release;
      const install = {
        action: "install",
        id,
        digest,
        expectedRevision: item.revision,
        acceptPreview: true,
      } as const;
      if (id === "studio.size") {
        expect(release).toMatchObject({ runtime: "quickjs", component: "badge" });
        expect(yield* Effect.flip(manage(install))).toMatchObject({
          reason: "confirmation_required",
        });
      }
      const installed = yield* manage({
        ...install,
        ...(release.runtime ? { acceptScript: true as const } : {}),
      });
      if (installed.kind !== "catalog") throw new Error("Installation rejected");
      const enabled = yield* manage({
        action: "enable",
        id,
        expectedRevision: installed.extensions.find((entry) => entry.id === id)!.revision,
      });
      if (enabled.kind !== "catalog") throw new Error("Enable rejected");
      return {
        id,
        digest,
        revision: enabled.extensions.find((entry) => entry.id === id)!.revision,
      };
    });
    const consumer = yield* activate(totals.id);
    const request = {
      action: "preview",
      id: consumer.id,
      digest: consumer.digest,
      expectedRevision: consumer.revision,
      text: JSON.stringify({ events: "bug\ntask\nbug", private: "excluded" }),
    } as const;
    expect(yield* manage(request)).toMatchObject({ kind: "rejected", reason: "missing" });
    const provider = yield* activate(events.id);
    expect(yield* manage({ ...request, provider })).toMatchObject({
      kind: "preview",
      text: "2 × bug\n1 × task",
    });
    const script = yield* activate("studio.size");
    const preview = {
      ...request,
      provider,
      id: script.id,
      digest: script.digest,
      expectedRevision: script.revision,
    };
    expect(yield* manage(preview)).toMatchObject({
      kind: "preview",
      text: "12",
      component: ["badge", { id: "extension-result", label: "12" }],
    });
    const replacement = yield* activate(alternate.id);
    // The consumer stays pinned. Only its explicitly chosen upstream changes.
    const switched = { ...request, provider: replacement };
    expect(yield* manage(switched)).toMatchObject({
      kind: "preview",
      text: "2 × bug\n1 × task",
    });
    yield* manage({ action: "uninstall", id: provider.id, expectedRevision: provider.revision });
    expect(yield* manage({ ...request, provider })).toMatchObject({
      kind: "rejected",
      reason: "conflict",
    });
    expect(yield* manage(switched)).toMatchObject({
      kind: "preview",
      text: "2 × bug\n1 × task",
    });
    withdraw(events.id, "1.0.0");
    const refreshed = yield* manage({ action: "discover" });
    if (refreshed.kind !== "catalog") throw new Error("Refresh rejected");
    expect(yield* manage(preview)).toMatchObject({ kind: "rejected", reason: "conflict" });
    expect(refreshed.extensions.find((entry) => entry.id === events.id)).toMatchObject({
      installedDigest: null,
      enabled: false,
      releases: [{ withdrawn: true }],
    });
    expect(yield* manage({ ...request, provider })).toMatchObject({
      kind: "rejected",
      reason: "conflict",
    });
    expect(yield* manage(switched)).toMatchObject({
      kind: "preview",
      text: "2 × bug\n1 × task",
    });
  }).pipe(Effect.provide(Sqlite.layerMemory)),
);
