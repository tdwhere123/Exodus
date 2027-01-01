import { T, useGT } from "gt-react";
import { useEffect, useRef, useState } from "react";

interface BarcodeDetectionResult {
  readonly rawValue?: string;
}

interface BarcodeDetectorLike {
  detect(source: HTMLVideoElement): Promise<ReadonlyArray<BarcodeDetectionResult>>;
}

interface BarcodeDetectorCtor {
  new (options?: { readonly formats?: readonly string[] }): BarcodeDetectorLike;
}

export function MobileQrScannerModal({
  open,
  onClose,
  onScan,
}: {
  readonly open: boolean;
  readonly onClose: () => void;
  readonly onScan: (value: string) => void;
}) {
  const gt = useGT();
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const [error, setError] = useState<string | null>(null);

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- owns camera MediaStream and requestAnimationFrame QR detector loop while open.
  useEffect(() => {
    if (!open) return;
    let active = true;
    let rafId: number | null = null;
    let stream: MediaStream | null = null;

    const cleanup = () => {
      active = false;
      if (rafId !== null) cancelAnimationFrame(rafId);
      if (stream) {
        for (const track of stream.getTracks()) track.stop();
        stream = null;
      }
    };

    const start = async () => {
      setError(null);
      if (!navigator.mediaDevices?.getUserMedia) {
        setError(
          gt("This device does not support in-app QR scanning. Paste the pairing key instead."),
        );
        return;
      }
      const DetectorCtor = (globalThis as { BarcodeDetector?: BarcodeDetectorCtor })
        .BarcodeDetector;
      if (!DetectorCtor) {
        setError(
          gt("This browser does not support live QR detection. Paste the pairing key instead."),
        );
        return;
      }
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: { ideal: "environment" } },
          audio: false,
        });
        if (!active) {
          cleanup();
          return;
        }
        const video = videoRef.current;
        if (!video) return;
        video.srcObject = stream;
        await video.play();
        const detector = new DetectorCtor({ formats: ["qr_code"] });
        const tick = async () => {
          if (!active || !videoRef.current) return;
          try {
            if (videoRef.current.readyState >= 2) {
              const codes = await detector.detect(videoRef.current);
              const found = codes.find(
                (c) => typeof c.rawValue === "string" && c.rawValue.trim().length > 0,
              );
              if (found?.rawValue) {
                const value = found.rawValue.trim();
                cleanup();
                onScan(value);
                return;
              }
            }
          } catch {
            // Keep scanning next frame.
          }
          if (active) {
            rafId = requestAnimationFrame(() => {
              void tick();
            });
          }
        };
        rafId = requestAnimationFrame(() => {
          void tick();
        });
      } catch (err) {
        if (!active) return;
        const denied = err instanceof DOMException && err.name === "NotAllowedError";
        setError(
          denied
            ? gt(
                "Camera permission was not granted. Allow camera access in system settings or paste the pairing key.",
              )
            : gt("Could not start the camera. Paste the pairing key instead."),
        );
      }
    };

    void start();
    return cleanup;
  }, [gt, open, onScan]);

  if (!open) return null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={gt("Scan pairing QR code")}
      className="fixed inset-0 z-50 flex flex-col bg-black/90 text-white"
    >
      <div className="flex items-center justify-between px-4 py-3">
        <span className="text-sm font-medium">
          <T>Scan the pairing QR code on your computer</T>
        </span>
        <button type="button" className="rounded bg-white/15 px-3 py-1 text-xs" onClick={onClose}>
          <T>Close</T>
        </button>
      </div>
      <div className="relative flex flex-1 items-center justify-center p-4">
        {error ? (
          <div role="alert" className="max-w-xs text-center text-sm text-white/90">
            {error}
          </div>
        ) : (
          <video
            ref={videoRef}
            playsInline
            muted
            className="max-h-full w-full max-w-sm rounded-xl object-cover"
          />
        )}
      </div>
    </div>
  );
}
