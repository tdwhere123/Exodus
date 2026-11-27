import * as Exit from "effect/Exit";
import * as Schema from "effect/Schema";

import { ExodusProjectFile } from "@exodus/contracts/workspace";

import { fromLenientJson } from "../host/schemaJson.ts";

export const ExodusProjectFileFromJson = fromLenientJson(ExodusProjectFile);

const decodeExodusProjectFile = Schema.decodeExit(ExodusProjectFileFromJson);

export function parseExodusProjectFile(contents: string): ExodusProjectFile | null {
  const decoded = decodeExodusProjectFile(contents);
  return Exit.isSuccess(decoded) ? decoded.value : null;
}
