import { createAttachmentEnvironmentAtoms } from "@exodus/client-runtime/content";

import { connectionAtomRuntime } from "../connection/runtime";

export const attachmentEnvironment = createAttachmentEnvironmentAtoms(connectionAtomRuntime);
