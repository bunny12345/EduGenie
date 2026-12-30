import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { ownerVisualLearningRequest } from '../api';
import SchoolSyllabusField from './SchoolSyllabusField';
import { formatDuration, VisualPartsPlayer } from './VisualLearning';

const STATUS = {
  generating: ['Generating…', 'is-busy'], review: ['Ready for review', 'is-review'], approved: ['Live for students', 'is-live'],
  rejected: ['Rejected', 'is-muted'], failed: ['Failed', 'is-failed'], retired: ['Replaced', 'is-muted'],
};
const classOrder = (name) => { const match = /(\d+)/.exec(name || ''); return match ? Number(match[1]) : 100; };

export default function OwnerVisualLearning({ token, onSessionExpired }) {
  const [syllabus, setSyllabus] = useState('');
  const [target, setTarget] = useState('');
  return (
    <section className="eg-owner-curriculum eg-vl-owner">
      <form className="rg-form" onSubmit={(event) => { event.preventDefault(); setTarget(syllabus.trim()); }}>
        <SchoolSyllabusField value={syllabus} onChange={(value) => { setSyllabus(value); setTarget(''); }} required />
        <button className="rg-submit" type="submit">Open Visual Learning</button>
      </form>
      {target ? <VisualLibrary key={target} token={token} syllabus={target} onSessionExpired={onSessionExpired} /> : null}
    </section>
  );
}

function VisualLibrary({ token, syllabus, onSessionExpired }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState('');
  const [className, setClassName] = useState('');
  const [subject, setSubject] = useState('');
  const [preview, setPreview] = useState(null);
  const target = useMemo(() => ({ syllabus }), [syllabus]);

  const fail = useCallback((failure) => {
    if ([401, 403].includes(failure?.status)) onSessionExpired(failure.message);
    else setError(failure?.message || 'Visual Learning request failed.');
  }, [onSessionExpired]);

  const load = useCallback(() => ownerVisualLearningRequest(token, '', target).then(setData).catch(fail), [token, target, fail]);
  useEffect(() => { load(); }, [load]);

  const generating = data?.units?.some((unit) => unit.versions?.[0]?.status === 'generating');
  useEffect(() => {
    if (!generating) return undefined;
    const timer = setInterval(load, 10000);
    return () => clearInterval(timer);
  }, [generating, load]);

  const classes = useMemo(() => [...new Set((data?.units || []).map((unit) => unit.className))].sort((a, b) => classOrder(a) - classOrder(b)), [data]);
  const classUnits = (data?.units || []).filter((unit) => !className || unit.className === className);
  const subjects = [...new Set(classUnits.map((unit) => unit.subject))].sort((a, b) => a.localeCompare(b));
  // A subject missing from the newly chosen class falls back to all subjects.
  const activeSubject = subjects.includes(subject) ? subject : '';
  const units = classUnits.filter((unit) => !activeSubject || unit.subject === activeSubject)
    .sort((a, b) => classOrder(a.className) - classOrder(b.className) || a.subject.localeCompare(b.subject) || a.orderIndex - b.orderIndex);

  const act = async (key, action, payload, message) => {
    setBusy(key);
    setError('');
    setNotice('');
    try {
      await ownerVisualLearningRequest(token, action, target, payload);
      setNotice(message);
      if (action !== 'generate') setPreview(null);
      await load();
    } catch (failure) { fail(failure); }
    finally { setBusy(''); }
  };
  const remove = (version) => {
    if (!window.confirm(`Delete version ${version.version} permanently?${version.status === 'approved' ? ' Students will lose this video at once.' : ''} Making it again costs AI and narration credits.`)) return;
    act(`delete:${version.id}`, `versions/${version.id}/delete`, {}, 'Video deleted.');
  };
  const openPreview = async (version) => {
    setBusy(`preview:${version.id}`);
    setError('');
    try {
      const result = await ownerVisualLearningRequest(token, `versions/${version.id}`, target);
      setPreview(result.video);
    } catch (failure) { fail(failure); }
    finally { setBusy(''); }
  };

  if (preview) {
    const notes = preview.reviewNotes || [];
    return (
      <div className="eg-vl eg-vl-owner-preview">
        <VisualPartsPlayer key={preview.id} video={{ ...preview, lastScene: 0 }} title={preview.title} subtitle={`Version ${preview.version} · ${STATUS[preview.status]?.[0] || preview.status}`}
          onClose={() => setPreview(null)} />
        <div className="eg-vl-review">
          {notes.length ? (
            <>
              <h3>Reviewer notes</h3>
              <ul>{notes.map((note, index) => <li key={index}><strong>Scene {note.scene}:</strong> {note.problem}</li>)}</ul>
            </>
          ) : <p>✅ The automatic accuracy review found no problems. Watch it fully before approving.</p>}
          {error ? <p className="rg-error" role="alert">{error}</p> : null}
          <div className="eg-vl-review-actions">
            {preview.status === 'review' ? (
              <button type="button" className="rg-submit" disabled={!!busy}
                onClick={() => act(`approve:${preview.id}`, `versions/${preview.id}/approve`, {}, 'Approved. Students on this syllabus can now watch it.')}>
                {busy === `approve:${preview.id}` ? 'Approving…' : 'Approve for students'}
              </button>
            ) : null}
            {['review', 'approved'].includes(preview.status) ? (
              <button type="button" className="eg-vl-danger" disabled={!!busy}
                onClick={() => act(`reject:${preview.id}`, `versions/${preview.id}/reject`, {}, preview.status === 'approved' ? 'Video withdrawn from students.' : 'Version rejected.')}>
                {preview.status === 'approved' ? 'Withdraw from students' : 'Reject'}
              </button>
            ) : null}
            <button type="button" className="eg-vl-danger" disabled={!!busy} onClick={() => remove(preview)}>
              {busy === `delete:${preview.id}` ? 'Deleting…' : 'Delete video'}
            </button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="eg-vl-owner-library">
      <p className="eg-vl-owner-intro">
        Each video is generated once from the Unit’s textbook content, narrated with ElevenLabs, and shared with every school on <strong>{syllabus}</strong> after you approve it.
        New versions illustrate concepts as Sam explains them, then show real-world uses and why the Unit matters.
        Length follows the textbook; long Units are split into videos under one hour each. Longer Units take more time and use more narration credits.
      </p>
      {data && !data.voiceReady ? <p className="rg-error" role="alert">ElevenLabs is not configured on the server, so new videos cannot be generated.</p> : null}
      {error ? <p className="rg-error" role="alert">{error}</p> : null}
      {notice ? <p className="rg-success" role="status">{notice}</p> : null}
      {data?.units?.length ? (
        <div className="eg-vl-owner-filters">
          <label className="eg-vl-owner-filter">Class
            <select value={className} onChange={(event) => setClassName(event.target.value)}>
              <option value="">All classes</option>
              {classes.map((name) => <option key={name} value={name}>{name}</option>)}
            </select>
          </label>
          <label className="eg-vl-owner-filter">Subject
            <select value={activeSubject} onChange={(event) => setSubject(event.target.value)}>
              <option value="">All subjects</option>
              {subjects.map((name) => <option key={name} value={name}>{name}</option>)}
            </select>
          </label>
        </div>
      ) : null}
      {data && !units.length ? <p className="eg-vl-muted">No Units found for this syllabus yet.</p> : null}
      <ul className="eg-vl-owner-units">
        {units.map((unit) => {
          const [latest] = unit.versions || [];
          const live = unit.versions?.find((version) => version.status === 'approved');
          const status = latest?.status === 'failed' && latest.error === 'Stopped by owner.'
            ? ['Stopped', 'is-muted'] : latest ? STATUS[latest.status] || [latest.status, ''] : null;
          const canGenerate = data?.voiceReady && unit.documentCount > 0 && latest?.status !== 'generating';
          return (
            <li key={unit.lessonId}>
              <div className="eg-vl-owner-unit">
                <small>{unit.className} · {unit.subject}</small>
                <strong>{unit.title}</strong>
                <span className="eg-vl-owner-meta">
                  {status ? <span className={`eg-vl-status ${status[1]}`}>{status[0]}{latest.version ? ` · v${latest.version}` : ''}</span> : <span className="eg-vl-status is-muted">No video yet</span>}
                  {live && live !== latest ? <span className="eg-vl-status is-live">v{live.version} live</span> : null}
                  {latest?.durationMs ? <span>{formatDuration(latest.durationMs)}</span> : null}
                  {latest?.reviewNotes?.length ? <span>⚠️ {latest.reviewNotes.length} note{latest.reviewNotes.length === 1 ? '' : 's'}</span> : null}
                  {!unit.documentCount ? <span>Upload Unit material first</span> : null}
                </span>
                {latest?.status === 'generating' && latest.progress ? (
                  <span className="eg-vl-owner-progress" role="status">{latest.progress.stage} · {latest.progress.current} of {latest.progress.total}</span>
                ) : null}
                {latest?.status === 'failed' && latest.error ? <span className="eg-vl-owner-error">{latest.error}</span> : null}
                {latest?.resumable ? <span className="eg-vl-owner-progress">Progress is saved. Resume continues from where it stopped.</span> : null}
              </div>
              <div className="eg-vl-owner-actions">
                {latest && ['review', 'approved'].includes(latest.status) ? (
                  <button type="button" disabled={!!busy} onClick={() => openPreview(latest)}>{busy === `preview:${latest.id}` ? 'Opening…' : 'Preview'}</button>
                ) : null}
                {live && live !== latest ? <button type="button" disabled={!!busy} onClick={() => openPreview(live)}>View live</button> : null}
                {latest?.status === 'generating' ? (
                  <button type="button" className="eg-vl-danger" disabled={!!busy}
                    onClick={() => act(`stop:${latest.id}`, `versions/${latest.id}/stop`, {}, 'Generation stopped. Completed work is saved, so you can resume it.')}>
                    {busy === `stop:${latest.id}` ? 'Stopping…' : 'Stop generation'}
                  </button>
                ) : null}
                {latest?.resumable ? (
                  <button type="button" className="is-primary" disabled={!data?.voiceReady || !!busy}
                    onClick={() => act(`resume:${latest.id}`, `versions/${latest.id}/resume`, {}, `Resuming “${unit.title}” from the saved progress.`)}>
                    {busy === `resume:${latest.id}` ? 'Resuming…' : 'Resume'}
                  </button>
                ) : null}
                <button type="button" className={latest?.resumable ? undefined : 'is-primary'} disabled={!canGenerate || !!busy}
                  onClick={() => {
                    if (latest?.resumable && !window.confirm('Start over? This pays again for work that Resume would reuse.')) return;
                    act(`generate:${unit.lessonId}`, 'generate', { lessonId: unit.lessonId }, `Generating “${unit.title}” section by section. You can return here later to review it.`);
                  }}>
                  {latest?.status === 'generating' ? 'Generating…' : busy === `generate:${unit.lessonId}` ? 'Starting…'
                    : latest?.resumable ? 'Start over' : latest ? 'Generate new version' : 'Generate video'}
                </button>
                {latest && latest.status !== 'generating' ? (
                  <button type="button" className="eg-vl-danger" disabled={!!busy} onClick={() => remove(latest)}>
                    {busy === `delete:${latest.id}` ? 'Deleting…' : 'Delete'}
                  </button>
                ) : null}
                {live && live !== latest ? (
                  <button type="button" className="eg-vl-danger" disabled={!!busy} onClick={() => remove(live)}>
                    {busy === `delete:${live.id}` ? 'Deleting…' : 'Delete live'}
                  </button>
                ) : null}
              </div>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
