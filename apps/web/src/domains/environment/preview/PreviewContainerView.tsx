import type { PreviewResourceRef } from "@exodus/contracts/protocol/resource-ref";
import type { ReactNode } from "react";
import { BrowserSurfaceSlot } from "./BrowserSurfaceSlot";

export type PreviewViewAdapter =
  | {
      readonly kind: "desktop";
      readonly runtimeTabId: string;
      readonly layoutVersion?: string | number;
      readonly takeover?: ReactNode;
    }
  | {
      readonly kind: "stream";
      readonly renderStream: (resource: PreviewResourceRef, visible: boolean) => ReactNode;
    };

export function PreviewContainerView({
  resource,
  adapter,
  visible,
  className,
}: {
  readonly resource: PreviewResourceRef;
  readonly adapter: PreviewViewAdapter;
  readonly visible: boolean;
  readonly className?: string;
}) {
  if (adapter.kind === "stream") return adapter.renderStream(resource, visible);
  return (
    <>
      {adapter.takeover ?? null}
      <BrowserSurfaceSlot
        key={adapter.runtimeTabId}
        tabId={adapter.runtimeTabId}
        visible={visible}
        {...(adapter.layoutVersion === undefined ? {} : { layoutVersion: adapter.layoutVersion })}
        {...(className === undefined ? {} : { className })}
      />
    </>
  );
}
