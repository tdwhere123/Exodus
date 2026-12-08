import {
  MAX_ADMISSION_QUEUE,
  MAX_CONCURRENT_HEAVY,
  MAX_SAFETY_WATERMARK_BYTES,
  MIN_ADMISSION_QUEUE,
  MIN_CONCURRENT_HEAVY,
  MIN_SAFETY_WATERMARK_BYTES,
  type ResourceAdmissionSettings,
} from "@exodus/contracts/host";
import { T, Var, useGT } from "gt-react";
import { useState } from "react";

import { FormRow } from "~/ui/form/FormRow";
import { FormSection } from "~/ui/form/FormSection";
import { InsetGroup } from "~/ui/form/InsetGroup";
import { formatBytes } from "~/ui/formatBytes";
import { Button } from "~/ui/primitives/button";
import { admissionSettingsFromDraft, type CapacityReading } from "./hostCapacity";

const MiB = 1024 * 1024;

export interface AdmissionSettingsPanelProps {
  readonly savedKey: string;
  readonly disk: CapacityReading;
  readonly gpu: CapacityReading;
  readonly safetyWatermarkMiB: string;
  readonly maxConcurrentHeavy: string;
  readonly maxQueue: string;
  readonly savedWatermarkBytes: number;
  /** False until this host's settings snapshot has been read. */
  readonly settingsRead?: boolean | undefined;
  readonly canSave: boolean;
  readonly onSave?: ((value: ResourceAdmissionSettings) => void) | undefined;
}

function CapacityValue({
  slot,
  reading,
}: {
  readonly slot: string;
  readonly reading: CapacityReading;
}) {
  if (reading.state === "unknown") {
    return (
      <span data-slot={slot} data-capacity="unknown">
        <T>Not detected</T>
      </span>
    );
  }
  return (
    <span data-slot={slot} data-capacity="measured">
      {formatBytes(reading.bytes)}
    </span>
  );
}

export function AdmissionSettingsPanel({
  savedKey,
  disk,
  gpu,
  safetyWatermarkMiB,
  maxConcurrentHeavy,
  maxQueue,
  savedWatermarkBytes,
  settingsRead = true,
  canSave,
  onSave,
}: AdmissionSettingsPanelProps) {
  const gt = useGT();
  const [draftKey, setDraftKey] = useState(savedKey);
  const [watermark, setWatermark] = useState(safetyWatermarkMiB);
  const [heavy, setHeavy] = useState(maxConcurrentHeavy);
  const [queue, setQueue] = useState(maxQueue);
  const [invalid, setInvalid] = useState<ReadonlyArray<string>>([]);
  if (draftKey !== savedKey) {
    setDraftKey(savedKey);
    setWatermark(safetyWatermarkMiB);
    setHeavy(maxConcurrentHeavy);
    setQueue(maxQueue);
    setInvalid([]);
  }

  const disabled = !canSave || !onSave;
  const field = (name: string, label: string, value: string, onChange: (value: string) => void) => (
    <input
      aria-label={label}
      data-slot="budget-field"
      data-invalid={invalid.includes(name) ? "" : undefined}
      inputMode="numeric"
      disabled={disabled}
      value={value}
      onChange={(event) => onChange(event.currentTarget.value)}
    />
  );

  return (
    <FormSection
      title={<T>Admission and capacity</T>}
      description={
        <T>
          The safety watermark must stay between{" "}
          <Var>{String(MIN_SAFETY_WATERMARK_BYTES / MiB)}</Var> and{" "}
          <Var>{String(MAX_SAFETY_WATERMARK_BYTES / MiB)}</Var> MiB. Heavy work uses{" "}
          <Var>{String(MIN_CONCURRENT_HEAVY)}</Var>–<Var>{String(MAX_CONCURRENT_HEAVY)}</Var> slots,
          and the queue holds <Var>{String(MIN_ADMISSION_QUEUE)}</Var>–
          <Var>{String(MAX_ADMISSION_QUEUE)}</Var> waiters.
        </T>
      }
    >
      <InsetGroup>
        <FormRow
          label={<T>Disk available</T>}
          description={<T>Free space on the host volume. An unreadable disk stays not detected.</T>}
          control={<CapacityValue slot="host-disk-available" reading={disk} />}
        />
        <FormRow
          label={<T>GPU memory available</T>}
          description={
            <T>Optional GPU memory. A GPU that cannot be measured stays not detected, not zero.</T>
          }
          control={<CapacityValue slot="host-gpu-available" reading={gpu} />}
        />
        {settingsRead ? (
          <>
            <FormRow
              label={<T>Safety watermark (MiB)</T>}
              description={
                <T>
                  Saved watermark: <Var>{formatBytes(savedWatermarkBytes)}</Var>. Enter a whole
                  number of MiB.
                </T>
              }
              control={field(
                "safetyWatermarkMiB",
                gt("Safety watermark in MiB"),
                watermark,
                setWatermark,
              )}
            />
            <FormRow
              label={<T>Heavy concurrency slots</T>}
              control={field("maxConcurrentHeavy", gt("Heavy concurrency slots"), heavy, setHeavy)}
            />
            <FormRow
              label={<T>Admission queue limit</T>}
              control={field("maxQueue", gt("Admission queue limit"), queue, setQueue)}
            />
            <FormRow
              label={<T>Save admission settings</T>}
              description={
                invalid.length > 0 ? (
                  <T>One of the admission values is outside the safe range.</T>
                ) : (
                  <T>Values outside the safe range are rejected and are not saved.</T>
                )
              }
              control={
                <Button
                  size="xs"
                  variant="secondary"
                  disabled={disabled}
                  onClick={() => {
                    const committed = admissionSettingsFromDraft({
                      safetyWatermarkMiB: watermark,
                      maxConcurrentHeavy: heavy,
                      maxQueue: queue,
                    });
                    if (!committed.ok) {
                      setInvalid(committed.fields);
                      return;
                    }
                    setInvalid([]);
                    onSave?.(committed.value);
                  }}
                >
                  <T>Save admission</T>
                </Button>
              }
            />
          </>
        ) : (
          <FormRow
            label={<T>Admission settings are not loaded</T>}
            description={
              <T>The current watermark stays in place until this host's settings have been read.</T>
            }
            control={<span data-slot="admission-readiness" data-read="false" />}
          />
        )}
      </InsetGroup>
    </FormSection>
  );
}
