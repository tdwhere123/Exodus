import * as Cause from "effect/Cause";

const MAX_FAILURE_DIAGNOSTIC_VALUES = 8;
const MAX_FAILURE_DIAGNOSTIC_VALUE_LENGTH = 128;
const bounded = (v: string) => v.slice(0, MAX_FAILURE_DIAGNOSTIC_VALUE_LENGTH);

function readStringField(value: unknown, field: "_tag" | "operation"): string | undefined {
  try {
    if (typeof value !== "object" || value === null) return undefined;
    const candidate = (value as Record<string, unknown>)[field];
    return typeof candidate === "string" ? bounded(candidate) : undefined;
  } catch {
    return field === "_tag" ? "Uninspectable" : undefined;
  }
}

function diagnosticValueTag(value: unknown): string {
  const tag = readStringField(value, "_tag");
  if (tag !== undefined) return tag;
  try {
    return value instanceof Error ? bounded(value.name) : typeof value;
  } catch {
    return "Uninspectable";
  }
}

const addUniqueDiagnosticValue = (values: Array<string>, value: string | undefined) => {
  if (value === undefined || values.length >= MAX_FAILURE_DIAGNOSTIC_VALUES) return;
  if (!values.includes(value)) values.push(value);
};

export function remoteRefreshFailureDiagnostics(cause: Cause.Cause<unknown>) {
  const failureTags: Array<string> = [];
  const failureOperations: Array<string> = [];
  const defectTags: Array<string> = [];
  let failureCount = 0;
  let defectCount = 0;
  let interruptionCount = 0;

  for (const reason of cause.reasons) {
    if (Cause.isFailReason(reason)) {
      failureCount += 1;
      addUniqueDiagnosticValue(failureTags, diagnosticValueTag(reason.error));
      addUniqueDiagnosticValue(failureOperations, readStringField(reason.error, "operation"));
      continue;
    }
    if (Cause.isDieReason(reason)) {
      defectCount += 1;
      addUniqueDiagnosticValue(defectTags, diagnosticValueTag(reason.defect));
      continue;
    }
    interruptionCount += 1;
  }

  return {
    reasonCount: cause.reasons.length,
    failureCount,
    failureTags,
    failureOperations,
    defectCount,
    defectTags,
    interruptionCount,
  };
}
