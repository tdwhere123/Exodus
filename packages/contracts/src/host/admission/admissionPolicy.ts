import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

const MiB = 1024 ** 2;
const GiB = 1024 ** 3;

export const MIN_HEAVY_MEMORY_BYTES = 256 * MiB;
export const MAX_HEAVY_MEMORY_BYTES = 64 * GiB;
export const DEFAULT_HEAVY_MEMORY_BYTES = GiB;

export const MIN_SAFETY_WATERMARK_BYTES = 256 * 1024 * 1024;
export const MAX_SAFETY_WATERMARK_BYTES = 64 * GiB;
export const DEFAULT_SAFETY_WATERMARK_BYTES = 2 * GiB;
export const MIN_CONCURRENT_HEAVY = 1;
export const MAX_CONCURRENT_HEAVY = 4;
export const MIN_ADMISSION_QUEUE = 1;
export const MAX_ADMISSION_QUEUE = 64;

const integerBetween = (minimum: number, maximum: number) =>
  Schema.Number.check(
    Schema.makeFilter(
      (value: number) => Number.isSafeInteger(value) && value >= minimum && value <= maximum,
      { expected: `an integer from ${minimum} through ${maximum}` },
    ),
  );

const heavyMemoryBytes = integerBetween(MIN_HEAVY_MEMORY_BYTES, MAX_HEAVY_MEMORY_BYTES)
  .check(
    Schema.makeFilter((value: number) => value % MiB === 0, { expected: "a whole number of MiB" }),
  )
  .pipe(Schema.withDecodingDefault(Effect.succeed(DEFAULT_HEAVY_MEMORY_BYTES)));

export const ResourceAdmissionSettings = Schema.Struct({
  safetyWatermarkBytes: integerBetween(MIN_SAFETY_WATERMARK_BYTES, MAX_SAFETY_WATERMARK_BYTES),
  maxConcurrentHeavy: integerBetween(MIN_CONCURRENT_HEAVY, MAX_CONCURRENT_HEAVY),
  maxQueue: integerBetween(MIN_ADMISSION_QUEUE, MAX_ADMISSION_QUEUE),
  heavyMemoryEstimateBytes: heavyMemoryBytes,
  linuxOperationLimitBytes: heavyMemoryBytes,
});
export type ResourceAdmissionSettings = typeof ResourceAdmissionSettings.Type;

export const DEFAULT_RESOURCE_ADMISSION_SETTINGS: ResourceAdmissionSettings = {
  safetyWatermarkBytes: DEFAULT_SAFETY_WATERMARK_BYTES,
  maxConcurrentHeavy: 1,
  maxQueue: 32,
  heavyMemoryEstimateBytes: DEFAULT_HEAVY_MEMORY_BYTES,
  linuxOperationLimitBytes: DEFAULT_HEAVY_MEMORY_BYTES,
};
