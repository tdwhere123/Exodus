import { T, useGT } from "gt-react";
import { motion, type Transition } from "motion/react";
import {
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ComponentProps,
  type ReactNode,
} from "react";

import { writeTextToClipboard } from "~/ui/hooks/useCopyToClipboard";
import { CaretRight, Check, Copy, Eye, EyeSlash } from "~/ui/icons";
import { Button } from "~/ui/primitives/button";
import { Input } from "~/ui/primitives/input";

export const MONO = {
  size: "compact",
  font: "mono",
  autoComplete: "off",
  spellCheck: false,
} as const;
export const cRow = "flex flex-wrap items-center justify-between gap-x-3 gap-y-2.5 min-w-0";
export const cCard = `${cRow} rounded-(--ex-field-radius) bg-(--ex-surface) py-2 pr-2.5 pl-3 shadow-(--ex-card-ring-shadow)`;
export const cStack =
  "flex min-w-0 flex-col gap-2 rounded-(--ex-field-radius) bg-(--ex-surface) py-2 pr-2.5 pl-3 shadow-(--ex-card-ring-shadow)";
export const cActs = "inline-flex min-w-0 flex-wrap items-center gap-2";
export const cMono = "font-mono text-(length:--ex-text-micro) text-(--ex-text-muted) tabular-nums";
export const cLbl =
  "text-(length:--ex-text-micro) leading-(--ex-leading-micro) text-(--ex-text-muted)";
export const cErr =
  "mt-2 rounded-(--ex-radius-row) bg-(--ex-diff-del-bg) px-2.5 py-1.75 text-(length:--ex-text-caption) leading-(--ex-leading-caption) text-(--ex-error)";
const cPills =
  "mb-2 inline-flex flex-wrap items-center gap-0.5 rounded-(--ex-radius-pill) bg-(--ex-well-bg) p-0.5";
const cPill =
  "relative inline-flex h-6 cursor-pointer items-center rounded-(--ex-radius-pill) px-2.5 text-(length:--ex-text-micro) font-medium text-(--ex-text-muted) outline-none hover:text-(--ex-text) aria-pressed:text-(--ex-text) focus-visible:ring-2 focus-visible:ring-(--ex-focus-rim) focus-visible:ring-inset";
const cPillBg =
  "pointer-events-none absolute inset-0 z-0 rounded-(--ex-radius-pill) bg-(--ex-segmented-thumb,var(--ex-surface)) shadow-(--ex-pill-lift-shadow)";
const cPlain =
  "inline-flex flex-none cursor-pointer items-center gap-1.25 p-0 text-(length:--ex-text-caption) font-medium whitespace-nowrap text-(--ex-text-muted) outline-none transition-colors disabled:cursor-not-allowed disabled:opacity-55 focus-visible:underline focus-visible:underline-offset-3";

export const SetupField = (p: { readonly label: ReactNode; readonly children: ReactNode }) => (
  <label className="flex min-w-0 flex-col gap-1">
    <span className={cLbl}>{p.label}</span>
    {p.children}
  </label>
);

export const PlainBtn = ({
  danger,
  ...r
}: { readonly danger?: boolean } & Omit<ComponentProps<"button">, "type">) => (
  <button
    type="button"
    className={`${cPlain} ${danger ? "hover:text-(--ex-error)" : "hover:text-(--ex-text)"}`}
    {...r}
  />
);

export const DisclosureCaret = ({ open }: { readonly open: boolean }) => (
  <CaretRight
    size={11}
    weight="regular"
    aria-hidden="true"
    data-slot="provider-disclosure-caret"
    data-expanded={open ? "" : undefined}
  />
);

export function SecretInput(p: {
  readonly value: string;
  readonly visible: boolean;
  readonly ariaLabel?: string;
  readonly placeholder: string;
  readonly onValueChange: (v: string) => void;
  readonly onToggleVisible: () => void;
}) {
  const gt = useGT();
  const Icon = p.visible ? EyeSlash : Eye;
  return (
    <div data-slot="provider-key-field">
      <Input
        {...MONO}
        type={p.visible ? "text" : "password"}
        value={p.value}
        onValueChange={p.onValueChange}
        aria-label={p.ariaLabel}
        placeholder={p.placeholder}
      />
      <button
        type="button"
        data-slot="provider-key-eye"
        aria-label={p.visible ? gt("Hide API key") : gt("Show API key")}
        onClick={p.onToggleVisible}
      >
        <Icon size={13} weight="regular" aria-hidden="true" />
      </button>
    </div>
  );
}

export function PillGroup<T extends string>(p: {
  readonly ariaLabel: string;
  readonly layoutId: string;
  readonly value: T;
  readonly transition: Transition;
  readonly items: ReadonlyArray<{
    readonly id: T;
    readonly label: ReactNode;
    readonly testId?: string;
    readonly disabled?: boolean;
  }>;
  readonly onSelect: (id: T) => void;
}) {
  return (
    <div role="group" aria-label={p.ariaLabel} className={cPills}>
      {p.items.map((it) => {
        const active = it.id === p.value;
        return (
          <button
            key={it.id}
            type="button"
            className={cPill}
            data-testid={it.testId}
            aria-pressed={active}
            disabled={it.disabled}
            onClick={() => p.onSelect(it.id)}
          >
            {active ? (
              <motion.span
                aria-hidden="true"
                layoutId={p.layoutId}
                className={cPillBg}
                transition={p.transition}
              />
            ) : null}
            <span className="relative z-1 inline-flex items-center gap-1.25">{it.label}</span>
          </button>
        );
      })}
    </div>
  );
}

export function CodeForm(p: {
  readonly value: string;
  readonly ariaLabel: string;
  readonly placeholder: string;
  readonly disabled: boolean;
  readonly onValueChange: (v: string) => void;
  readonly onSubmit: () => void;
}) {
  const on = Boolean(p.value.trim());
  return (
    <form
      className="flex w-full items-center gap-2"
      onSubmit={(e) => (e.preventDefault(), on && p.onSubmit())}
    >
      <Input
        {...MONO}
        value={p.value}
        onValueChange={p.onValueChange}
        aria-label={p.ariaLabel}
        placeholder={p.placeholder}
      />
      <Button
        type="submit"
        size="xs"
        variant={on ? "default" : "secondary"}
        disabled={!on || p.disabled}
      >
        <T>Submit</T>
      </Button>
    </form>
  );
}

// Keep lock across unmounts so a delayed clipboard write cannot overwrite a newer code copy.
let deviceCodeWritePending = false;
const listeners = new Set<() => void>();
const setPending = (pending: boolean) => {
  deviceCodeWritePending = pending;
  for (const fn of listeners) fn();
};
const subscribe = (fn: () => void) => (listeners.add(fn), () => void listeners.delete(fn));

export function CopyButton(p: {
  readonly code: string;
  readonly flowId: string | null;
  readonly interactionId: string;
  readonly open: boolean;
}) {
  const gt = useGT();
  const key = `${p.code}\0${p.flowId ?? ""}\0${p.interactionId}\0${p.open}`;
  const [s, setS] = useState({ key, fb: "idle" as "idle" | "copied" | "failed" });
  const pending = useSyncExternalStore(
    subscribe,
    () => deviceCodeWritePending,
    () => false,
  );
  const mounted = useRef("");
  const timer = useRef<number | undefined>(undefined);
  if (s.key !== key) setS({ key, fb: "idle" });

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- Own the clipboard receipt and timer for the mounted challenge.
  useLayoutEffect(() => {
    mounted.current = key;
    return () => {
      mounted.current = "";
      window.clearTimeout(timer.current);
      timer.current = undefined;
    };
  }, [key]);

  const onCopy = async () => {
    if (!p.open || deviceCodeWritePending) return;
    window.clearTimeout(timer.current);
    setS({ key, fb: "idle" });
    setPending(true);
    const ok = await writeTextToClipboard(p.code).catch(() => false);
    setPending(false);
    if (key !== mounted.current) return;
    setS({ key, fb: ok ? "copied" : "failed" });
    if (ok) timer.current = window.setTimeout(() => setS((c) => ({ ...c, fb: "idle" })), 2000);
  };
  const copied = s.fb === "copied";
  const Icon = copied ? Check : Copy;
  return (
    <>
      <Button
        size="xs"
        variant="ghost-muted"
        aria-busy={pending || undefined}
        onClick={() => void onCopy()}
      >
        <Icon size={12} weight="regular" aria-hidden="true" />
        {copied ? <T>Copied</T> : <T>Copy</T>}
      </Button>
      {s.fb === "failed" ? (
        <div role="status" className={cErr}>
          {gt("Failed to copy text to the clipboard.")}
        </div>
      ) : null}
    </>
  );
}
