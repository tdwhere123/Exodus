import type { ComponentProps } from "react";

import { cn } from "../cn";
import "./form.css";

/** One hairline-bordered surface; its rows are divided by inset hairlines, never nested cards. */
export function InsetGroup({ className, ...props }: ComponentProps<"div">) {
  return <div data-slot="inset-group" className={cn(className)} {...props} />;
}
