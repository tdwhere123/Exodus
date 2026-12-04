import { assert, it } from "@effect/vitest";

import { definiteWorkerDispatchFailure } from "../../../src/work/attempt/workReconciler.ts";

it("treats a missing isolated worker cwd as a definite dispatch failure", () => {
  assert.equal(
    definiteWorkerDispatchFailure({
      _tag: "RuntimePolicyResolveError",
      cause: "Missing isolated worker cwd.",
    }),
    "Missing isolated worker cwd.",
  );
  assert.equal(
    definiteWorkerDispatchFailure({
      _tag: "RuntimePolicyResolveError",
      cause: new Error("Missing isolated worker cwd."),
    }),
    "Missing isolated worker cwd.",
  );
  assert.equal(
    definiteWorkerDispatchFailure({
      _tag: "RuntimePolicyResolveError",
      cause: "Project not found.",
    }),
    "Worker dispatch was rejected by runtime policy.",
  );
  assert.isNull(definiteWorkerDispatchFailure(new Error("socket hang up")));
});
