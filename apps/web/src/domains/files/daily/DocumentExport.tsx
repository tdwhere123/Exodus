import type { WorkbenchDocumentCommand } from "@exodus/contracts/workspace";
import { useGT, useLocale } from "gt-react";
import { useState } from "react";
import { Button } from "~/ui/primitives/button";
import { ConversionLossReview } from "~/domains/editing/ProjectFileEditor";
import type { DocumentCommand, OpenDocument } from "./documentTypes";

type Format = Extract<WorkbenchDocumentCommand, { action: "exportDocument" }>["format"];

function formats(title: string): Format[] {
  switch (title.split(".").at(-1)?.toLowerCase()) {
    case "md":
    case "mdx":
    case "markdown":
      return ["package", "html", "text", "pdf", "docx"];
    case "txt":
      return ["markdown", "html"];
    case "html":
      return ["markdown", "text"];
    case "json":
      return ["csv", "xlsx"];
    case "csv":
      return ["json", "xlsx"];
    default:
      return [];
  }
}

export function DocumentExport({
  file,
  execute,
  disabled,
}: {
  file: OpenDocument;
  execute: DocumentCommand;
  disabled: boolean;
}) {
  const gt = useGT();
  const zh = useLocale().startsWith("zh");
  const options = formats(file.document.title);
  const [chosen, setChosen] = useState<Format>();
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [losses, setLosses] = useState<readonly string[]>([]);
  const [accepted, setAccepted] = useState(false);
  const format = chosen ?? options[0];
  if (!format || file.document.projectId) return null;
  async function download(target: Format) {
    setBusy(true);
    setNotice("");
    const response = await execute({
      action: "exportDocument",
      documentId: file.document.documentId,
      digest: file.digest,
      mtimeNs: file.mtimeNs,
      format: target,
      ...(accepted ? { acceptedLosses: losses } : {}),
    }).catch(() => null);
    setBusy(false);
    if (response?.kind === "losses") {
      setAccepted(false);
      setLosses(response.losses);
      return;
    }
    const result = response?.kind === "transfer" ? response.result : null;
    if (result?.kind === "preflight") {
      setNotice(
        [
          ...(result.missing.length
            ? [zh ? gt("缺少资源") : gt("Missing resources"), ...result.missing]
            : []),
          ...(result.required.length
            ? [zh ? gt("缺少工具") : gt("Missing tools"), ...result.required]
            : []),
          ...result.degraded,
        ].join(" · "),
      );
      return;
    }
    if (result?.kind !== "exported") {
      setNotice(
        zh
          ? gt("导出未完成，请检查权限和保存版本。")
          : gt("Export incomplete. Check access and the saved version."),
      );
      return;
    }
    for (const output of result.files) {
      const bytes = Uint8Array.from(atob(output.base64), (c) => c.charCodeAt(0));
      const url = URL.createObjectURL(new Blob([bytes]));
      const anchor = document.createElement("a");
      anchor.download = output.name.replace(
        /^document\./u,
        file.document.title.replace(/\.[^.]+$/u, "") + ".",
      );
      anchor.href = url;
      anchor.click();
      setTimeout(() => URL.revokeObjectURL(url), 30000);
    }
  }
  return (
    <div className="flex flex-wrap items-center gap-2">
      <select
        disabled={busy}
        aria-label={zh ? gt("导出格式") : gt("Export format")}
        value={format}
        onChange={(event) => {
          setChosen(options.find((item) => item === event.currentTarget.value));
          setLosses([]);
          setAccepted(false);
          setNotice("");
        }}
      >
        {options.map((item) => (
          <option key={item} value={item}>
            {item === "package"
              ? zh
                ? gt("便携文档包")
                : gt("Portable package")
              : item.toUpperCase()}
          </option>
        ))}
      </select>
      <Button
        size="compact"
        variant="outline"
        disabled={busy || disabled || (!!losses.length && !accepted)}
        onClick={() => void download(format)}
      >
        {zh ? gt("转换并下载") : gt("Convert and download")}
      </Button>
      {losses.length > 0 && (
        <ConversionLossReview
          review={{ code: "LOSS_CONFIRMATION_REQUIRED", detail: "", losses }}
          pending={busy}
          sheetName={undefined}
          accepted={accepted}
          onSheetChange={() => {}}
          onAccept={setAccepted}
        />
      )}
      {notice && <p role="alert">{notice}</p>}
    </div>
  );
}
