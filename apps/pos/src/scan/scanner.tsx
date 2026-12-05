import { useEffect, useRef, useState } from 'react';

/**
 * Keyboard-wedge barcode scanners "type" the code very fast and finish with
 * Enter. This hook catches such bursts anywhere on the page - except while the
 * cashier is typing into a normal field - so scanning works without first
 * clicking the scan box.
 */
export function useWedgeScanner(onScan: (code: string) => void, enabled = true): void {
  const cb = useRef(onScan);
  useEffect(() => {
    cb.current = onScan;
  }, [onScan]);

  useEffect(() => {
    if (!enabled) return;
    let buffer = '';
    let last = 0;
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const typing = target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable) && !target.dataset.scan;
      if (typing || e.ctrlKey || e.metaKey || e.altKey) return;
      const now = performance.now();
      if (now - last > 60) buffer = ''; // humans type slower than this; scanners do not
      last = now;
      if (e.key === 'Enter') {
        if (buffer.length >= 4) {
          e.preventDefault();
          cb.current(buffer);
        }
        buffer = '';
      } else if (e.key.length === 1) buffer += e.key;
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [enabled]);
}

interface DetectedBarcode {
  rawValue: string;
}
interface BarcodeDetectorLike {
  detect(source: HTMLVideoElement): Promise<DetectedBarcode[]>;
}
type BarcodeDetectorCtor = new (opts: { formats: string[] }) => BarcodeDetectorLike;

/** Native camera scanning (Chrome on Android/ChromeOS, Safari 17+), no library. */
export function cameraScanSupported(): boolean {
  return typeof window !== 'undefined' && 'BarcodeDetector' in window && !!navigator.mediaDevices?.getUserMedia;
}

export function CameraScanner({ onScan, onClose, label }: { onScan: (code: string) => void; onClose: () => void; label: string }) {
  const video = useRef<HTMLVideoElement>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let stream: MediaStream | null = null;
    let timer = 0;
    let stopped = false;
    const Detector = (window as unknown as { BarcodeDetector: BarcodeDetectorCtor }).BarcodeDetector;
    const detector = new Detector({ formats: ['ean_13', 'code_128', 'ean_8', 'upc_a'] });

    (async () => {
      try {
        stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } });
        if (stopped || !video.current) return;
        video.current.srcObject = stream;
        await video.current.play();
        const tick = async () => {
          if (stopped || !video.current) return;
          const [hit] = await detector.detect(video.current).catch(() => []);
          if (hit?.rawValue) onScan(hit.rawValue);
          else timer = window.setTimeout(() => void tick(), 200);
        };
        void tick();
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
      }
    })();

    return () => {
      stopped = true;
      clearTimeout(timer);
      stream?.getTracks().forEach((t) => t.stop());
    };
  }, [onScan]);

  return (
    <div className="modal-backdrop" role="dialog" aria-label={label}>
      <div className="modal camera">
        {error ? <p className="error-text">{error}</p> : <video ref={video} muted playsInline />}
        <button type="button" className="btn" onClick={onClose}>
          {label}
        </button>
      </div>
    </div>
  );
}
