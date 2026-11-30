import type { ReactNode } from "react";

import { APP_DISPLAY_NAME } from "~/host/branding";
import "../cn";

export function StandalonePage({ children }: { readonly children: ReactNode }) {
  return (
    <div
      data-slot="standalone-page"
      className="flex h-full items-center-safe justify-center overflow-y-auto scrollbar-gutter-both bg-(--ex-canvas) px-4 py-10 text-(color:--ex-text) sm:px-6"
    >
      <section className="w-full max-w-xl rounded-2xl border border-(--ex-border) bg-(--ex-surface) p-6 shadow-(--ex-shadow-floating)">
        {children}
      </section>
    </div>
  );
}

export function StandalonePageHeader({
  context,
  title,
  description,
}: {
  readonly context?: ReactNode;
  readonly title: ReactNode;
  readonly description: ReactNode;
}) {
  return (
    <>
      <div className="flex items-baseline justify-between gap-3 text-(color:--ex-text-muted)">
        <span className="text-lg font-semibold tracking-tight text-(color:--ex-text)">
          {APP_DISPLAY_NAME}
        </span>
        {context ? <span className="text-sm">{context}</span> : null}
      </div>
      <h1 className="mt-6 text-xl leading-tight font-semibold text-(color:--ex-text)">{title}</h1>
      <p className="mt-2 text-sm text-(color:--ex-text-muted)">{description}</p>
    </>
  );
}
