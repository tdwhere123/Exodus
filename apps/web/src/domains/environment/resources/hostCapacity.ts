import {
  MAX_ADMISSION_QUEUE,
  MAX_CONCURRENT_HEAVY,
  MAX_HEAVY_MEMORY_BYTES,
  MAX_SAFETY_WATERMARK_BYTES,
  MIN_ADMISSION_QUEUE,
  MIN_CONCURRENT_HEAVY,
  MIN_HEAVY_MEMORY_BYTES,
  MIN_SAFETY_WATERMARK_BYTES,
  type ResourceAdmissionSettings,
} from "@exodus/contracts/host";

const MiB = 1024 * 1024;

export type CapacityReading =
  | { readonly state: "measured"; readonly bytes: number }
  | { readonly state: "unknown" };

/** A missing probe, an unknown provenance, or a non-finite byte count stays unknown. A measured 0 does not. */
function readMeasuredCapacity(
  bytes: number | null | undefined,
  provenance: string | null | undefined,
  measuredProvenance: string,
): CapacityReading {
  if (provenance !== measuredProvenance) return { state: "unknown" };
  if (typeof bytes !== "number" || !Number.isFinite(bytes) || bytes < 0)
    return { state: "unknown" };
  return { state: "measured", bytes };
}

export function readDiskCapacity(
  host: {
    readonly diskAvailableBytes?: number | null | undefined;
    readonly diskProvenance?: string | null | undefined;
  } | null,
): CapacityReading {
  if (!host) return { state: "unknown" };
  return readMeasuredCapacity(host.diskAvailableBytes, host.diskProvenance, "statfs");
}

export function readGpuCapacity(
  host: {
    readonly gpuAvailableBytes?: number | null | undefined;
    readonly gpuProvenance?: string | null | undefined;
  } | null,
): CapacityReading {
  if (!host) return { state: "unknown" };
  return readMeasuredCapacity(host.gpuAvailableBytes, host.gpuProvenance, "nvidia_smi");
}

/** Format a normalized `[0, 1]` utilization ratio as percentage digits (e.g. `0.5` -> `"50.0"`). */
export function formatUtilizationRatioPercent(
  ratio: number | null | undefined,
  fractionDigits = 1,
): string | null {
  if (typeof ratio !== "number" || !Number.isFinite(ratio) || ratio < 0) return null;
  const percent = Math.min(1, ratio) * 100;
  return fractionDigits === 0 ? String(Math.round(percent)) : percent.toFixed(fractionDigits);
}

export function watermarkMiBDraft(bytes: number): string {
  if (!Number.isSafeInteger(bytes) || bytes % MiB !== 0) return "";
  return String(bytes / MiB);
}

function parseBoundedInteger(text: string, minimum: number, maximum: number): number | null {
  const trimmed = text.trim();
  if (!/^\d+$/u.test(trimmed)) return null;
  const value = Number(trimmed);
  if (!Number.isSafeInteger(value) || value < minimum || value > maximum) return null;
  return value;
}

export function admissionSettingsFromDraft(draft: {
  readonly safetyWatermarkMiB: string;
  readonly heavyMemoryEstimateMiB: string;
  readonly linuxOperationLimitMiB: string;
  readonly maxConcurrentHeavy: string;
  readonly maxQueue: string;
}):
  | { readonly ok: true; readonly value: ResourceAdmissionSettings }
  | { readonly ok: false; readonly fields: readonly string[] } {
  const fields: string[] = [];
  const watermarkMiB = parseBoundedInteger(
    draft.safetyWatermarkMiB,
    MIN_SAFETY_WATERMARK_BYTES / MiB,
    MAX_SAFETY_WATERMARK_BYTES / MiB,
  );
  const heavyMemoryEstimateMiB = parseBoundedInteger(
    draft.heavyMemoryEstimateMiB,
    MIN_HEAVY_MEMORY_BYTES / MiB,
    MAX_HEAVY_MEMORY_BYTES / MiB,
  );
  const linuxOperationLimitMiB = parseBoundedInteger(
    draft.linuxOperationLimitMiB,
    MIN_HEAVY_MEMORY_BYTES / MiB,
    MAX_HEAVY_MEMORY_BYTES / MiB,
  );
  const maxConcurrentHeavy = parseBoundedInteger(
    draft.maxConcurrentHeavy,
    MIN_CONCURRENT_HEAVY,
    MAX_CONCURRENT_HEAVY,
  );
  const maxQueue = parseBoundedInteger(draft.maxQueue, MIN_ADMISSION_QUEUE, MAX_ADMISSION_QUEUE);
  if (watermarkMiB === null) fields.push("safetyWatermarkMiB");
  if (heavyMemoryEstimateMiB === null) fields.push("heavyMemoryEstimateMiB");
  if (linuxOperationLimitMiB === null) fields.push("linuxOperationLimitMiB");
  if (maxConcurrentHeavy === null) fields.push("maxConcurrentHeavy");
  if (maxQueue === null) fields.push("maxQueue");
  if (
    watermarkMiB === null ||
    heavyMemoryEstimateMiB === null ||
    linuxOperationLimitMiB === null ||
    maxConcurrentHeavy === null ||
    maxQueue === null
  ) {
    return { ok: false, fields };
  }
  return {
    ok: true,
    value: {
      safetyWatermarkBytes: watermarkMiB * MiB,
      maxConcurrentHeavy,
      maxQueue,
      heavyMemoryEstimateBytes: heavyMemoryEstimateMiB * MiB,
      linuxOperationLimitBytes: linuxOperationLimitMiB * MiB,
    },
  };
}
