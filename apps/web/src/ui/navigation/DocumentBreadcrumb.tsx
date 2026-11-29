import type { ReactNode } from "react";

import { cn } from "../cn";
import { CaretRight } from "../icons";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../overlays/tooltip";
import "./navigation.css";

export interface DocumentBreadcrumbParts {
  readonly directory: string | null;
  readonly filename: string;
}

function splitDocumentBreadcrumbPath(path: string): DocumentBreadcrumbParts {
  const normalized = path.trim().replaceAll("\\", "/").replace(/\/+$/u, "");
  if (!normalized) return { directory: null, filename: "" };
  const lastSlash = normalized.lastIndexOf("/");
  if (lastSlash === -1) return { directory: null, filename: normalized };
  const directory = normalized.slice(0, lastSlash) || "/";
  const filename = normalized.slice(lastSlash + 1);
  return { directory, filename };
}

export interface DocumentBreadcrumbProps {
  readonly path: string;
  readonly icon?: ReactNode;
  readonly className?: string;
}

export function DocumentBreadcrumb({ path, icon, className }: DocumentBreadcrumbProps) {
  const { directory, filename } = splitDocumentBreadcrumbPath(path);

  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <span data-slot="document-breadcrumb" className={cn(className)}>
            {icon ? (
              <span data-slot="document-breadcrumb-icon" aria-hidden="true">
                {icon}
              </span>
            ) : null}
            {directory ? (
              <>
                <span data-slot="document-breadcrumb-dir">{directory}</span>
                <CaretRight
                  size={11}
                  weight="regular"
                  data-slot="document-breadcrumb-sep"
                  aria-hidden="true"
                />
              </>
            ) : null}
            <span data-slot="document-breadcrumb-file">{filename}</span>
          </span>
        }
      />
      <TooltipPopup variant="code">{path}</TooltipPopup>
    </Tooltip>
  );
}
