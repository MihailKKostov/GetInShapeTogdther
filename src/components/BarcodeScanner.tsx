// Camera barcode scanner (where the browser has BarcodeDetector) with a typed-barcode fallback.
// Used by the food diary and by recipe nutrition ("Find nutrition" → Scan).
import { useEffect, useRef, useState } from 'react';
import { ErrorLine, Spinner } from './ui';

export const hasBarcodeScanner = () => typeof window !== 'undefined' && 'BarcodeDetector' in window;

/** onCode returns an error to show (e.g. "No product found"), or null when the code was handled. */
export function BarcodeScanner({ onCode }: { onCode: (code: string) => Promise<string | null> }) {
  const video = useRef<HTMLVideoElement>(null);
  const camera = hasBarcodeScanner();
  const [status, setStatus] = useState(camera ? 'Starting camera…' : '');
  const [code, setCode] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const lookup = async (c: string) => {
    setBusy(true);
    setStatus(`Looking up ${c}…`);
    setErr(null);
    const problem = await onCode(c).catch((e: Error) => e.message);
    setBusy(false);
    if (problem) { setErr(problem); setStatus(camera ? 'Point the camera at a barcode' : ''); }
  };
  useEffect(() => {
    if (!camera) return;
    let stream: MediaStream | null = null;
    let stop = false;
    (async () => {
      try {
        stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } });
        if (!video.current) return;
        video.current.srcObject = stream;
        await video.current.play();
        setStatus('Point the camera at a barcode');
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const det = new (window as any).BarcodeDetector({ formats: ['ean_13', 'ean_8', 'upc_a', 'upc_e'] });
        while (!stop) {
          const r = await det.detect(video.current).catch(() => []);
          if (r.length) { stop = true; lookup(r[0].rawValue); break; }
          await new Promise((res) => setTimeout(res, 250));
        }
      } catch {
        setStatus('Camera unavailable');
      }
    })();
    return () => { stop = true; stream?.getTracks().forEach((t) => t.stop()); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return (
    <div className="col">
      {camera
        ? <video ref={video} playsInline muted style={{ width: '100%', borderRadius: 12, background: '#000', aspectRatio: '4/3', objectFit: 'cover' }} />
        : <div className="small muted">This browser can’t scan with the camera. Type the barcode number from the package instead.</div>}
      {(status || busy) && <div className="small row muted">{busy || camera ? <Spinner /> : null} {status}</div>}
      <ErrorLine>{err}</ErrorLine>
      <div className="row">
        <input placeholder={camera ? 'Or type the barcode' : 'Barcode number'} inputMode="numeric" value={code} aria-label="Barcode"
          onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))} onKeyDown={(e) => { if (e.key === 'Enter' && code.length >= 6) lookup(code); }} />
        <button type="button" className="btn" onClick={() => code.length >= 6 && lookup(code)} disabled={code.length < 6 || busy}>Look up</button>
      </div>
    </div>
  );
}
