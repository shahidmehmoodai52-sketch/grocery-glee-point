// Camera barcode scanner: reads barcodes with the phone's back camera or a
// PC webcam and hands each code to `onScan` — the same path a USB/till
// scanner takes in POS. Stays open for continuous scanning (scan, scan,
// scan, close), like a till scanner. The decoder (@zxing, ~400 KB) is only
// loaded when the dialog opens, so POS start-up is not slowed.
import { useEffect, useRef, useState } from "react";
import { Camera, X } from "lucide-react";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";

type ScanResult = { ok: boolean; label: string };

export function CameraBarcodeScanner({
  open,
  onOpenChange,
  onScan,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Handle one scanned code. Return what to show under the camera. */
  onScan: (code: string) => ScanResult | void | Promise<ScanResult | void>;
}) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const controlsRef = useRef<{ stop: () => void } | null>(null);
  const lastRef = useRef<{ code: string; at: number }>({ code: "", at: 0 });
  const onScanRef = useRef(onScan);
  onScanRef.current = onScan;

  const [devices, setDevices] = useState<MediaDeviceInfo[]>([]);
  const [deviceId, setDeviceId] = useState<string>(() => {
    try { return localStorage.getItem("pos.cameraDeviceId") ?? ""; } catch { return ""; }
  });
  const [error, setError] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);
  const [last, setLast] = useState<ScanResult | null>(null);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setError(null);
    setLast(null);
    setStarting(true);

    (async () => {
      if (!navigator.mediaDevices?.getUserMedia) {
        setError(window.isSecureContext
          ? "This device or browser has no camera access."
          : "Camera needs a secure (https) page.");
        setStarting(false);
        return;
      }
      try {
        const [{ BrowserMultiFormatReader }, { BarcodeFormat, DecodeHintType }] = await Promise.all([
          import("@zxing/browser"),
          import("@zxing/library"),
        ]);
        if (cancelled) return;
        const hints = new Map();
        hints.set(DecodeHintType.POSSIBLE_FORMATS, [
          BarcodeFormat.EAN_13, BarcodeFormat.EAN_8, BarcodeFormat.UPC_A, BarcodeFormat.UPC_E,
          BarcodeFormat.CODE_128, BarcodeFormat.CODE_39, BarcodeFormat.CODE_93, BarcodeFormat.ITF,
          BarcodeFormat.CODABAR, BarcodeFormat.QR_CODE,
        ]);
        hints.set(DecodeHintType.TRY_HARDER, true);
        const reader = new BrowserMultiFormatReader(hints, { delayBetweenScanAttempts: 120 });

        // A chosen webcam (PC) or, by default, the back camera (phone).
        const video: MediaTrackConstraints = deviceId
          ? { deviceId: { exact: deviceId } }
          : { facingMode: { ideal: "environment" } };
        const controls = await reader.decodeFromConstraints(
          { video: { ...video, width: { ideal: 1280 }, height: { ideal: 720 } }, audio: false },
          videoRef.current!,
          (result) => {
            if (!result) return;
            const code = result.getText().trim();
            if (!code) return;
            // The camera sees the same barcode many times a second. Count it
            // once while it stays in view; the same code counts again only
            // after it has been out of view for 1.5 s (next item of the same
            // kind) — so an item left in front of the camera isn't re-added.
            const now = Date.now();
            const seenRecently = code === lastRef.current.code && now - lastRef.current.at < 1500;
            lastRef.current = { code, at: now };
            if (seenRecently) return;
            beep();
            Promise.resolve(onScanRef.current(code)).then(
              (r) => setLast(r ?? { ok: true, label: code }),
              () => setLast({ ok: false, label: code }),
            );
          },
        );
        if (cancelled) { controls.stop(); return; }
        controlsRef.current = controls;
        setStarting(false);
        // Labels are only readable after permission was granted.
        try {
          const list = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === "videoinput");
          if (!cancelled) setDevices(list);
        } catch { /* camera picker is optional */ }
      } catch (e: any) {
        if (cancelled) return;
        setStarting(false);
        const name = e?.name ?? "";
        if (name === "NotAllowedError" || name === "SecurityError") setError("Camera permission was denied. Allow the camera for this site and try again.");
        else if (name === "NotFoundError" || name === "OverconstrainedError") {
          if (deviceId) {
            // The saved camera is gone (unplugged webcam) — fall back to the default one.
            try { localStorage.removeItem("pos.cameraDeviceId"); } catch { /* ignore */ }
            setDeviceId("");
            return;
          }
          setError("No camera found on this device.");
        } else if (name === "NotReadableError") setError("The camera is in use by another app. Close it and try again.");
        else setError(e?.message ?? "Could not start the camera.");
      }
    })();

    return () => {
      cancelled = true;
      try { controlsRef.current?.stop(); } catch { /* ignore */ }
      controlsRef.current = null;
    };
  }, [open, deviceId]);

  const pickDevice = (id: string) => {
    try { if (id) localStorage.setItem("pos.cameraDeviceId", id); else localStorage.removeItem("pos.cameraDeviceId"); } catch { /* ignore */ }
    setDeviceId(id);
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-lg p-4 gap-3">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2"><Camera className="h-5 w-5" />Camera scanner</DialogTitle>
          <DialogDescription>Point the camera at a barcode. Each scan is added to the bill — keep scanning, then close.</DialogDescription>
        </DialogHeader>

        <div className="relative w-full overflow-hidden rounded-lg bg-black aspect-[4/3]">
          <video ref={videoRef} className="h-full w-full object-cover" muted playsInline autoPlay />
          {/* Aiming guide */}
          {!error && (
            <div className="pointer-events-none absolute inset-x-8 top-1/2 h-24 -translate-y-1/2 rounded-md border-2 border-white/80 shadow-[0_0_0_9999px_rgba(0,0,0,0.25)]">
              <div className="absolute inset-x-2 top-1/2 h-0.5 bg-red-500/80" />
            </div>
          )}
          {starting && !error && (
            <div className="absolute inset-0 flex items-center justify-center text-sm text-white/90">Starting camera…</div>
          )}
          {error && (
            <div className="absolute inset-0 flex items-center justify-center p-6 text-center text-sm text-white">{error}</div>
          )}
        </div>

        {last && (
          <div className={`rounded-md px-3 py-2 text-sm font-medium ${last.ok ? "bg-success/10 text-success" : "bg-warning/10 text-warning-foreground"}`}>
            {last.label}
          </div>
        )}

        <div className="flex items-center gap-2">
          {devices.length > 1 && (
            <select
              className="h-9 flex-1 min-w-0 rounded-md border bg-background px-2 text-sm"
              value={deviceId}
              onChange={(e) => pickDevice(e.target.value)}
            >
              <option value="">Default camera</option>
              {devices.map((d, i) => (
                <option key={d.deviceId || i} value={d.deviceId}>{d.label || `Camera ${i + 1}`}</option>
              ))}
            </select>
          )}
          <Button variant="outline" className="ml-auto" onClick={() => onOpenChange(false)}>
            <X className="h-4 w-4 mr-1" />Close
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

let audioCtx: AudioContext | null = null;
function beep() {
  try {
    const Ctx = window.AudioContext || (window as any).webkitAudioContext;
    if (!Ctx) return;
    audioCtx ??= new Ctx();
    const osc = audioCtx.createOscillator();
    const gain = audioCtx.createGain();
    osc.frequency.value = 1850;
    gain.gain.value = 0.08;
    osc.connect(gain).connect(audioCtx.destination);
    osc.start();
    osc.stop(audioCtx.currentTime + 0.08);
  } catch { /* sound is optional */ }
  try {
    if ((navigator as any).userActivation?.hasBeenActive !== false) navigator.vibrate?.(60);
  } catch { /* ignore */ }
}
