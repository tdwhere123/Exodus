import {
  EXODUS_PERSONA_QUERY_METHODS,
  EXODUS_WS_METHODS,
  EditAboutMeCommand,
  ResetPersonaDocumentCommand,
  RevertPersonaDocumentCommand,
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
      selector: input.selector,
      expectedRevision: input.expectedRevision,
    },
  });

export const personaCurrentQuery = {
  method: EXODUS_PERSONA_QUERY_METHODS.current,
  request: (input: PersonaCurrentQueryRequest): PersonaCurrentQueryRequest => input,
};

export const personaHistoryQuery = {
  method: EXODUS_PERSONA_QUERY_METHODS.history,
  request: (selector: PersonaDocumentSelector) => ({ selector }),
};
