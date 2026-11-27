import {
  EditAboutMeCommand,
  ResetPersonaDocumentCommand,
  RevertPersonaDocumentCommand,
  type PersonaDocumentSelector,
} from "@exodus/contracts/bot";
import type { CommandEnvelope } from "@exodus/contracts/protocol/command";
import type { Revision } from "@exodus/contracts/protocol/identity";

import { makeCommandEnvelope } from "../../protocol/command/command.ts";

export const makeEditAboutMeEnvelope = (input: {
  readonly requestId: string;
  readonly expectedRevision: Revision | null;
  readonly content: string;
}): CommandEnvelope<typeof EditAboutMeCommand> =>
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
}): CommandEnvelope<typeof RevertPersonaDocumentCommand> =>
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
}): CommandEnvelope<typeof ResetPersonaDocumentCommand> =>
  makeCommandEnvelope({
    requestId: input.requestId,
    command: ResetPersonaDocumentCommand,
    payload: {
      selector: input.selector,
      expectedRevision: input.expectedRevision,
    },
  });
