import React, { useCallback, useEffect, useRef, useState } from 'react';
import { getStudentLeaveRequests, submitStudentLeaveRequest } from '../api';
import { LeavePhotoAttachment, LeavePhotoViewer } from './LeavePhoto';
import { useStudentPageData } from '../studentPageCache';

const formatDate = (date) => new Date(`${date}T00:00:00Z`).toLocaleDateString('en-GB', {
  day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC',
});

export function LeaveSignature({ strokes, label = 'Drawn signature, not independently verified' }) {
  return <svg className="eg-leave-signature-image" viewBox="0 0 1000 300" role="img" aria-label={label} preserveAspectRatio="none">
    {strokes.map((stroke, index) => <polyline key={index} fill="none" stroke="#282044" strokeWidth="5"
      strokeLinecap="round" strokeLinejoin="round" points={stroke.map(({ x, y }) => `${x * 1000},${y * 300}`).join(' ')} />)}
  </svg>;
}

export default function StudentLeave() {
  const [data, loadData] = useStudentPageData('leave');
  const [date, setDate] = useState('');
  const [message, setMessage] = useState('');
  const [messageExpanded, setMessageExpanded] = useState(false);
  const [photo, setPhoto] = useState(null);
  const [photoBusy, setPhotoBusy] = useState(false);
  const [signature, setSignature] = useState([]);
  const [signing, setSigning] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [open, setOpen] = useState(false);
  const drawing = useRef(null);
  const strokesRef = useRef([]);
  const signatureButton = useRef(null);
  const dialog = useRef(null);

  const load = useCallback(async (force = false) => {
    try { await loadData(getStudentLeaveRequests, { force }); setError(''); }
    catch (failure) { setError(failure.message); }
  }, [loadData]);
  useEffect(() => { load(); }, [load]);
  useEffect(() => {
    if (!signing) return undefined;
    const opener = signatureButton.current;
    dialog.current?.querySelector('button')?.focus();
    return () => { drawing.current = null; opener?.focus(); };
  }, [signing]);

  const changeSignature = (strokes) => { strokesRef.current = strokes; setSignature(strokes); };
  const point = (event) => {
    const box = event.currentTarget.getBoundingClientRect();
    return { x: Math.max(0, Math.min(1, (event.clientX - box.left) / box.width)),
      y: Math.max(0, Math.min(1, (event.clientY - box.top) / box.height)) };
  };
  const start = (event) => {
    if (drawing.current !== null || strokesRef.current.length >= 100 || strokesRef.current.flat().length >= 2000) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    drawing.current = event.pointerId;
    changeSignature([...strokesRef.current, [point(event)]]);
  };
  const move = (event) => {
    if (drawing.current === null || drawing.current !== event.pointerId || strokesRef.current.flat().length >= 2000) return;
    const next = strokesRef.current.map((stroke) => [...stroke]);
    next[next.length - 1].push(point(event));
    changeSignature(next);
  };
  const hasSignature = signature.some((stroke) => stroke.some((p) => p.x !== stroke[0].x || p.y !== stroke[0].y));
  const duplicateDate = !!date && data?.requests.some((request) => request.date === date);

  async function submit(event) {
    event.preventDefault();
    if (duplicateDate) { setError('You have already requested leave for this date. Choose another date.'); return; }
    if (!date || (!message.trim() && !photo) || !hasSignature) { setError('Choose a date, write your request or attach a photo, and ask a parent to sign.'); return; }
    setBusy(true); setError(''); setNotice('');
    try {
      await submitStudentLeaveRequest({ date, message: message.trim(), signature, ...(photo ? { photo } : {}) });
      setDate(''); setMessage(''); setMessageExpanded(false); setPhoto(null); changeSignature([]); setOpen(false);
      setNotice('Leave request sent to your teacher.');
      await load(true);
    } catch (failure) { setError(failure.message); }
    finally { setBusy(false); }
  }

  return <section className="eg-leave" aria-label="Leave requests">
    <div className="eg-leave-hero"><span aria-hidden="true">✦</span><h4>Request an absence</h4>
      <p>Let your teacher know when you need to be away.</p></div>
    {error && <p role="alert" className="eg-leave-error">{error}</p>}
    {notice && <p role="status">{notice}</p>}
    {!data && error && <button type="button" onClick={load}>Try again</button>}
    {data && !data.period && <p>Ask your school admin to set the school period first.</p>}
    {data?.period && <>
      {!open ? <button type="button" className="eg-leave-primary" onClick={() => { setOpen(true); setNotice(''); }}>Request an absence</button> :
        <form className="eg-leave-form" onSubmit={submit}>
          <label>Absence date<input type="date" min={data.period.startDate} max={data.period.endDate}
            value={date} onChange={(event) => { setDate(event.target.value); setError(''); }} disabled={busy} required
            aria-invalid={duplicateDate} aria-describedby={duplicateDate ? 'eg-leave-duplicate' : undefined} /></label>
          {duplicateDate && <p id="eg-leave-duplicate" role="alert" className="eg-leave-error">You have already requested leave for this date. Choose another date.</p>}
          <LeavePhotoAttachment photo={photo} onChange={setPhoto} disabled={busy} onError={setError} onBusyChange={setPhotoBusy} />
          <div className="eg-leave-message-heading">
            <label htmlFor="eg-leave-message">Message to your teacher</label>
            <button type="button" disabled={busy} aria-expanded={messageExpanded} aria-controls="eg-leave-message"
              onClick={() => setMessageExpanded((expanded) => !expanded)}>{messageExpanded ? 'Collapse message' : 'Expand message'}</button>
          </div>
          <textarea id="eg-leave-message" maxLength={2000} rows={messageExpanded ? 12 : 4} value={message}
            onChange={(event) => setMessage(event.target.value)} disabled={busy} required={!photo} placeholder={photo ? 'Optional note about your photo.' : 'Explain why you need to be away.'} />
          <span className="eg-leave-label">Parent's drawn signature</span>
          <button ref={signatureButton} type="button" className="eg-leave-signature-button" disabled={busy}
            aria-haspopup="dialog" aria-expanded={signing} onClick={() => setSigning(true)}>
            {hasSignature ? <LeaveSignature strokes={signature} /> : <span>✎ Tap to sign</span>}
          </button>
          <small>A drawn signature is not independently verified.</small>
          <div className="eg-leave-actions"><button type="submit" className="eg-leave-primary" disabled={busy || photoBusy || duplicateDate}>{busy ? 'Sending…' : 'Send request'}</button>
            <button type="button" disabled={busy || photoBusy} onClick={() => setOpen(false)}>Close form</button></div>
        </form>}
      <div className="eg-leave-history"><h4>Your requests</h4>
        {data.requests.length ? data.requests.map((request) => <details key={request.id}>
          <summary>{formatDate(request.date)}</summary><p>{request.message}</p>
          {request.hasPhoto && <LeavePhotoViewer requestId={request.id} />}
          <LeaveSignature strokes={request.signature} /><small>Drawn signature · not independently verified</small>
        </details>) : <p>No leave requests yet.</p>}
      </div>
    </>}
    {signing && <div className="eg-leave-modal" onClick={(event) => { if (event.target === event.currentTarget) { drawing.current = null; setSigning(false); } }}>
      <div ref={dialog} className="eg-leave-sign-dialog" role="dialog" aria-modal="true" aria-labelledby="eg-leave-sign-title" onKeyDown={(event) => {
        if (event.key === 'Escape') { drawing.current = null; setSigning(false); }
        if (event.key === 'Tab') {
          const buttons = dialog.current.querySelectorAll('button');
          const first = buttons[0];
          const last = buttons[buttons.length - 1];
          if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
          else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
        }
      }}>
        <h4 id="eg-leave-sign-title">Parent signature</h4><p>Draw your signature below with your finger or pointer.</p>
        <svg className="eg-leave-drawing" viewBox="0 0 1000 300" preserveAspectRatio="none" aria-label="Signature drawing area"
          onPointerDown={start} onPointerMove={move} onPointerUp={(event) => { if (drawing.current === event.pointerId) drawing.current = null; }}
          onPointerCancel={(event) => { if (drawing.current === event.pointerId) drawing.current = null; }}>
          {signature.map((stroke, index) => <polyline key={index} fill="none" stroke="#282044" strokeWidth="5"
            strokeLinecap="round" strokeLinejoin="round" points={stroke.map(({ x, y }) => `${x * 1000},${y * 300}`).join(' ')} />)}
        </svg>
        <div className="eg-leave-actions"><button type="button" onClick={() => changeSignature([])}>Clear</button>
          <button type="button" className="eg-leave-primary" onClick={() => { drawing.current = null; setSigning(false); }}>Done</button></div>
      </div>
    </div>}
  </section>;
}
