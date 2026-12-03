import { sourceControlDefinitions } from "../../workspace/source-control/forge/sourceControlDefinitions.ts";

export {
  changeRequestsClosedBy,
  sourceControlDefinitions,
} from "../../workspace/source-control/forge/sourceControlDefinitions.ts";

function assertUniqueKinds<T extends string>(kinds: ReadonlyArray<T>): ReadonlyArray<T> {
  const seen = new Set<string>();
  for (const kind of kinds) {
    if (seen.has(kind)) {
      throw new Error(`Source control driver '${kind}' is registered more than once.`);
    }
    seen.add(kind);
  }
  return kinds;
}

/** Registry order, which is the order hosts are listed and probed in. */
export const BUILT_IN_SOURCE_CONTROL_DRIVER_KINDS = assertUniqueKinds(
  sourceControlDefinitions.definitions.map((definition) => definition.kind),
);
