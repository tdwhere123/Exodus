import { DEFAULT_SERVER_SETTINGS, type UsageModelPriceOverride } from "@exodus/contracts/host";
import { T, useGT, Var } from "gt-react";
import { useId, useState } from "react";

import { FormRow } from "~/ui/form/FormRow";
import { Button } from "~/ui/primitives/button";
import { Input } from "~/ui/primitives/input";
import { SettingsDisclosure, SettingsGroup, SettingsSelectRow } from "./SettingsFields";
import type { UsageBreakdownRow } from "../settingsTypes";
import {
  parseUsagePrice,
  usageAliasDestination,
  usagePriceDraft,
  type UsagePreferences,
  type UsagePriceDraft,
} from "./usagePreferences";

function retentionOptions(current: UsagePreferences["usageHistoryRetentionDays"]) {
  const standard = DEFAULT_SERVER_SETTINGS.usageHistoryRetentionDays;
  const days = new Set([30, 180, 365]);
  if (standard !== "unlimited") days.add(standard);
  if (current !== "unlimited") days.add(current);
  return [
    ...Array.from(days)
      .sort((a, b) => a - b)
      .map((day) => ({
        value: String(day),
        label:
          day === standard ? (
            <T>
              Default (<Var>{day}</Var> days)
            </T>
          ) : day === 1 ? (
            <T>1 day</T>
          ) : (
            <T>
              <Var>{day}</Var> days
            </T>
          ),
      })),
    { value: "unlimited", label: <T>Unlimited</T> },
  ];
}

function PriceRule({
  model,
  current,
  update,
}: {
  readonly model: string;
  readonly current: UsageModelPriceOverride | undefined;
  readonly update: UsagePreferences["update"];
}) {
  const gt = useGT();
  const [draft, setDraft] = useState(() => usagePriceDraft(current));
  const price = parseUsagePrice(draft);
  const persisted = usagePriceDraft(current);
  const fields = ["input", "output", "cacheRead", "cacheWrite"] as const;
  const dirty = fields.some((field) => draft[field] !== persisted[field]);
  const labels: Record<keyof UsagePriceDraft, string> = {
    input: gt("Input price"),
    output: gt("Output price"),
    cacheRead: gt("Cache read price"),
    cacheWrite: gt("Cache write price"),
  };
  return (
    <SettingsGroup
      title={<T>Custom price</T>}
      description={
        <T>
          USD per million tokens. This replaces reported costs for this model. Blank cache prices
          use the input price; zero means free.
        </T>
      }
    >
      {fields.map((field) => (
        <FormRow
          key={field}
          label={labels[field]}
          control={
            <Input
              aria-label={labels[field]}
              inputMode="decimal"
              size="sm"
              placeholder={
                field === "cacheRead" || field === "cacheWrite" ? gt("Use input price") : undefined
              }
              value={draft[field]}
              disabled={!update}
              onChange={(event) => setDraft({ ...draft, [field]: event.currentTarget.value })}
            />
          }
        />
      ))}
      <FormRow
        label={<T>Price override</T>}
        description={
          dirty && !price ? (
            <T>Enter input and output prices. All prices must be zero or greater.</T>
          ) : undefined
        }
        control={
          <span className="inline-flex flex-wrap justify-end gap-2">
            {current ? (
              <Button
                size="xs"
                variant="ghost"
                disabled={!update}
                onClick={() => update?.({ usagePriceOverrides: { [model]: null } })}
              >
                <T>Reset price</T>
              </Button>
            ) : null}
            <Button
              size="xs"
              variant="secondary"
              disabled={!update || !dirty || !price}
              onClick={() => {
                if (price) update?.({ usagePriceOverrides: { [model]: price } });
              }}
            >
              <T>Save price</T>
            </Button>
          </span>
        }
      />
    </SettingsGroup>
  );
}

function ModelRule({
  model,
  preferences,
}: {
  readonly model: string;
  readonly preferences: UsagePreferences;
}) {
  const gt = useGT();
  const { usageModelAliases: aliases, usagePriceOverrides: prices, update } = preferences;
  const current = Object.hasOwn(aliases, model) ? aliases[model] : undefined;
  const price = Object.hasOwn(prices, model) ? prices[model] : undefined;
  const [target, setTarget] = useState(current ?? "");
  const next = target.trim();
  const terminal = usageAliasDestination(aliases, model, next);
  const active =
    current === next
      ? terminal
      : current
        ? usageAliasDestination(aliases, model, current)
        : undefined;
  return (
    <>
      <SettingsGroup
        title={<T>Model alias</T>}
        description={
          <T>
            Group usage under another model and use its price. This does not change which model
            runs.
          </T>
        }
      >
        <FormRow
          label={<T>Count usage as</T>}
          control={
            <Input
              size="sm"
              font="mono"
              aria-label={gt("Count usage as")}
              value={target}
              disabled={!update}
              onChange={(e) => setTarget(e.currentTarget.value)}
            />
          }
        />
        <FormRow
          label={<T>Alias</T>}
          description={
            next && !terminal ? (
              <span role="alert">
                <T>This alias would create or enter a loop.</T>
              </span>
            ) : active ? (
              <T>
                Currently grouped under <Var>{active}</Var>.
              </T>
            ) : undefined
          }
          control={
            <span className="inline-flex flex-wrap justify-end gap-2">
              {current ? (
                <Button
                  size="xs"
                  variant="ghost"
                  disabled={!update}
                  onClick={() => update?.({ usageModelAliases: { [model]: null } })}
                >
                  <T>Remove alias</T>
                </Button>
              ) : null}
              <Button
                size="xs"
                variant="secondary"
                disabled={!update || !terminal || next === current}
                onClick={() => {
                  if (terminal) update?.({ usageModelAliases: { [model]: next } });
                }}
              >
                <T>Save alias</T>
              </Button>
            </span>
          }
        />
      </SettingsGroup>
      {active ? (
        <SettingsGroup title={<T>Custom price</T>}>
          <FormRow
            label={
              <T>
                Edit the price on <Var>{active}</Var>.
              </T>
            }
            description={price ? <T>The saved price for this alias is inactive.</T> : undefined}
            control={
              price ? (
                <Button
                  size="xs"
                  variant="ghost"
                  disabled={!update}
                  onClick={() => update?.({ usagePriceOverrides: { [model]: null } })}
                >
                  <T>Reset price</T>
                </Button>
              ) : undefined
            }
          />
        </SettingsGroup>
      ) : (
        <PriceRule key={JSON.stringify(price)} model={model} current={price} update={update} />
      )}
    </>
  );
}

function UsageRules({
  preferences,
  models,
}: {
  readonly preferences: UsagePreferences;
  readonly models: readonly UsageBreakdownRow[];
}) {
  const gt = useGT();
  const {
    usageHistoryRetentionDays: retention,
    usageModelAliases: aliases,
    usagePriceOverrides: prices,
    update,
  } = preferences;
  const inputId = useId();
  const [id, setId] = useState("");
  const model = id.trim();
  const known = Array.from(
    new Set([
      ...Object.keys(aliases),
      ...Object.values(aliases),
      ...Object.keys(prices),
      ...models.map((row) => row.label),
    ]),
  ).sort();
  return (
    <>
      <SettingsGroup
        title={<T>Host usage settings</T>}
        description={!update ? <T>Read-only</T> : undefined}
      >
        <SettingsSelectRow
          label={<T>Cached usage history</T>}
          ariaLabel={gt("Cached usage history")}
          description={
            <T>How long to retain usage from removed logs. Original logs are not deleted.</T>
          }
          value={String(retention)}
          disabled={!update}
          options={retentionOptions(retention)}
          onValueChange={(value) =>
            update?.({
              usageHistoryRetentionDays: value === "unlimited" ? "unlimited" : Number(value),
            })
          }
        />
        {known.length ? (
          <SettingsSelectRow
            label={<T>Recent or configured model</T>}
            ariaLabel={gt("Recent or configured model")}
            options={[
              { value: "", label: <T>Enter a model ID</T> },
              ...known.map((name) => ({ value: name, label: name })),
            ]}
            value={known.includes(model) ? model : ""}
            onValueChange={setId}
          />
        ) : null}
        <FormRow
          label={<T>Model ID</T>}
          htmlFor={inputId}
          description={
            <T>
              Use the full ID from the usage report, such as provider/model. These rules affect
              estimates, not your provider bill.
            </T>
          }
          control={
            <Input
              id={inputId}
              size="sm"
              font="mono"
              value={id}
              onChange={(e) => setId(e.currentTarget.value)}
            />
          }
        />
      </SettingsGroup>
      {model ? (
        <ModelRule
          key={JSON.stringify([model, aliases[model]])}
          model={model}
          preferences={preferences}
        />
      ) : null}
    </>
  );
}

export function UsagePreferencesSection({
  preferences,
  models,
}: {
  readonly preferences: UsagePreferences | null;
  readonly models: readonly UsageBreakdownRow[];
}) {
  return (
    <SettingsDisclosure summary={<T>History and model costs</T>} slot="usage-metric-category">
      {preferences ? (
        <UsageRules preferences={preferences} models={models} />
      ) : (
        <p role="status">
          <T>Waiting for usage settings from this host.</T>
        </p>
      )}
    </SettingsDisclosure>
  );
}
