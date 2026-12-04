import React, { useEffect, useRef, useState } from 'react';
import { getLeaveRequestPhoto } from '../api';

const MAX_BYTES = 2 * 1024 * 1024;
const photoSize = (dataUrl) => atob(dataUrl.split(',')[1] || '').length;

async function preparePhoto(file) {
  if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type) || file.size > 20 * 1024 * 1024) {
    throw new Error('Choose a JPEG, PNG or WebP photo smaller than 20 MB.');
  }
  const dataUrl = await new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error('Could not read the selected photo.'));
    reader.readAsDataURL(file);
  });
  if (file.size <= MAX_BYTES) return { fileName: file.name.slice(0, 120), dataUrl };
  const image = await new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('This photo cannot be opened. Try a JPEG, PNG or WebP image.'));
    img.src = dataUrl;
  });
  const canvas = document.createElement('canvas');
  const scale = Math.min(1, 2048 / Math.max(image.width, image.height));
  canvas.width = Math.max(1, Math.round(image.width * scale));
  canvas.height = Math.max(1, Math.round(image.height * scale));
  const context = canvas.getContext('2d');
  if (!context) throw new Error('Photo resizing is not supported in this browser. Choose a photo up to 2 MB.');
  context.fillStyle = '#fff';
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.drawImage(image, 0, 0, canvas.width, canvas.height);
  const resized = canvas.toDataURL('image/jpeg', 0.8);
  if (photoSize(resized) > MAX_BYTES) throw new Error('The photo is still larger than 2 MB. Try a smaller photo.');
  return { fileName: 'leave-request.jpg', dataUrl: resized };
}

export function LeavePhotoAttachment({ photo, onChange, disabled, onError, onBusyChange }) {
  const [camera, setCamera] = useState(false);
  const [reading, setReading] = useState(false);
  const input = useRef(null);
  const video = useRef(null);

  useEffect(() => {
    if (!camera) return undefined;
    let cancelled = false;
    let active;
    const start = async () => {
      try {
        if (!navigator.mediaDevices?.getUserMedia) throw new Error('Camera access needs HTTPS and a supported browser. You can choose a photo instead.');
        const stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: { ideal: 'environment' } } });
        if (cancelled) { stream.getTracks().forEach((track) => track.stop()); return; }
        active = stream;
        if (video.current) video.current.srcObject = stream;
      } catch (error) {
        if (!cancelled) {
          onError(error.name === 'NotAllowedError' ? 'Camera permission was denied. Allow camera access or choose a photo.' : error.message || 'The camera could not be opened.');
          setCamera(false);
        }
      }
    };
    start();
    return () => { cancelled = true; active?.getTracks().forEach((track) => track.stop()); };
  }, [camera, onError]);

  async function pick(file) {
    if (!file) return;
    setCamera(false);
    setReading(true); onBusyChange(true); onError('');
    try { onChange(await preparePhoto(file)); }
    catch (error) { onError(error.message || 'Could not prepare the photo. Please try again.'); }
    finally { setReading(false); onBusyChange(false); }
  }

  function capture() {
    try {
      const source = video.current;
      if (!source?.videoWidth || !source.videoHeight) throw new Error('The camera is not ready yet. Please try again.');
      const canvas = document.createElement('canvas');
      const scale = Math.min(1, 2048 / Math.max(source.videoWidth, source.videoHeight));
      canvas.width = Math.max(1, Math.round(source.videoWidth * scale));
      canvas.height = Math.max(1, Math.round(source.videoHeight * scale));
      const context = canvas.getContext('2d');
      if (!context) throw new Error('Photo capture is not supported. Please choose a photo instead.');
      context.drawImage(source, 0, 0, canvas.width, canvas.height);
      const dataUrl = canvas.toDataURL('image/jpeg', 0.8);
      if (photoSize(dataUrl) > MAX_BYTES) throw new Error('This photo is larger than 2 MB. Try a lower-resolution photo.');
      onChange({ fileName: 'leave-request.jpg', dataUrl });
      onError(''); setCamera(false);
    } catch (error) { onError(error.message || 'Could not take the photo. Please try again.'); }
  }

  return <div className="eg-leave-photo-attachment">
    <strong>Handwritten request photo</strong>
    <p>Photograph your paper request or choose a photo. A photo can replace the typed message; your parent must still sign below.</p>
    <div className="eg-leave-actions">
      <button type="button" disabled={disabled || reading || camera} onClick={() => { onError(''); setCamera(true); }}>Take photo</button>
      <button type="button" disabled={disabled || reading} onClick={() => input.current?.click()}>{reading ? 'Preparing photo…' : 'Choose photo'}</button>
      <input ref={input} type="file" accept="image/jpeg,image/png,image/webp" hidden aria-label="Choose request photo" disabled={disabled || reading}
        onChange={(event) => { const file = event.target.files?.[0]; event.target.value = ''; pick(file); }} />
    </div>
    <small>JPEG, PNG or WebP. Larger photos are resized to fit the 2 MB upload limit.</small>
    {camera && <div className="eg-leave-camera">
      <video ref={video} autoPlay muted playsInline aria-label="Request camera preview" />
      <div className="eg-leave-actions"><button type="button" disabled={disabled} onClick={capture}>Use this photo</button>
        <button type="button" onClick={() => setCamera(false)}>Close camera</button></div>
    </div>}
    {photo && <div className="eg-leave-photo-preview">
      <img src={photo.dataUrl} alt="Selected handwritten request" onError={() => { onChange(null); onError('This photo cannot be displayed. Please choose a different photo.'); }} />
      <button type="button" disabled={disabled || reading} onClick={() => onChange(null)}>Remove request photo</button>
    </div>}
  </div>;
}

export function LeavePhotoViewer({ requestId, teacher = false }) {
  const [photo, setPhoto] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [expanded, setExpanded] = useState(false);

  async function open() {
    if (photo) { setPhoto(null); setExpanded(false); return; }
    setBusy(true); setError('');
    try {
      const response = await getLeaveRequestPhoto(requestId, teacher);
      if (!response?.photo?.dataUrl) throw new Error('The request photo could not be loaded.');
      setPhoto(response.photo);
    } catch (failure) { setError(failure.message || 'Could not open the request photo. Please try again.'); }
    finally { setBusy(false); }
  }

  return <div className="eg-leave-photo-viewer">
    <button type="button" disabled={busy} onClick={open} aria-expanded={!!photo}>{busy ? 'Opening photo…' : photo ? 'Hide request photo' : 'View request photo'}</button>
    {error && <p role="alert" className="eg-leave-error">{error}</p>}
    {photo && <>
      <div className={`eg-leave-photo-frame${expanded ? ' is-expanded' : ''}`}>
        <img src={photo.dataUrl} alt="Handwritten leave request" onError={() => setError('This photo cannot be displayed. Please ask for a clearer photo.')} />
      </div>
      <button type="button" onClick={() => setExpanded(!expanded)} aria-expanded={expanded}>{expanded ? 'Fit photo' : 'Enlarge photo'}</button>
      <a href={photo.dataUrl} download={photo.fileName}>Save photo</a>
    </>}
  </div>;
}
