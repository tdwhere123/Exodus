import {
  PUBLIC_BASELINE_CONTENT,
  PUBLIC_BASELINE_REVISION,
  PersonaIntegrityError,
  PersonaKindNotWritableError,
  documentKindFromSelector,
  ownerFromSelector,
  type PersonaDocumentSelector,
  type PersonaTriggerSource,
} from "@exodus/contracts/bot";
import { Revision, type BotId, type SourceId } from "@exodus/contracts/protocol/identity";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

import { personaPublication } from "./PersonaPublication.ts";
import {
  PersonaRevisionNotFoundError,
  blobRelativePath,
  preparePersonaBody,
  type PersonaFileContext,
} from "../storage/PersonaFiles.ts";
import type { personaReads } from "../storage/PersonaReads.ts";
import { casPointer, hasVersions, insertVersion, readVersion } from "../storage/PersonaStore.ts";

const nextRevision = (expected: Revision | null) => Revision.make((expected ?? 0) + 1);

const assertUserWritable = (selector: PersonaDocumentSelector, operation: "revert" | "reset") =>
  selector.kind === "public_baseline"
    ? Effect.fail(new PersonaKindNotWritableError({ documentKind: selector.kind, operation }))
    : Effect.void;

interface CommitInput {
  readonly selector: PersonaDocumentSelector;
  readonly expectedRevision: Revision | null;
  readonly content: string;
  readonly triggerSource: PersonaTriggerSource;
  readonly sourceRef: SourceId | null;
  readonly releaseRevision?: Revision;
  readonly reuseRevision?: Revision;
}

const commitMetadata = Effect.fn("PersonaDocuments.commitMetadata")(function* (
  { materialize, pointerRevision }: ReturnType<typeof personaReads>,
  input: CommitInput,
  body: Effect.Success<ReturnType<typeof preparePersonaBody>>,
  relativePath: string,
) {
  const owner = ownerFromSelector(input.selector);
  const documentKind = documentKindFromSelector(input.selector);
  const actual = yield* pointerRevision(input.selector);
  const expected = input.releaseRevision === undefined ? input.expectedRevision : actual;
  if (input.releaseRevision !== undefined && actual !== null && actual >= input.releaseRevision) {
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
  const existing = yield* readVersion(owner, documentKind, revision);
  if (existing && (existing.digest !== body.digest || input.triggerSource !== "product_release")) {
    return yield* new PersonaIntegrityError({ anomaly: "tampered", documentKind, revision });
  }
  if (input.reuseRevision !== undefined) {
    const prior = yield* readVersion(owner, documentKind, input.reuseRevision);
    if (prior?.digest !== body.digest || prior.relativePath !== relativePath) {
      return yield* new PersonaIntegrityError({
        anomaly: "tampered",
        documentKind,
        revision: input.reuseRevision,
      });
    }
  }
  const createdAt = DateTime.formatIso(yield* DateTime.now);
  if (!existing) {
    const inserted = yield* insertVersion({
      owner,
      documentKind,
      revision,
      ...body,
      relativePath,
      createdAt,
      triggerSource: input.triggerSource,
      sourceRef: input.sourceRef,
      previousRevision: expected,
    });
    if (!inserted)
      return yield* new PersonaIntegrityError({ anomaly: "tampered", documentKind, revision });
  }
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
  return {
    kind: "committed" as const,
    document: {
      selector: input.selector,
      revision,
      digest: body.digest,
      content: body.content,
      byteLength: body.byteLength,
      charLength: body.charLength,
      updatedAt: createdAt,
      triggerSource: input.triggerSource,
      sourceRef: input.sourceRef,
      previousRevision: expected,
      integrity: "ok" as const,
    },
  };
});

const verifyBaselineVersion = Effect.fn("PersonaDocuments.verifyBaselineVersion")(function* (
  selector: { readonly kind: "public_baseline" },
  current: Revision,
  release: { readonly revision: Revision; readonly content: string },
) {
  const row = yield* readVersion(ownerFromSelector(selector), selector.kind, current);
  if (row === undefined) {
    return yield* new PersonaIntegrityError({
      anomaly: "missing",
      documentKind: selector.kind,
      revision: current,
    });
  }
  if (
    current === release.revision &&
    row.digest !== (yield* preparePersonaBody(release.content)).digest
  ) {
    return yield* new PersonaIntegrityError({
      anomaly: "tampered",
      documentKind: selector.kind,
      revision: current,
    });
  }
});

const makeCommit = (
  reads: ReturnType<typeof personaReads>,
  publish: ReturnType<typeof personaPublication>["publish"],
) =>
  Effect.fn("PersonaDocuments.commit")(function* (input: CommitInput) {
    const body = yield* preparePersonaBody(input.content);
    const sql = yield* SqlClient.SqlClient;
    const relativePath = blobRelativePath(
      ownerFromSelector(input.selector),
      input.selector.kind,
      body.digest,
    );
    const metadata = sql.withTransaction(commitMetadata(reads, input, body, relativePath));
    return yield* input.reuseRevision === undefined
      ? publish(input, relativePath, metadata)
      : metadata;
  });

const resolveRevertTarget = Effect.fn("PersonaDocuments.resolveRevertTarget")(function* (
  reads: ReturnType<typeof personaReads>,
  selector: PersonaDocumentSelector,
  requestedRevision?: Revision,
) {
  const current = yield* reads.materialize(selector);
  const targetRevision = requestedRevision ?? current.previousRevision;
  if (targetRevision === null) {
    return yield* new PersonaRevisionNotFoundError({ selector, revision: null });
  }
  return { targetRevision, content: yield* reads.contentAt(selector, targetRevision) };
});

type PersonaCommit = ReturnType<typeof makeCommit>;

const makeEnsurePublicBaseline = (reads: ReturnType<typeof personaReads>, commit: PersonaCommit) =>
  Effect.fn("PersonaDocuments.ensurePublicBaseline")(function* (
    release = {
      revision: Revision.make(PUBLIC_BASELINE_REVISION),
      content: PUBLIC_BASELINE_CONTENT,
    },
  ) {
    const selector = { kind: "public_baseline" } as const;
    const current = yield* reads.pointerRevision(selector);
    if (current !== null && current >= release.revision) {
      yield* verifyBaselineVersion(selector, current, release);
      return;
    }
    yield* commit({
      selector,
      expectedRevision: null,
      content: release.content,
      triggerSource: "product_release",
      sourceRef: null,
      releaseRevision: release.revision,
    });
  });

const makeEditAboutMe = (commit: PersonaCommit) =>
  Effect.fn("PersonaDocuments.editAboutMe")(function* (input: {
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

const makeRevert = (reads: ReturnType<typeof personaReads>, commit: PersonaCommit) =>
  Effect.fn("PersonaDocuments.revert")(function* (input: {
    readonly selector: PersonaDocumentSelector;
    readonly expectedRevision: Revision | null;
    readonly targetRevision?: Revision;
  }) {
    yield* assertUserWritable(input.selector, "revert");
    const { targetRevision, content } = yield* resolveRevertTarget(
      reads,
      input.selector,
      input.targetRevision,
    );
    return yield* commit({
      selector: input.selector,
      expectedRevision: input.expectedRevision,
      content,
      triggerSource: "user_revert",
      reuseRevision: targetRevision,
      sourceRef: null,
    });
  });

const makeReset = (commit: PersonaCommit) =>
  Effect.fn("PersonaDocuments.reset")(function* (input: {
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

const makeUpdateSelfAgreement = (commit: PersonaCommit) =>
  Effect.fn("PersonaDocuments.updateSelfAgreement")(function* (input: {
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

const makeUpdateSelfHabits = (commit: PersonaCommit) =>
  Effect.fn("PersonaDocuments.updateSelfHabits")(function* (input: {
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

const makeSeedInitialSelfHabits = (commit: PersonaCommit) =>
  Effect.fn("PersonaDocuments.seedInitialSelfHabits")(function* (
    botId: BotId,
    content: string,
    expectedRevision: null,
  ) {
    if (expectedRevision !== null) {
      return yield* new PersonaKindNotWritableError({
        documentKind: "self_habits",
        operation: "seed",
      });
    }
    return yield* commit({
      selector: { kind: "self_habits", botId },
      expectedRevision,
      content,
      triggerSource: "seed",
      sourceRef: null,
    });
  });

export const personaMutations = (
  files: PersonaFileContext,
  reads: ReturnType<typeof personaReads>,
) => {
  const { withStagedBlobs, publish } = personaPublication(files);
  const commit = makeCommit(reads, publish);
  return {
    withStagedBlobs,
    ensurePublicBaseline: makeEnsurePublicBaseline(reads, commit),
    editAboutMe: makeEditAboutMe(commit),
    revert: makeRevert(reads, commit),
    reset: makeReset(commit),
    updateSelfAgreement: makeUpdateSelfAgreement(commit),
    updateSelfHabits: makeUpdateSelfHabits(commit),
    seedInitialSelfHabits: makeSeedInitialSelfHabits(commit),
  };
};
