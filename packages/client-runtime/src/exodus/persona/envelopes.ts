import {
  EXODUS_PERSONA_QUERY_METHODS,
  EXODUS_WS_METHODS,
  EditAboutMeCommand,
  ReadPersonaDocumentsCommand,
  ReadPersonaHistoryCommand,
  ResetPersonaDocumentCommand,
  RevertPersonaDocumentCommand,
  type BotId,
  type CommandEnvelope,
  type PersonaCurrentQueryRequest,
  type PersonaDocumentSelector,
  type Revision,
} from "@t3tools/contracts/exodus";
import type { Atom } from "effect/reactivity";

import type { EnvironmentRegistry } from "../../connection/registry.ts";
import { createEnvironmentRpcCommand } from "../../state/runtime.ts";
import { makeCommandEnvelope } from "../command.ts";

export function createPersonaDispatchCommand<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
) {
  return createEnvironmentRpcCommand(runtime, {
    label: "environment-data:exodus:persona",
    tag: EXODUS_WS_METHODS.dispatchCommand,
  });
}

export const makeEditAboutMeEnvelope = (input: {
  readonly requestId: string;
  readonly expectedRevision: Revision | null;
  readonly content: string;
}): CommandEnvelope =>
  makeCommandEnvelope({
    requestId: input.requestId,
    command: EditAboutMeCommand,
    payload: {
      actor: { kind: "user" },
      expectedRevision: input.expectedRevision,
      content: input.content,
    },
  });

export const makeRevertPersonaEnvelope = (input: {
  readonly requestId: string;
  readonly selector: PersonaDocumentSelector;
  readonly expectedRevision: Revision | null;
  readonly targetRevision?: Revision;
}): CommandEnvelope =>
  makeCommandEnvelope({
    requestId: input.requestId,
    command: RevertPersonaDocumentCommand,
    payload: {
      actor: { kind: "user" },
      selector: input.selector,
      expectedRevision: input.expectedRevision,
      ...(input.targetRevision === undefined ? {} : { targetRevision: input.targetRevision }),
    },
  });

export const makeResetPersonaEnvelope = (input: {
  readonly requestId: string;
  readonly selector: PersonaDocumentSelector;
  readonly expectedRevision: Revision | null;
}): CommandEnvelope =>
  makeCommandEnvelope({
    requestId: input.requestId,
    command: ResetPersonaDocumentCommand,
    payload: {
      actor: { kind: "user" },
      selector: input.selector,
      expectedRevision: input.expectedRevision,
    },
  });

export const makeReadPersonaEnvelope = (input: {
  readonly requestId: string;
  readonly botId?: BotId;
  readonly selector?: PersonaDocumentSelector;
}): CommandEnvelope =>
  makeCommandEnvelope({
    requestId: input.requestId,
    command: ReadPersonaDocumentsCommand,
    payload: {
      actor: { kind: "user" },
      ...(input.botId === undefined ? {} : { botId: input.botId }),
      ...(input.selector === undefined ? {} : { selector: input.selector }),
    },
  });

export const makeReadPersonaHistoryEnvelope = (input: {
  readonly requestId: string;
  readonly selector: PersonaDocumentSelector;
}): CommandEnvelope =>
  makeCommandEnvelope({
    requestId: input.requestId,
    command: ReadPersonaHistoryCommand,
    payload: { actor: { kind: "user" }, selector: input.selector },
  });

export const personaCurrentQuery = {
  method: EXODUS_PERSONA_QUERY_METHODS.current,
  request: (input: PersonaCurrentQueryRequest = {}): PersonaCurrentQueryRequest => input,
};

export const personaHistoryQuery = {
  method: EXODUS_PERSONA_QUERY_METHODS.history,
  request: (selector: PersonaDocumentSelector) => ({ selector }),
};
