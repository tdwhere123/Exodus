import { AuthFilesystemReadScope, AuthSettingsWriteScope } from "@exodus/contracts/access";
import {
  CLOUD_SPEECH_LABELS,
  CloudSpeechApiKey,
  CloudSpeechModelId,
  type CloudSpeechProvider,
  type EnvironmentSpeechModel,
  type SpeechAcceleration,
  type SpeechModelUnloadTimeout,
} from "@exodus/contracts/content";
import type { EnvironmentId } from "@exodus/contracts/protocol/identity";
import { cloudSpeechDisclosure } from "@exodus/shared/speechCopy";
import * as Schema from "effect/Schema";
import { msg, T, useGT, useMessages, Var } from "gt-react";
import { useEffect, useState, type ReactNode } from "react";

import { useEnvironmentScope } from "~/environments/access";
import { FormRow } from "~/ui/form/FormRow";
import { InsetGroup } from "~/ui/form/InsetGroup";
import { Button } from "~/ui/primitives/button";
import { Eye, EyeSlash } from "~/ui/icons";
import { Input } from "~/ui/primitives/input";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "~/ui/primitives/select";

import {
  SPEECH_ACTION_FAILED,
  suggestedSpeechModel,
  type SpeechCatalogError,
  type SpeechCatalogSnapshot,
} from "./speechCatalog";
import { useSpeechCatalog } from "./useSpeechCatalog";

const isCloudSpeechApiKey = Schema.is(CloudSpeechApiKey);
const isCloudModelId = Schema.is(CloudSpeechModelId);

const UNLOAD_TIMEOUTS = [
  { id: "immediately", label: msg("Immediately") },
  { id: "min_2", label: msg("2 minutes") },
  { id: "min_5", label: msg("5 minutes") },
  { id: "min_10", label: msg("10 minutes") },
  { id: "min_15", label: msg("15 minutes") },
  { id: "hour_1", label: msg("1 hour") },
  { id: "never", label: msg("Never") },
] as const;

function catalogErrorText(
  error: SpeechCatalogError | null,
  offline: string,
  failed: string,
): string | null {
  if (!error) return null;
  if (error.kind === "offline") return offline;
  if (error.text === SPEECH_ACTION_FAILED) return failed;
  return error.text;
}

export function EnvironmentSpeechSettings(props: {
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string | undefined;
  readonly provider: CloudSpeechProvider | null;
  readonly language: string;
  readonly streamingControl?: ReactNode;
  readonly translationControl?: ReactNode;
  readonly openRouterModel: string;
  readonly onOpenRouterModel: (model: string) => void;
}) {
  const gt = useGT();
  const { provider } = props;
  const translate = useMessages();
  const { snapshot, controller } = useSpeechCatalog(props.environmentId);
  const canManage = useEnvironmentScope(props.environmentId, AuthSettingsWriteScope);
  const canReadFiles = useEnvironmentScope(props.environmentId, AuthFilesystemReadScope);
  const [linkPath, setLinkPath] = useState("");
  const [confirmRemoveId, setConfirmRemoveId] = useState<string | null>(null);

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- loads saved key flags without contacting a provider
  useEffect(() => {
    if (!provider || !controller) return;
    void controller.loadCloudKeys();
  }, [controller, provider]);

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- the remote catalog is needed only by the visible provider picker
  useEffect(() => {
    if (provider !== "openrouter" || !controller) return;
    void controller.loadCloudModels();
  }, [controller, provider]);

  const error = catalogErrorText(
    snapshot.error,
    gt("Connect an environment to manage speech models."),
    gt("Could not update speech settings."),
  );
  const status = snapshot.status?.supported === true ? snapshot.status : null;
  const unloadTimeout = UNLOAD_TIMEOUTS.find((item) => item.id === status?.modelUnloadTimeout);
  const busy = snapshot.intent !== null;
  const destination = props.environmentLabel ?? gt("this environment");

  return (
    <div data-slot="environment-speech-settings">
      <InsetGroup>
        {!provider ? (
          <>
            {snapshot.phase === "loading" || snapshot.phase === "idle" ? (
              <FormRow label={<T>Speech models</T>} description={<T>Loading speech models…</T>} />
            ) : null}
            {snapshot.phase === "failed" ? (
              <FormRow
                label={<T>Speech models</T>}
                description={error}
                control={
                  <Button size="xs" variant="secondary" onClick={() => void controller?.reload()}>
                    <T>Retry</T>
                  </Button>
                }
              />
            ) : null}
            {error && snapshot.phase === "ready" ? (
              <FormRow
                label={<T>Speech models</T>}
                description={<span role="alert">{error}</span>}
                control={
                  <Button
                    size="xs"
                    variant="secondary"
                    disabled={busy}
                    onClick={() => void controller?.reload()}
                  >
                    <T>Retry</T>
                  </Button>
                }
              />
            ) : null}
            {snapshot.status?.supported === false ? (
              <FormRow label={<T>Speech models</T>} description={snapshot.status.reason} />
            ) : (
              snapshot.phase === "ready" && (
                <div data-slot="speech-inventory">
                  <h3 data-slot="form-section-title">
                    <T>Speech models</T>
                  </h3>
                  {snapshot.models.length === 0 && (
                    <p role="status">
                      <T>No speech models available</T>
                    </p>
                  )}
                  <SpeechModelCatalog
                    language={props.language}
                    snapshot={snapshot}
                    renderModel={(model) => (
                      <SpeechModelRow
                        key={model.id}
                        model={model}
                        snapshot={snapshot}
                        canManage={canManage}
                        busy={busy}
                        confirmRemove={confirmRemoveId === model.id}
                        onDownload={() => void controller?.download(model.id)}
                        onCancel={() => void controller?.cancel(model.id)}
                        onSelect={() => void controller?.select(model.id)}
                        onPrepare={() => void controller?.prepare()}
                        onAskRemove={() => setConfirmRemoveId(model.id)}
                        onCancelRemove={() => setConfirmRemoveId(null)}
                        onRemove={() => {
                          setConfirmRemoveId(null);
                          void controller?.remove(model.id);
                        }}
                      />
                    )}
                  />
                </div>
              )
            )}
            {status && (
              <details data-slot="settings-secondary-disclosure">
                <summary>
                  <T>Advanced transcription</T>
                </summary>
                {snapshot.phase === "ready" && status.supportsStreaming
                  ? props.streamingControl
                  : null}
                {snapshot.phase === "ready" && status.supportsTranslation
                  ? props.translationControl
                  : null}
                {status.supportsModelLinking !== false ? (
                  <FormRow
                    label={<T>Link model cache</T>}
                    description={<T>Use model files that already exist on this environment.</T>}
                    layout="stacked"
                    control={
                      <form
                        data-slot="settings-inline-form"
                        onSubmit={(event) => {
                          event.preventDefault();
                          void controller?.link(linkPath).then(() => setLinkPath(""));
                        }}
                      >
                        <Input
                          size="compact"
                          value={linkPath}
                          disabled={!canManage || !canReadFiles || busy}
                          aria-label={gt("Model cache path")}
                          placeholder={gt("Path on {environment}", { environment: destination })}
                          onValueChange={setLinkPath}
                        />
                        <Button
                          type="submit"
                          size="xs"
                          variant="secondary"
                          disabled={
                            !canManage || !canReadFiles || busy || linkPath.trim().length === 0
                          }
                        >
                          <T>Link</T>
                        </Button>
                      </form>
                    }
                  />
                ) : null}
                <FormRow
                  label={<T>Acceleration</T>}
                  description={<T>Run local transcription on the CPU or a specific GPU.</T>}
                  control={
                    <Select
                      value={status.acceleration}
                      disabled={!canManage || busy}
                      onValueChange={(value) => {
                        if (typeof value === "string")
                          void controller?.setAcceleration(value as SpeechAcceleration);
                      }}
                    >
                      <SelectTrigger
                        size="sm"
                        data-slot="settings-select-trigger"
                        aria-label={gt("Acceleration")}
                      >
                        <SelectValue>
                          {status.acceleration === "auto"
                            ? gt("Auto")
                            : status.acceleration === "cpu"
                              ? gt("CPU")
                              : (status.gpuDevices.find(
                                  (device) => `gpu:${device.id}` === status.acceleration,
                                )?.name ?? status.acceleration)}
                        </SelectValue>
                      </SelectTrigger>
                      <SelectPopup>
                        <SelectItem value="auto">
                          <T>Auto</T>
                        </SelectItem>
                        <SelectItem value="cpu">
                          <T>CPU</T>
                        </SelectItem>
                        {status.gpuDevices.map((device) => (
                          <SelectItem key={device.id} value={`gpu:${device.id}`}>
                            {device.name}
                          </SelectItem>
                        ))}
                      </SelectPopup>
                    </Select>
                  }
                />
                <FormRow
                  label={<T>Unload model</T>}
                  description={<T>How long the local model stays in memory after dictation.</T>}
                  control={
                    <Select
                      value={status.modelUnloadTimeout}
                      disabled={!canManage || busy}
                      onValueChange={(value) => {
                        if (typeof value === "string") {
                          void controller?.setUnloadTimeout(value as SpeechModelUnloadTimeout);
                        }
                      }}
                    >
                      <SelectTrigger
                        size="sm"
                        data-slot="settings-select-trigger"
                        aria-label={gt("Unload model")}
                      >
                        <SelectValue>
                          {unloadTimeout ? translate(unloadTimeout.label) : gt("15 minutes")}
                        </SelectValue>
                      </SelectTrigger>
                      <SelectPopup>
                        {UNLOAD_TIMEOUTS.map((item) => (
                          <SelectItem key={item.id} value={item.id}>
                            {translate(item.label)}
                          </SelectItem>
                        ))}
                      </SelectPopup>
                    </Select>
                  }
                />
              </details>
            )}
          </>
        ) : (
          <>
            {error && <span role="alert">{error}</span>}
            <FormRow
              key={provider}
              label={CLOUD_SPEECH_LABELS[provider]}
              description={cloudSpeechDisclosure(provider, destination, translate)}
              layout="stacked"
              control={
                <CloudSpeechKeyField
                  configured={snapshot.cloudKeys?.[provider] === true}
                  disabled={!canManage || busy}
                  onSave={(key) =>
                    controller?.saveCloudKey(provider, key) ?? Promise.resolve(false)
                  }
                  onClear={() => controller?.saveCloudKey(provider, null) ?? Promise.resolve(false)}
                />
              }
            />
            {provider === "openrouter" ? (
              <FormRow
                label={<T>OpenRouter model</T>}
                description={
                  snapshot.cloudModelsError ? (
                    <span role="alert">
                      {snapshot.cloudModelsError === SPEECH_ACTION_FAILED
                        ? gt("Could not load OpenRouter models.")
                        : snapshot.cloudModelsError}
                    </span>
                  ) : (
                    <T>OpenRouter has no default transcription model.</T>
                  )
                }
                control={
                  <Select
                    value={props.openRouterModel || null}
                    disabled={busy || !snapshot.cloudModels}
                    onValueChange={(value) => {
                      if (typeof value === "string" && isCloudModelId(value))
                        props.onOpenRouterModel(value);
                    }}
                  >
                    <SelectTrigger
                      size="sm"
                      data-slot="settings-select-trigger"
                      aria-label={gt("OpenRouter model")}
                    >
                      <SelectValue>
                        {snapshot.cloudModels?.find((model) => model.id === props.openRouterModel)
                          ?.name ??
                          (props.openRouterModel || gt("Choose a model"))}
                      </SelectValue>
                    </SelectTrigger>
                    <SelectPopup>
                      {(snapshot.cloudModels ?? []).map((model) => (
                        <SelectItem key={model.id} value={model.id}>
                          {model.name}
                        </SelectItem>
                      ))}
                    </SelectPopup>
                  </Select>
                }
              />
            ) : null}
          </>
        )}{" "}
      </InsetGroup>
    </div>
  );
}

const MODEL_PAGE_SIZE = 12;

function SpeechModelCatalog({
  language,
  snapshot,
  renderModel,
}: {
  readonly snapshot: SpeechCatalogSnapshot;
  readonly language: string;
  readonly renderModel: (model: EnvironmentSpeechModel) => ReactNode;
}) {
  const gt = useGT();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [limit, setLimit] = useState(MODEL_PAGE_SIZE);
  const pinned: EnvironmentSpeechModel[] = [];
  const downloads: EnvironmentSpeechModel[] = [];
  for (const model of snapshot.models) {
    const inUse =
      model.active || model.state !== "downloadable" || model.id === snapshot.download?.modelId;
    (inUse ? pinned : downloads).push(model);
  }
  if (!pinned.length && downloads.length) {
    const suggested = suggestedSpeechModel(downloads, language);
    if (suggested) {
      pinned.push(suggested);
      downloads.splice(downloads.indexOf(suggested), 1);
    }
  }
  pinned.sort((a, b) => Number(b.active) - Number(a.active));
  const terms = query.trim().toLowerCase().split(/\s+/u).filter(Boolean);
  const results = open
    ? downloads.filter(({ name, id, languages }) => {
        const text = [name, id, ...languages].join(" ").toLowerCase();
        return terms.every((term) => text.includes(term));
      })
    : [];

  return (
    <>
      {pinned.map(renderModel)}
      {downloads.length > 0 && (
        <details
          data-slot="settings-secondary-disclosure"
          data-speech-downloads=""
          open={open}
          onToggle={(event) => setOpen(event.currentTarget.open)}
        >
          <summary>
            <T>
              Models available to download (<Var>{downloads.length}</Var>)
            </T>
          </summary>
          {open && (
            <div data-slot="speech-download-catalog">
              <Input
                size="sm"
                type="search"
                aria-label={gt("Search models")}
                placeholder={gt("Search models")}
                value={query}
                onValueChange={(value) => {
                  setQuery(value);
                  setLimit(MODEL_PAGE_SIZE);
                }}
              />
              {results.length === 0 ? (
                <p role="status">
                  <T>No matching models</T>
                </p>
              ) : (
                results.slice(0, limit).map(renderModel)
              )}
              {results.length > limit && (
                <Button
                  size="xs"
                  variant="secondary"
                  onClick={() => setLimit((n) => n + MODEL_PAGE_SIZE)}
                >
                  <T>Show more models</T>
                </Button>
              )}
            </div>
          )}
        </details>
      )}
    </>
  );
}

function SpeechModelRow(props: {
  readonly model: EnvironmentSpeechModel;
  readonly snapshot: SpeechCatalogSnapshot;
  readonly canManage: boolean;
  readonly busy: boolean;
  readonly confirmRemove: boolean;
  readonly onDownload: () => void;
  readonly onCancel: () => void;
  readonly onSelect: () => void;
  readonly onPrepare: () => void;
  readonly onAskRemove: () => void;
  readonly onCancelRemove: () => void;
  readonly onRemove: () => void;
}) {
  const gt = useGT();
  const { model } = props;
  const download = props.snapshot.download?.modelId === model.id ? props.snapshot.download : null;
  const inProgress =
    download !== null || model.state === "downloading" || model.state === "verifying";
  const sizeMb = model.size > 0 ? Math.ceil(model.size / (1024 * 1024)) : null;
  return (
    <FormRow
      label={model.name}
      description={
        <>
          {sizeMb !== null && <>{gt("{size} MB", { size: sizeMb })} · </>}
          {inProgress ? (
            <span data-slot="speech-model-progress">
              <span
                role="progressbar"
                aria-label={gt("Speech model download progress")}
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={download?.progress ?? undefined}
              >
                {model.state === "verifying" || download?.verifying
                  ? gt("Verifying…")
                  : download?.progress === null || download?.progress === undefined
                    ? gt("Starting download…")
                    : gt("{progress}% downloaded", { progress: download.progress })}
              </span>
            </span>
          ) : (
            <span data-slot="settings-mono-value">
              {model.active
                ? gt("In use")
                : model.state === "installed"
                  ? gt("Installed")
                  : gt("Not installed")}
            </span>
          )}
        </>
      }
      control={
        <span
          data-slot="speech-model-actions"
          data-model-id={model.id}
          data-model-state={model.state}
        >
          {inProgress ? (
            <Button
              size="xs"
              variant="outline"
              disabled={!props.canManage}
              onClick={props.onCancel}
            >
              <T>Cancel download</T>
            </Button>
          ) : null}
          {model.state === "downloadable" && !inProgress ? (
            <Button
              size="xs"
              variant="secondary"
              disabled={!props.canManage || props.busy}
              onClick={props.onDownload}
            >
              <T>Download</T>
            </Button>
          ) : null}
          {model.state === "installed" && !model.active ? (
            <Button
              size="xs"
              variant="secondary"
              disabled={!props.canManage || props.busy}
              onClick={props.onSelect}
            >
              <T>Use</T>
            </Button>
          ) : null}
          {model.state === "installed" && model.active ? (
            <Button
              size="xs"
              variant="secondary"
              disabled={!props.canManage || props.busy}
              onClick={props.onPrepare}
            >
              <T>Prepare</T>
            </Button>
          ) : null}
          {model.state === "installed" ? (
            props.confirmRemove ? (
              <>
                <Button
                  size="xs"
                  variant="ghost-destructive"
                  disabled={!props.canManage || props.busy}
                  onClick={props.onRemove}
                >
                  <T>Confirm remove</T>
                </Button>
                <Button size="xs" variant="ghost" onClick={props.onCancelRemove}>
                  <T>Keep</T>
                </Button>
              </>
            ) : (
              <Button
                size="xs"
                variant="ghost"
                disabled={!props.canManage || props.busy}
                onClick={props.onAskRemove}
              >
                <T>Remove</T>
              </Button>
            )
          ) : null}
        </span>
      }
    />
  );
}

export function CloudSpeechKeyField(props: {
  readonly configured: boolean;
  readonly disabled: boolean;
  readonly onSave: (key: string) => Promise<boolean>;
  readonly onClear: () => Promise<boolean>;
}) {
  const gt = useGT();
  const [draft, setDraft] = useState("");
  const [visible, setVisible] = useState(false);
  const [saving, setSaving] = useState(false);
  const key = draft.trim();
  const canSave = isCloudSpeechApiKey(key);
  const save = async () => {
    if (!canSave || saving || props.disabled) return;
    setSaving(true);
    const saved = await props.onSave(key);
    setSaving(false);
    if (!saved) return;
    setDraft("");
    setVisible(false);
  };
  return (
    <div data-slot="cloud-speech-key">
      <div data-slot="provider-key-field">
        <Input
          size="compact"
          font="mono"
          type={visible ? "text" : "password"}
          autoComplete="off"
          spellCheck={false}
          value={draft}
          onValueChange={setDraft}
          aria-label={gt("Cloud speech API key")}
          placeholder={props.configured ? gt("Key saved") : gt("API key")}
        />
        <button
          type="button"
          data-slot="provider-key-eye"
          aria-label={visible ? gt("Hide API key") : gt("Show API key")}
          onClick={() => setVisible((current) => !current)}
        >
          {visible ? (
            <EyeSlash size={13} weight="regular" aria-hidden="true" />
          ) : (
            <Eye size={13} weight="regular" aria-hidden="true" />
          )}
        </button>
      </div>
      <div data-slot="settings-inline-actions">
        <Button
          size="xs"
          variant="secondary"
          disabled={!canSave || saving || props.disabled}
          onClick={() => void save()}
        >
          <T>Save key</T>
        </Button>
        {props.configured ? (
          <Button
            size="xs"
            variant="ghost"
            disabled={saving || props.disabled}
            onClick={() => void props.onClear()}
          >
            <T>Remove key</T>
          </Button>
        ) : null}
      </div>
      <span data-slot="cloud-speech-key-status">
        {props.configured ? gt("Key saved") : gt("No key saved")}
      </span>
    </div>
  );
}
