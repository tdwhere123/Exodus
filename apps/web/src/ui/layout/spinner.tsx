import { useGT } from "gt-react";
import type * as React from "react";

import { observeVisibleAnimation } from "../dom/visibleAnimation";
import { cn } from "../cn";
import { CircleNotch } from "../icons";

// Omit a default size so parent Button svg sizing rules can govern embedded spinners.
function Spinner({
  className,
  size,
  tone,
  ...props
}: Omit<React.ComponentPropsWithoutRef<typeof CircleNotch>, "size" | "glyphSize"> & {
  size?: "xs" | "sm" | "md" | "lg" | null;
}) {
  const gt = useGT();
  return (
    <CircleNotch
      aria-label={gt("Loading")}
      glyphSize={size}
      tone={tone}
      className={cn("shrink-0", className)}
      data-slot="spinner"
      ref={observeVisibleAnimation}
      role="status"
      {...props}
    />
  );
}

export { Spinner };
