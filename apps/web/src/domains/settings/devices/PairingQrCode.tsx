import { QrCode } from "@exodus/shared/qrCode";
import { useGT } from "gt-react";

export function buildQrSvgPath(
  value: string,
  border = 2,
): { readonly size: number; readonly path: string } {
  const qr = QrCode.encodeText(value, QrCode.Ecc.MEDIUM);
  const parts: string[] = [];
  for (let y = 0; y < qr.size; y += 1) {
    for (let x = 0; x < qr.size; x += 1) {
      if (qr.getModule(x, y)) {
        parts.push(`M${x + border},${y + border}h1v1h-1z`);
      }
    }
  }
  return {
    size: qr.size + border * 2,
    path: parts.join(""),
  };
}

export function PairingQrCode({
  value,
  size = 164,
  label,
}: {
  readonly value: string;
  readonly size?: number;
  readonly label?: string;
}) {
  const gt = useGT();
  const encoded = buildQrSvgPath(value, 2);
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox={`0 0 ${encoded.size} ${encoded.size}`}
      width={size}
      height={size}
      role="img"
      aria-label={label ?? gt("Pairing QR code")}
      shapeRendering="crispEdges"
      data-slot="pairing-qr-svg"
      className="block rounded-(--ex-radius-row) bg-(--ex-surface) text-(--ex-text)"
    >
      <rect width={encoded.size} height={encoded.size} fill="var(--ex-surface)" />
      <path d={encoded.path} fill="currentColor" />
    </svg>
  );
}
