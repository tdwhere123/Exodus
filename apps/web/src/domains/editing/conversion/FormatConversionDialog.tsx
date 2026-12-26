import type { ConversionFormat } from "@exodus/contracts/content";
import { T, useGT } from "gt-react";
import { useEffect, useState } from "react";

import { withUiCleanup } from "~/ui/withUiCleanup";
import { DownloadSimple } from "~/ui/icons";
import {
  Dialog,
  DialogAction,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "~/ui/overlays/dialog";
import { Button } from "~/ui/primitives/button";
import { Input } from "~/ui/primitives/input";

import {
  CONVERTER_INSTALL_HINTS,
  conversionFormatForPath,
  conversionTargets,
  defaultOutputPath,
  outputPathDenied,
  outputRevision,
  projectOutputWrite,
  readFormatConversionFailure,
  type ConversionTarget,
  type FormatConversionFailure,
  type OutputFileRevision,
} from "./conversionCatalog";
import type { ProjectFileConversionIo } from "../editingTypes";
import { ConversionLossReview } from "./ConversionLossReview";

function downloadText(filename: string, text: string) {
  const blob = new Blob([text], { type: "text/plain;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  anchor.rel = "noopener";
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(url);
}

function filenameOf(path: string) {
  return path.split("/").at(-1) ?? path;
}

function converterHint(tool: string | null): string | null {
  if (tool === "pandoc" || tool === "ffmpeg" || tool === "libreoffice" || tool === "chrome") {
    return CONVERTER_INSTALL_HINTS[tool];
  }
  return null;
}

export function FormatConversionButton({
  disabled,
  onClick,
}: {
  readonly disabled?: boolean;
  readonly onClick: () => void;
}) {
  const gt = useGT();
  return (
    <Button
      variant="ghost"
      size="compact"
      disabled={disabled}
      aria-label={gt("Export / convert format…")}
      onClick={onClick}
    >
      <DownloadSimple size={14} aria-hidden="true" />
      <T>Convert</T>
    </Button>
  );
}

export function FormatConversionDialog({
  open,
  onOpenChange,
  relativePath,
  cwd,
  conversion,
  onProjectSaved,
}: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly relativePath: string;
  readonly cwd: string;
  readonly conversion?: ProjectFileConversionIo | undefined;
  readonly onProjectSaved?: (() => void) | undefined;
}) {
  const gt = useGT();
  const source = conversionFormatForPath(relativePath);
  const targets = source ? conversionTargets(source) : [];
  const [targetFormat, setTargetFormat] = useState<ConversionFormat | null>(
    targets[0]?.format ?? null,
  );
  const [destination, setDestination] = useState<"project" | "download">("project");
  const [outputPath, setOutputPath] = useState(() =>
    targets[0] ? defaultOutputPath(relativePath, targets[0].extension) : "",
  );
  const [availability, setAvailability] = useState<ReadonlyMap<string, boolean> | null>(null);
  const [pending, setPending] = useState(false);
  const [probeFailed, setProbeFailed] = useState(false);
  const [failure, setFailure] = useState<FormatConversionFailure | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  const [held, setHeld] = useState<OutputFileRevision | null>(null);
  const [sheetName, setSheetName] = useState<string | undefined>();
  const [acceptedLosses, setAcceptedLosses] = useState<readonly string[]>([]);
  const [lossReview, setLossReview] = useState<FormatConversionFailure | null>(null);
  const target = targets.find((item) => item.format === targetFormat) ?? null;

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- the dialog asks the host which external converters exist each time it opens.
  useEffect(() => {
    if (!open || !conversion) return;
    let active = true;
    void conversion.probeConverters().then(
      (result) => {
        if (!active) return;
        setProbeFailed(false);
        setAvailability(
          new Map(
            result.tools.map((tool: { readonly tool: string; readonly available: boolean }) => [
              tool.tool,
              tool.available,
            ]),
          ),
        );
      },
      () => {
        if (!active) return;
        setAvailability(null);
        setProbeFailed(true);
      },
    );
    return () => {
      active = false;
    };
  }, [open, conversion]);

  function clearOutcome() {
    setFailure(null);
    setSuccess(null);
    setHeld(null);
    setAcceptedLosses([]);
    setLossReview(null);
  }

  function choose(next: ConversionTarget) {
    if (next.format === targetFormat) return;
    setTargetFormat(next.format);
    setOutputPath(defaultOutputPath(relativePath, next.extension));
    clearOutcome();
    if (!next.inline) setDestination("project");
  }

  function selectDestination(next: "project" | "download") {
    setDestination(next);
    clearOutcome();
  }

  function reportProjectSaved(path: string) {
    setSuccess(gt("Saved {path}", { path }));
    onProjectSaved?.();
  }

  async function overwriteConfirmed(current: OutputFileRevision): Promise<boolean> {
    setHeld(null);
    if (
      !conversion ||
      !source ||
      !target ||
      !current.digest ||
      !current.mtimeNs ||
      !target.inline ||
      !conversion.writeOutput
    ) {
      setFailure({
        code: "CONVERSION_FAILED",
        detail: gt(
          "This conversion cannot check the existing file's version, so it was left unchanged.",
        ),
      });
      return false;
    }
    const result = await conversion.convert({
      workspaceRoot: cwd,
      sourceRelativePath: relativePath,
      from: source,
      to: target.format,
      inline: true,
      ...(sheetName === undefined ? {} : { sheetName }),
      ...(acceptedLosses.length > 0 ? { acceptedLosses } : {}),
    });
    if (result.inlineText === undefined) {
      setFailure({
        code: "CONVERSION_FAILED",
        detail: gt(
          "This conversion cannot check the existing file's version, so it was left unchanged.",
        ),
      });
      return false;
    }
    try {
      await conversion.writeOutput({
        cwd,
        relativePath: outputPath,
        contents: result.inlineText,
        expectedDigest: current.digest,
        expectedMtimeNs: current.mtimeNs,
      });
      return true;
    } catch (error) {
      if (
        typeof error === "object" &&
        error !== null &&
        "failure" in error &&
        error.failure === "file_conflict"
      ) {
        setFailure({
          code: "CONVERSION_FAILED",
          detail: gt("That file changed, so it was left unchanged."),
        });
        return false;
      }
      throw error;
    }
  }

  async function convert(confirmed: OutputFileRevision | null) {
    if (!conversion || !source || !target) return;
    const missing =
      target.tool && availability?.get(target.tool) === false ? converterHint(target.tool) : null;
    if (missing) {
      setFailure({
        code: "UNSUPPORTED_IN_ENV",
        detail: missing,
        hint: missing,
        ...(target.tool ? { tool: target.tool } : {}),
      });
      return;
    }
    if (destination === "download" && !target.inline) return;
    if (
      destination === "project" &&
      outputPath.replaceAll("\\", "/") === relativePath.replaceAll("\\", "/")
    ) {
      setFailure({
        code: "PATH_DENIED",
        detail: gt("Choose a different output path to keep the original file."),
      });
      return;
    }
    if (destination === "project" && outputPathDenied(outputPath)) {
      setFailure({
        code: "PATH_DENIED",
        detail: gt("Choose a relative path inside this project."),
      });
      return;
    }
    setPending(true);
    setFailure(null);
    setSuccess(null);
    return withUiCleanup(
      async () => {
        try {
          if (destination === "project") {
            if (!conversion.readOutput) {
              setFailure({
                code: "CONVERSION_FAILED",
                detail: gt(
                  "Could not check whether the output file exists, so it was left unchanged.",
                ),
              });
              return;
            }
            const current = outputRevision(
              await conversion.readOutput({ cwd, relativePath: outputPath }),
            );
            const confirmedVersion =
              confirmed?.digest && confirmed.mtimeNs
                ? { digest: confirmed.digest, mtimeNs: confirmed.mtimeNs }
                : null;
            const plan = projectOutputWrite(current, confirmedVersion);
            if (plan === "needs-confirm") {
              setHeld(current);
              return;
            }
            if (plan === "unchanged") {
              setHeld(null);
              setFailure({
                code: "CONVERSION_FAILED",
                detail: confirmed
                  ? gt("That file changed, so it was left unchanged.")
                  : gt("This file has no version to check, so it was left unchanged."),
              });
              return;
            }
            if (plan === "overwrite") {
              const versioned = await overwriteConfirmed(current);
              if (versioned) reportProjectSaved(outputPath);
              return;
            }
            setHeld(null);
          }
          const result = await conversion.convert({
            workspaceRoot: cwd,
            sourceRelativePath: relativePath,
            from: source,
            to: target.format,
            ...(sheetName === undefined ? {} : { sheetName }),
            ...(acceptedLosses.length > 0 ? { acceptedLosses } : {}),
            ...(destination === "project"
              ? { outputRelativePath: outputPath, createOnly: true }
              : { inline: true }),
          });
          if (destination === "download") {
            if (result.inlineText === undefined) {
              setFailure({
                code: "CONVERSION_FAILED",
                detail: gt("This conversion needs an output path inside the granted workspace."),
              });
              return;
            }
            downloadText(
              filenameOf(defaultOutputPath(relativePath, target.extension)),
              result.inlineText,
            );
            setSuccess(
              gt("Downloaded {name}", {
                name: filenameOf(defaultOutputPath(relativePath, target.extension)),
              }),
            );
            return;
          }
          reportProjectSaved(result.outputRelativePath ?? outputPath);
        } catch (error) {
          const issue = readFormatConversionFailure(error);
          if (issue?.code === "LOSS_CONFIRMATION_REQUIRED") {
            setLossReview(issue);
            setAcceptedLosses([]);
          } else
            setFailure(
              issue ?? {
                code: "CONVERSION_FAILED",
                detail: gt("Could not convert this file."),
              },
            );
        }
      },
      () => {
        setPending(false);
      },
    );
  }

  const missingHint =
    target?.tool && availability?.get(target.tool) === false ? converterHint(target.tool) : null;
  const predicted = missingHint
    ? {
        code: "UNSUPPORTED_IN_ENV" as const,
        detail: missingHint,
        hint: missingHint,
      }
    : null;
  const probeWarning =
    probeFailed && target?.tool && !pending && !success
      ? {
          code: "CONVERSION_FAILED" as const,
          detail: gt("Could not check which converters are installed."),
        }
      : null;
  const shown = failure ?? predicted ?? probeWarning;
  const shownHint = shown && "hint" in shown ? shown.hint : undefined;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogPopup>
        <DialogHeader>
          <DialogTitle>
            <T>Export / convert format…</T>
          </DialogTitle>
          <DialogDescription>
            {source ? (
              gt("Convert {path} from {format}.", { path: relativePath, format: source })
            ) : (
              <T>This file has no built-in conversion. Office and PDF preview stay read-only.</T>
            )}
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <div data-slot="format-conversion-dialog">
            {!conversion ? (
              <p role="alert">
                <T>Conversion is not available from this editor session.</T>
              </p>
            ) : null}
            <div role="listbox" aria-label={gt("Conversion target")}>
              {targets.map((item) => {
                const unavailable = item.tool !== null && availability?.get(item.tool) === false;
                return (
                  <button
                    key={item.format}
                    type="button"
                    role="option"
                    aria-selected={item.format === target?.format}
                    disabled={pending}
                    onClick={() => choose(item)}
                  >
                    <span>{item.format}</span>
                    <span>{item.engine}</span>
                    {unavailable ? (
                      // oxlint-disable-next-line exodus/no-untranslated-copy -- the host error code stays visible as UNSUPPORTED_IN_ENV
                      <span>UNSUPPORTED_IN_ENV</span>
                    ) : null}
                    {item.notVerified ? (
                      <span>
                        <T>Not verified</T>
                      </span>
                    ) : null}
                  </button>
                );
              })}
            </div>
            {target?.notVerified ? (
              <p role="note">
                <T>Cross-platform LibreOffice and ffmpeg conversion is not verified.</T>
              </p>
            ) : null}
            <fieldset disabled={pending}>
              <label>
                <input
                  type="radio"
                  name="conversion-destination"
                  checked={destination === "project"}
                  onChange={() => selectDestination("project")}
                />
                <T>Save into project</T>
              </label>
              <label>
                <input
                  type="radio"
                  name="conversion-destination"
                  checked={destination === "download"}
                  disabled={target !== null && !target.inline}
                  onChange={() => selectDestination("download")}
                />
                <T>Download</T>
              </label>
            </fieldset>
            {destination === "project" ? (
              <Input
                aria-label={gt("Output path")}
                value={outputPath}
                disabled={pending}
                onChange={(event) => {
                  setOutputPath(event.currentTarget.value);
                  clearOutcome();
                }}
              />
            ) : null}
            {held ? (
              <p role="note">
                <T>This file already exists. Overwrite only if you confirm its current version.</T>{" "}
                <span data-slot="format-conversion-version">{held.digest}</span>
              </p>
            ) : null}
            {lossReview ? (
              <ConversionLossReview
                review={lossReview}
                pending={pending}
                sheetName={sheetName}
                accepted={acceptedLosses.length > 0}
                onSheetChange={(name) => {
                  setSheetName(name);
                  setAcceptedLosses([]);
                  setLossReview({ ...lossReview, losses: [] });
                }}
                onAccept={(accepted) =>
                  setAcceptedLosses(accepted ? (lossReview.losses ?? []) : [])
                }
              />
            ) : null}
            {shown ? (
              <p role="alert">
                <strong>{shown.code}</strong> {shown.detail}
                {shownHint && shownHint !== shown.detail ? ` ${shownHint}` : ""}
              </p>
            ) : null}
            {success ? <p role="status">{success}</p> : null}
          </div>
        </DialogPanel>
        <DialogFooter>
          <DialogAction
            disabled={
              !conversion ||
              !target ||
              pending ||
              shown?.code === "UNSUPPORTED_IN_ENV" ||
              (lossReview !== null &&
                (((lossReview.sheets?.length ?? 0) > 1 && sheetName === undefined) ||
                  ((lossReview.losses?.length ?? 0) > 0 && acceptedLosses.length === 0)))
            }
            onClick={() => void convert(held)}
          >
            {pending ? <T>Converting…</T> : held ? <T>Overwrite</T> : <T>Convert</T>}
          </DialogAction>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
