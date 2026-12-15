import { T, useGT } from "gt-react";
import { useState } from "react";

import { AutosaveStatus } from "~/ui/form/AutosaveStatus";
import {
  ArrowClockwise,
  Check,
  GoogleLogo,
  Lock,
  PencilSimple,
  SignOut,
  UploadSimple,
} from "~/ui/icons";
import { Button } from "~/ui/primitives/button";
import { ActivityHeatmap } from "./ActivityHeatmap";
import {
  formatCountValue,
  formatHandle,
  formatTokenCount,
  resolveInitials,
  UNKNOWN_METRIC,
  type ReplyStylePreference,
  type SettingsSurfaceProps,
} from "./settingsTypes";
import "./settings.css";

const ROW_CLS = "flex flex-wrap items-center gap-1.5";
const STATUS_CLS = `${ROW_CLS} text-(length:--ex-text-caption) leading-(--ex-leading-caption) text-(--ex-text-muted)`;

// The text measures the field in both modes, including wrapped lines and IME input.
function InlineField({
  label,
  value,
  display = value,
  placeholder,
  onChange,
  multiline = false,
  options,
}: {
  label: string;
  value: string;
  display?: string;
  placeholder?: string;
  onChange?: ((value: string) => void) | undefined;
  multiline?: boolean;
  options?: ReadonlyArray<readonly [string, string]>;
}) {
  const controlProps = {
    "aria-label": label,
    value,
    "data-slot": "personal-field-control" as const,
  };
  return (
    <span
      className="relative inline-grid max-w-full min-w-10 px-1.25 py-0.5 align-middle"
      data-slot="personal-field"
      data-editable={onChange ? "" : undefined}
    >
      <span
        className="whitespace-pre-wrap"
        data-slot="personal-field-text"
        aria-hidden={onChange && !options ? true : undefined}
      >
        {display || placeholder}
        {multiline ? "\u200b" : ""}
      </span>
      {onChange &&
        (options ? (
          <select {...controlProps} onChange={(e) => onChange(e.currentTarget.value)}>
            {options.map(([val, name]) => (
              <option key={val} value={val}>
                {name}
              </option>
            ))}
          </select>
        ) : multiline ? (
          <textarea
            {...controlProps}
            placeholder={placeholder}
            rows={1}
            onChange={(e) => onChange(e.currentTarget.value)}
          />
        ) : (
          <input
            {...controlProps}
            placeholder={placeholder}
            onChange={(e) => onChange(e.currentTarget.value)}
          />
        ))}
    </span>
  );
}

export function PersonalCenterSection({
  profile,
  defaultEditing = false,
  defaultHeatmapMode,
  autosaveStatus = "idle",
  autosaveError,
  avatarUploading,
  avatarError,
  ...actions
}: Pick<
  SettingsSurfaceProps,
  | "profile"
  | "autosaveStatus"
  | "autosaveError"
  | "defaultEditing"
  | "defaultHeatmapMode"
  | "onUpdateProfile"
  | "onUploadAvatar"
  | "avatarUploading"
  | "avatarError"
  | "onSyncGoogleAvatar"
  | "onSignInGoogle"
  | "onSignOutGoogle"
  | "onConfigureGoogleClient"
  | "googleSignInNotice"
  | "googleSignInPhase"
  | "googleSignInPending"
>) {
  const gt = useGT();
  const [editing, setEditing] = useState(defaultEditing);
  const [failedUrl, setFailedUrl] = useState<string>();
  const update = editing ? actions.onUpdateProfile : undefined;
  const canEdit = Boolean(actions.onUpdateProfile || actions.onUploadAvatar);

  const account = profile.googleAccount;
  const signedAccount = account.signedIn ? account : undefined;
  const email = signedAccount?.email;
  const handle = formatHandle(profile.handle);
  const avatarUrl = profile.avatarUrl || signedAccount?.photoUrl;
  const googlePhase = actions.googleSignInPhase ?? "idle";

  const days = (count: number | null) =>
    count === null ? UNKNOWN_METRIC : gt("{count} d", { count: formatCountValue(count) });
  const metrics = [
    [gt("Joined"), profile.stats.joinedAt ?? UNKNOWN_METRIC],
    [gt("Days together"), days(profile.stats.daysTogether)],
    [gt("Current streak"), days(profile.stats.currentStreakDays)],
    [gt("Conversations"), formatCountValue(profile.stats.conversationCount)],
    [
      profile.stats.tokensWindowLabel ?? gt("Tokens (90d)"),
      formatTokenCount(profile.stats.totalTokens),
    ],
  ] as const;

  const replyStyles: Record<ReplyStylePreference, string> = {
    concise: gt("Concise"),
    balanced: gt("Balanced"),
    detailed: gt("Detailed"),
  };
  const renderStatus = (phase: string, role: "status" | "alert", text: React.ReactNode) => (
    <span
      className={STATUS_CLS}
      data-google-sign-in={phase}
      data-slot="personal-account-status"
      role={role}
    >
      {text}
    </span>
  );

  return (
    <div
      className="grid min-w-0 wrap-anywhere"
      data-slot="personal-center"
      data-editing={editing ? "" : undefined}
    >
      <div className={ROW_CLS} data-slot="personal-action-bar">
        {!account.signedIn ? (
          <div data-slot="personal-google-sign-in">
            <Button
              size="xs"
              variant="secondary"
              disabled={
                !actions.onSignInGoogle || googlePhase === "loading" || actions.googleSignInPending
              }
              onClick={actions.onSignInGoogle}
            >
              <GoogleLogo size={14} weight="regular" aria-hidden="true" />
              {googlePhase === "configure" ? (
                <T>Set up Google sign-in</T>
              ) : googlePhase === "error" ? (
                <T>Retry Google sign-in</T>
              ) : (
                <T>Sign in with Google</T>
              )}
            </Button>
            {actions.googleSignInPending
              ? renderStatus("waiting", "status", <T>Waiting for Google sign-in…</T>)
              : null}
            {actions.googleSignInNotice
              ? renderStatus(
                  googlePhase,
                  googlePhase === "error" ? "alert" : "status",
                  actions.googleSignInNotice,
                )
              : null}
            {actions.onConfigureGoogleClient &&
            googlePhase !== "configure" &&
            googlePhase !== "loading" &&
            !actions.googleSignInPending ? (
              <details data-slot="personal-google-advanced">
                <summary>
                  <T>Advanced</T>
                </summary>
                <Button size="xs" variant="ghost-muted" onClick={actions.onConfigureGoogleClient}>
                  <T>Google client ID</T>
                </Button>
              </details>
            ) : null}
          </div>
        ) : (
          <div className={ROW_CLS} data-slot="personal-google-group">
            <span className={STATUS_CLS} data-slot="personal-account-status">
              <GoogleLogo size={14} weight="regular" aria-hidden="true" />
              <T>Signed in with Google</T>
            </span>
            <div className={ROW_CLS} data-slot="personal-account-actions">
              {account.photoUrl &&
              account.photoUrl !== profile.avatarUrl &&
              actions.onSyncGoogleAvatar ? (
                <Button size="xs" variant="ghost-muted" onClick={actions.onSyncGoogleAvatar}>
                  <ArrowClockwise size={13} weight="regular" aria-hidden="true" />
                  <T>Sync Google photo</T>
                </Button>
              ) : null}
              {actions.onSignOutGoogle ? (
                <Button size="xs" variant="ghost-muted" onClick={actions.onSignOutGoogle}>
                  <SignOut size={13} weight="regular" aria-hidden="true" />
                  <T>Sign out</T>
                </Button>
              ) : null}
            </div>
          </div>
        )}
        <div
          className="ms-auto flex flex-wrap items-center gap-3"
          data-slot="personal-action-trailing"
        >
          <span className={STATUS_CLS} data-slot="personal-account-status">
            <Lock size={13} weight="regular" aria-hidden="true" />
            <T>Local only</T>
          </span>
          <Button
            size="xs"
            variant={editing ? "secondary" : "ghost-muted"}
            disabled={!canEdit}
            aria-pressed={editing}
            onClick={() => setEditing(!editing)}
          >
            {editing ? (
              <Check size={13} weight="regular" aria-hidden="true" />
            ) : (
              <PencilSimple size={13} weight="regular" aria-hidden="true" />
            )}
            {editing ? <T>Done</T> : <T>Edit</T>}
          </Button>
        </div>
      </div>

      <header
        className="grid min-w-0 justify-items-center gap-1 pb-1 text-center"
        data-slot="personal-hero"
      >
        <div
          className={`group/avatar relative mb-2 grid aspect-square place-items-center overflow-hidden rounded-full border-0 bg-(--ex-surface-subtle) ${avatarUploading ? "opacity-72" : ""}`}
          data-slot="personal-avatar-shell"
          data-uploading={avatarUploading ? "" : undefined}
        >
          {avatarUrl && avatarUrl !== failedUrl ? (
            <img
              src={avatarUrl}
              alt=""
              className="h-full w-full object-cover"
              data-slot="personal-avatar-image"
              onError={() => setFailedUrl(avatarUrl)}
            />
          ) : (
            <span
              className="text-(length:--ex-text-display) font-medium text-(--ex-accent)"
              aria-hidden="true"
              data-slot="personal-avatar-monogram"
            >
              {resolveInitials(profile.displayName || signedAccount?.displayName || "")}
            </span>
          )}
          {editing && actions.onUploadAvatar ? (
            <button
              type="button"
              className="absolute inset-0 grid cursor-pointer place-items-center border-0 text-(--ex-text) opacity-0 transition-opacity duration-(--ex-duration-micro) ease-(--ex-ease-crisp) group-hover/avatar:opacity-100 focus-visible:opacity-100"
              data-slot="personal-avatar-upload"
              aria-label={avatarUploading ? gt("Uploading avatar") : gt("Upload avatar")}
              disabled={avatarUploading}
              onClick={actions.onUploadAvatar}
            >
              <UploadSimple size={18} weight="regular" aria-hidden="true" />
            </button>
          ) : null}
        </div>
        {avatarUploading ? (
          <span
            className="text-(length:--ex-text-caption) leading-(--ex-leading-caption) text-(--ex-text-muted)"
            data-slot="personal-avatar-feedback"
            role="status"
          >
            <T>Updating avatar…</T>
          </span>
        ) : avatarError ? (
          <span
            className="text-(length:--ex-text-caption) leading-(--ex-leading-caption) text-(--ex-error)"
            data-slot="personal-avatar-error"
            role="alert"
          >
            {avatarError}
          </span>
        ) : null}
        <h1
          className="m-0 max-w-full text-(length:--ex-text-display) leading-(--ex-leading-display) font-medium tracking-(--ex-tracking-display)"
          data-slot="personal-name"
        >
          <InlineField
            label={gt("Display name")}
            value={profile.displayName}
            placeholder={gt("Personal profile")}
            onChange={update && ((displayName) => update({ displayName }))}
          />
        </h1>
        <div
          className="min-h-[1lh] max-w-full text-(length:--ex-text-ui) leading-(--ex-leading-caption) text-(--ex-text-muted)"
          data-slot="personal-subtitle"
        >
          {(handle || update) && (
            <InlineField
              label={gt("Handle")}
              value={profile.handle}
              display={handle}
              placeholder={gt("@handle")}
              onChange={update && ((value) => update({ handle: value }))}
            />
          )}
          {email && (
            <span>
              {(handle || update) && " · "}
              {email}
            </span>
          )}
        </div>
      </header>

      <div className="min-w-0" data-slot="personal-stats-container">
        <dl
          aria-label={gt("Personal summary")}
          className="m-0 grid grid-cols-5 items-stretch border-0 py-3.5 tabular-nums"
          data-slot="personal-stats-strip"
        >
          {metrics.map(([label, value]) => (
            <div
              key={label}
              className="flex min-w-0 flex-col-reverse justify-end gap-1 text-center wrap-anywhere [&+&]:border-s [&+&]:border-(--ex-border)"
              data-slot="personal-stat-item"
            >
              <dt
                className="text-(length:--ex-text-micro) leading-(--ex-leading-micro) text-(--ex-text-muted)"
                data-slot="personal-stat-label"
              >
                {label}
              </dt>
              <dd
                className="m-0 text-(length:--ex-text-ui) leading-(--ex-leading-ui) font-medium text-(--ex-text) tabular-nums"
                data-slot="personal-stat-value"
              >
                {value}
              </dd>
            </div>
          ))}
        </dl>
      </div>

      <section
        aria-label={gt("About me")}
        className="grid min-w-0 gap-2.5 rounded-(--ex-radius-card) border-0 bg-(--ex-surface) px-5 py-4 shadow-(--ex-card-ring-shadow)"
        data-slot="personal-about"
      >
        <div
          className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1"
          data-slot="personal-section-header"
        >
          <h2
            className="m-0 text-(length:--ex-text-ui) leading-(--ex-leading-ui) font-medium"
            data-slot="personal-section-title"
          >
            <T>About me</T>
          </h2>
          <div className="inline-flex min-w-0 items-center gap-2" data-slot="settings-page-status">
            <AutosaveStatus
              status={autosaveStatus}
              {...(autosaveError === undefined ? {} : { errorMessage: autosaveError })}
            />
            {autosaveStatus === "saved" && autosaveError ? (
              <span data-slot="autosave-status-detail" role="status">
                {autosaveError}
              </span>
            ) : null}
          </div>
        </div>
        <div
          className="pt-2 pb-2.5 text-start text-(length:--ex-text-body) leading-(--ex-leading-body)"
          data-slot="personal-bio"
        >
          <InlineField
            label={gt("Bio")}
            value={profile.bio}
            placeholder={gt("Short introduction")}
            multiline
            onChange={update && ((bio) => update({ bio }))}
          />
        </div>
        <div
          className="flex flex-wrap justify-start gap-x-4.5 gap-y-1.5 border-t border-(--ex-border) pt-2.5 text-(length:--ex-text-caption) leading-(--ex-leading-caption) text-(--ex-text-muted) tabular-nums"
          data-slot="personal-preferences-strip"
        >
          {(
            [
              ["language", gt("Preferred language")],
              ["replyStyle", gt("Reply style")],
              ["workingHours", gt("Working hours")],
            ] as const
          ).map(([key, prefLabel]) => (
            <div
              key={key}
              className="inline-flex max-w-full items-baseline gap-1 text-start"
              data-slot="personal-preference-item"
            >
              <span>{prefLabel}</span>
              {key === "replyStyle" ? (
                <InlineField
                  label={prefLabel}
                  value={profile.preferences.replyStyle}
                  display={replyStyles[profile.preferences.replyStyle]}
                  options={Object.entries(replyStyles)}
                  onChange={
                    update &&
                    ((val) => update({ preferences: { replyStyle: val as ReplyStylePreference } }))
                  }
                />
              ) : (
                <InlineField
                  label={prefLabel}
                  value={profile.preferences[key]}
                  placeholder={update ? gt("Add") : UNKNOWN_METRIC}
                  onChange={update && ((val) => update({ preferences: { [key]: val } }))}
                />
              )}
            </div>
          ))}
        </div>
      </section>

      <ActivityHeatmap
        days={profile.activityDays}
        totalLabel={profile.activityTotalLabel}
        defaultMode={defaultHeatmapMode}
      />
    </div>
  );
}
