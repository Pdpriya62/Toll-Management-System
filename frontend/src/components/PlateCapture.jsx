import { useEffect, useRef, useState } from 'react';
import { recognisePlate } from '../services/api';

// Reads a plate from the lane camera (getUserMedia: webcam, OBS virtual camera, phone-as-webcam)
// or from an uploaded photo, and hands the OCR result to onResult.
export default function PlateCapture({ onResult }) {
  const videoRef = useRef(null);
  const streamRef = useRef(null);
  const [cameraOn, setCameraOn] = useState(false);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState('');

  const stopCamera = () => {
    streamRef.current?.getTracks().forEach((t) => t.stop());
    streamRef.current = null;
    setCameraOn(false);
  };

  useEffect(() => stopCamera, []);

  const startCamera = async () => {
    setStatus('');
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } });
      streamRef.current = stream;
      setCameraOn(true);
      requestAnimationFrame(() => { if (videoRef.current) videoRef.current.srcObject = stream; });
    } catch (err) {
      setStatus(`Camera unavailable (${err.name}). Upload a photo instead.`);
    }
  };

  const read = async (blob) => {
    setBusy(true);
    setStatus('Reading plate...');
    try {
      const result = await recognisePlate(blob);
      const cls = result.vehicle_class ? ` (camera sees ${result.vehicle_class})` : '';
      setStatus(result.matched ? `Read ${result.plate_number}${cls}` : `Unsure read "${result.plate_number}". Check it before detecting.${cls}`);
      onResult(result);
    } catch (err) {
      setStatus(err.message);
    } finally {
      setBusy(false);
    }
  };

  const capture = () => {
    const video = videoRef.current;
    const canvas = document.createElement('canvas');
    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
    canvas.getContext('2d').drawImage(video, 0, 0);
    canvas.toBlob((blob) => blob && read(blob), 'image/jpeg', 0.92);
  };

  return (
    <div className="mt-4 p-4 bg-gray-50 rounded-lg">
      <div className="flex flex-wrap items-center gap-3">
        {cameraOn ? (
          <>
            <button type="button" onClick={capture} disabled={busy} className="px-4 py-2 bg-blue-600 text-white rounded-lg hover:bg-blue-700 disabled:opacity-50">
              Capture plate
            </button>
            <button type="button" onClick={stopCamera} className="px-4 py-2 border border-gray-300 rounded-lg hover:bg-gray-100">
              Stop camera
            </button>
          </>
        ) : (
          <button type="button" onClick={startCamera} className="px-4 py-2 border border-gray-300 rounded-lg hover:bg-gray-100">
            Use camera
          </button>
        )}
        <label className="px-4 py-2 border border-gray-300 rounded-lg hover:bg-gray-100 cursor-pointer">
          Upload photo
          <input
            type="file"
            accept="image/*"
            capture="environment"
            className="sr-only"
            disabled={busy}
            onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) read(f); }}
          />
        </label>
        {status && <span role="status" className="text-sm text-gray-600">{status}</span>}
      </div>
      {cameraOn && <video ref={videoRef} autoPlay playsInline muted className="mt-3 w-full max-w-md rounded-lg bg-black" />}
    </div>
  );
}
