import {
  PUBLIC_BASELINE_CONTENT,
  PUBLIC_BASELINE_REVISION,
  PersonaIntegrityError,
  PersonaKindNotWritableError,
  Revision,
  documentKindFromSelector,
  ownerFromSelector,
  type BotId,
  type PersonaDocumentSelector,
  type PersonaTriggerSource,
  type SourceId,
} from "@t3tools/contracts/exodus";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

import { writePersonaBlob } from "./PersonaBlobs.ts";
import {
  PersonaRevisionNotFoundError,
  blobRelativePath,
  preparePersonaBody,
  type PersonaFileContext,
} from "./PersonaFiles.ts";
import type { personaReads } from "./PersonaReads.ts";
import { casPointer, hasVersions, insertVersion, readVersion } from "./PersonaStore.ts";

const nextRevision = (expected: Revision | null) => Revision.make((expected ?? 0) + 1);

const assertUserWritable = (selector: PersonaDocumentSelector, operation: "revert" | "reset") =>
  selector.kind === "public_baseline"
    ? Effect.fail(new PersonaKindNotWritableError({ documentKind: selector.kind, operation }))
    : Effect.void;

export const personaMutations = (
  files: PersonaFileContext,
  { materialize, pointerRevision, contentAt }: ReturnType<typeof personaReads>,
) => {
  const publishVersion = Effect.fn("PersonaDocuments.publishVersion")(function* (
    version: Parameters<typeof insertVersion>[0],
    content: string,
  ) {
    const { owner, documentKind, revision, digest, relativePath, triggerSource } = version;
    const existing = yield* readVersion(owner, documentKind, revision);
    if (existing !== undefined) {
      if (existing.digest !== digest || triggerSource !== "product_release") {
        return yield* new PersonaIntegrityError({ anomaly: "tampered", documentKind, revision });
      }
      return;
    }
    yield* writePersonaBlob({ files, relativePath, content, digest, documentKind });
    yield* insertVersion(version);
  });

  const commit = Effect.fn("PersonaDocuments.commit")(function* (input: {
    readonly selector: PersonaDocumentSelector;
    readonly expectedRevision: Revision | null;
    readonly content: string;
    readonly triggerSource: PersonaTriggerSource;
    readonly sourceRef: SourceId | null;
    readonly releaseRevision?: Revision;
  }) {
    const body = yield* preparePersonaBody(input.content);
    const sql = yield* SqlClient.SqlClient;
    // The transaction serializes publication and pointer changes with every reclamation pass.
    return yield* sql.withTransaction(
      Effect.gen(function* () {
        const actual = yield* pointerRevision(input.selector);
        const expected = input.releaseRevision === undefined ? input.expectedRevision : actual;
        const owner = ownerFromSelector(input.selector);
        const documentKind = documentKindFromSelector(input.selector);
        if (
          input.releaseRevision !== undefined &&
          actual !== null &&
          actual >= input.releaseRevision
        ) {
          const document = yield* materialize(input.selector);
          if (actual === input.releaseRevision && document.digest !== body.digest) {
            return yield* new PersonaIntegrityError({
              anomaly: "tampered",
              documentKind,
              revision: actual,
            });
          }
          return { kind: "committed" as const, document };
        }
        if (
          actual !== expected ||
          (input.triggerSource === "seed" && (yield* hasVersions(owner, documentKind)))
        ) {
          return {
            kind: "conflict" as const,
            expectedRevision: expected,
            latest: yield* materialize(input.selector),
          };
        }
        const revision = input.releaseRevision ?? nextRevision(expected);
        const relativePath = blobRelativePath(owner, documentKind, body.digest);
        const createdAt = DateTime.formatIso(yield* DateTime.now);
        yield* publishVersion(
          {
            owner,
            documentKind,
            revision,
            ...body,
            relativePath,
            createdAt,
            triggerSource: input.triggerSource,
            sourceRef: input.sourceRef,
            previousRevision: expected,
          },
          body.content,
        );
        const switched = yield* casPointer({
          owner,
          documentKind,
          expectedRevision: expected,
          nextRevision: revision,
          updatedAt: createdAt,
        });
        if (!switched) {
          return yield* new PersonaIntegrityError({ anomaly: "missing", documentKind, revision });
        }
        return { kind: "committed" as const, document: yield* materialize(input.selector) };
      }),
    );
  });

  const ensurePublicBaseline = Effect.fn("PersonaDocuments.ensurePublicBaseline")(function* (
    release = {
      revision: Revision.make(PUBLIC_BASELINE_REVISION),
      content: PUBLIC_BASELINE_CONTENT,
    },
  ) {
    yield* commit({
      selector: { kind: "public_baseline" },
      expectedRevision: null,
      content: release.content,
      triggerSource: "product_release",
      sourceRef: null,
      releaseRevision: release.revision,
    });
  });

  const editAboutMe = Effect.fn("PersonaDocuments.editAboutMe")(function* (input: {
    readonly expectedRevision: Revision | null;
    readonly content: string;
  }) {
    return yield* commit({
      selector: { kind: "about_me" },
      expectedRevision: input.expectedRevision,
      content: input.content,
      triggerSource: "user_edit",
      sourceRef: null,
    });
  });

  const revert = Effect.fn("PersonaDocuments.revert")(function* (input: {
    readonly selector: PersonaDocumentSelector;
    readonly expectedRevision: Revision | null;
    readonly targetRevision?: Revision;
  }) {
    yield* assertUserWritable(input.selector, "revert");
    const current = yield* materialize(input.selector);
    const targetRevision = input.targetRevision ?? current.previousRevision;
    if (targetRevision === null) {
      return yield* new PersonaRevisionNotFoundError({
        selector: input.selector,
        revision: null,
      });
    }
    const content = yield* contentAt(input.selector, targetRevision);
    return yield* commit({
      selector: input.selector,
      expectedRevision: input.expectedRevision,
      content,
      triggerSource: "user_revert",
      sourceRef: null,
    });
  });

  const reset = Effect.fn("PersonaDocuments.reset")(function* (input: {
    readonly selector: PersonaDocumentSelector;
    readonly expectedRevision: Revision | null;
  }) {
    yield* assertUserWritable(input.selector, "reset");
    return yield* commit({
      selector: input.selector,
      expectedRevision: input.expectedRevision,
      content: "",
      triggerSource: "user_reset",
      sourceRef: null,
    });
  });

  const updateSelfAgreement = Effect.fn("PersonaDocuments.updateSelfAgreement")(function* (input: {
    readonly botId: BotId;
    readonly expectedRevision: Revision | null;
    readonly change: string;
    readonly sourceRef?: SourceId;
  }) {
    return yield* commit({
      selector: { kind: "self_agreement", botId: input.botId },
      expectedRevision: input.expectedRevision,
      content: input.change,
      triggerSource: "bot_self_agreement",
      sourceRef: input.sourceRef ?? null,
    });
  });

  const updateSelfHabits = Effect.fn("PersonaDocuments.updateSelfHabits")(function* (input: {
    readonly botId: BotId;
    readonly expectedRevision: Revision | null;
    readonly change: string;
  }) {
    return yield* commit({
      selector: { kind: "self_habits", botId: input.botId },
      expectedRevision: input.expectedRevision,
      content: input.change,
      triggerSource: "bot_self_habits",
      sourceRef: null,
    });
  });

  const seedInitialAgreement = Effect.fn("PersonaDocuments.seedInitialAgreement")(function* (
    botId: BotId,
    content: string,
    expectedRevision: null,
  ) {
    if (expectedRevision !== null) {
      return yield* new PersonaKindNotWritableError({
        documentKind: "self_agreement",
        operation: "seed",
      });
    }
    return yield* commit({
      selector: { kind: "self_agreement", botId },
      expectedRevision,
      content,
      triggerSource: "seed",
      sourceRef: null,
    });
  });

  return {
    ensurePublicBaseline,
    editAboutMe,
    revert,
    reset,
    updateSelfAgreement,
    updateSelfHabits,
    seedInitialAgreement,
  };
};
