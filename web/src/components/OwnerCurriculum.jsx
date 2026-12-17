import React, { useEffect, useId, useState } from 'react';
import { ownerCurriculumPdf, ownerCurriculumRequest } from '../api';
import SchoolSyllabusField from './SchoolSyllabusField';
import CurriculumDocumentLink from './CurriculumDocumentLink';
import { subjectSuggestions } from '../subjectSuggestions';

export default function OwnerCurriculum({ token, onSessionExpired, school }) {
  const [syllabus, setSyllabus] = useState('');
  const [targetValue, setTargetValue] = useState('');
  return <section className="eg-owner-curriculum">
    {!school && <form className="rg-form" onSubmit={(event) => { event.preventDefault(); setTargetValue(syllabus.trim()); }}>
      <SchoolSyllabusField value={syllabus} onChange={(value) => { setSyllabus(value); setTargetValue(''); }} required />
      <button className="rg-submit" type="submit">Open syllabus library</button>
    </form>}
    {(school || targetValue) && <CurriculumLibrary key={school ? `${school.id}:${school.syllabus || ''}` : targetValue}
      token={token} onSessionExpired={onSessionExpired} school={school} syllabus={targetValue} />}
  </section>;
}

function CurriculumLibrary({ token, onSessionExpired, school, syllabus }) {
  const [units, setUnits] = useState(null);
  const [revision, setRevision] = useState(0);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const [className, setClassName] = useState('');
  const [subject, setSubject] = useState('');
  const subjectListId = `${useId()}-subject-suggestions`;
  const [title, setTitle] = useState('');
  const [mode, setMode] = useState('unit-pdf');
  const [file, setFile] = useState(null);
  const [text, setText] = useState('');
  const [preview, setPreview] = useState(null);
  const [previewUrl, setPreviewUrl] = useState('');
  const [reviewed, setReviewed] = useState(false);
  const [fileVersion, setFileVersion] = useState(0);
  const [confirmId, setConfirmId] = useState('');
  const schoolId = school?.id;

  useEffect(() => {
    if (mode !== 'preview' || !file) return;
    const url = URL.createObjectURL(file);
    setPreviewUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [mode, file]);

  useEffect(() => {
    let active = true;
    ownerCurriculumRequest(token, '', schoolId ? { schoolId } : { syllabus }).then((result) => {
      if (active) setUnits(result.units);
    }).catch((failure) => {
      if (!active) return;
      if ([401, 403].includes(failure.status)) onSessionExpired(failure.message);
      else setError(failure.message);
    });
    return () => { active = false; };
  }, [token, onSessionExpired, schoolId, syllabus, revision]);

  const target = schoolId ? { schoolId } : { syllabus };
  function invalidatePreview() { setPreview(null); setReviewed(false); }

  async function run(work) {
    setBusy(true); setError(''); setNotice('');
    try { await work(); }
    catch (failure) {
      if ([401, 403].includes(failure.status)) await onSessionExpired(failure.message);
      else setError(failure.message || 'The curriculum request failed. Please retry.');
    } finally { setBusy(false); }
  }

  function reload(message) {
    setNotice(message);
    setRevision((value) => value + 1);
  }

  function submit(event) {
    event.preventDefault();
    const options = { ...target, className, subject: subject.trim(), title: title.trim() };
    run(async () => {
      if (mode === 'preview' && !preview) {
        setPreview(await ownerCurriculumPdf(token, 'preview', options, file));
        return;
      }
      if (mode === 'preview') {
        if (!reviewed) throw new Error('Review the detected unit boundaries before publishing.');
        try { await ownerCurriculumPdf(token, 'publish', { previewId: preview.previewId, confirmed: true }); }
        catch (failure) {
          // Previews live in server memory; after expiry, a server restart or a curriculum change they must be re-analysed.
          if (/Analyse (?:the PDF|it) again/i.test(String(failure?.message || ''))) {
            invalidatePreview();
            throw new Error('This analysis is no longer available (it expired or the server restarted). Click "Analyse PDF" to analyse it again, then publish.');
          }
          throw failure;
        }
      } else if (mode === 'unit-text') {
        if (file && (file.size > 1024 * 1024 || !/\.txt$/i.test(file.name))) throw new Error('Choose a plain text (.txt) file no larger than 1 MB.');
        await ownerCurriculumRequest(token, mode, {}, { ...options, text: file ? await file.text() : text });
      } else {
        await ownerCurriculumPdf(token, mode, options, file);
      }
      invalidatePreview();
      setFile(null); setText(''); setTitle(''); setFileVersion((value) => value + 1);
      reload('Curriculum published. Games are prepared in the background.');
    });
  }

  const groups = new Map();
  for (const unit of units || []) {
    const name = `${unit.subject} · ${unit.class_name || 'Unassigned class'}`;
    if (!groups.has(name)) groups.set(name, []);
    groups.get(name).push(unit);
  }

  return <>
    <header className="eg-owner-school-header"><div>
      <span className="eg-owner-school-eyebrow">{school ? 'School curriculum' : 'Shared syllabus'}</span>
      <h2>{school?.schoolName || syllabus}</h2>
      <p>{school ? `Inherited syllabus: ${school.syllabus || 'Not set'}. Uploads here are available only to this school.`
        : 'Publish once for every school assigned to this syllabus. No teacher assignment is required to publish.'}</p>
    </div><button className="eg-owner-school-refresh" type="button" disabled={busy} onClick={() => { setError(''); setRevision((value) => value + 1); }}>Refresh units</button></header>
    {error && <p className="rg-error" role="alert">{error}</p>}
    {notice && <p className="rg-otp-note" role="status">{notice}</p>}
    <div className="eg-owner-curriculum-subjects" aria-busy={units === null && !error}>
      {units?.length === 0 && <p className="eg-owner-school-empty">No units have been published here yet.</p>}
      {Array.from(groups.entries()).sort(([a], [b]) => a.localeCompare(b)).map(([name, lessons]) => <details key={name}>
        <summary>{name} <small>{lessons.length} {lessons.length === 1 ? 'unit' : 'units'}</small></summary>
        {lessons.sort((a, b) => a.order_index - b.order_index).map((unit) => <article key={unit.id}>
          <div><strong>{unit.title}</strong><span className="eg-owner-curriculum-badge">
            {unit.source === 'legacy' ? 'Existing school upload' : unit.source === 'school' ? 'School only' : unit.hidden ? 'Hidden at this school' : 'Shared syllabus'}
          </span>
          <small>{unit.documents.length ? unit.documents.map((doc) => unit.source === 'legacy' ? <span key={doc.id}>{doc.file_name}{' '}
            {school && (confirmId === doc.id ? <>
              <button className="eg-owner-school-delete" type="button" disabled={busy} onClick={() => run(async () => {
                await ownerCurriculumRequest(token, 'delete-school-document', {}, { schoolId, lessonId: unit.id, documentId: doc.id });
                setConfirmId(''); reload('School document removed.');
              })}>Confirm document removal</button>
              <button className="eg-owner-school-edit" type="button" disabled={busy} onClick={() => setConfirmId('')}>Cancel</button>
            </> : <button className="eg-owner-school-delete" type="button" disabled={busy} onClick={() => setConfirmId(doc.id)}>Remove document</button>)}
          </span>
            : <CurriculumDocumentLink key={doc.id} document={doc} lessonId={unit.id} ownerToken={token} onError={setError} />) : 'No documents'}</small></div>
          {school && unit.source === 'shared' ? <button className="eg-owner-school-edit" type="button" disabled={busy}
            onClick={() => run(async () => {
              await ownerCurriculumRequest(token, 'visibility', {}, { schoolId, lessonId: unit.id, hidden: !unit.hidden });
              reload(unit.hidden ? 'Unit restored for this school.' : 'Unit hidden for this school only.');
            })}>{unit.hidden ? 'Restore' : 'Hide for this school'}</button>
            : unit.source !== 'legacy' && (confirmId === unit.id ? <div>
              <button className="eg-owner-school-delete" type="button" disabled={busy} onClick={() => run(async () => {
                await ownerCurriculumRequest(token, 'delete-unit', {}, { ...target, lessonId: unit.id });
                setConfirmId(''); reload('Unit and document removed.');
              })}>Confirm removal {school ? '' : 'for all matching schools'}</button>
              <button className="eg-owner-school-edit" type="button" disabled={busy} onClick={() => setConfirmId('')}>Cancel</button>
            </div> : <button className="eg-owner-school-delete" type="button" disabled={busy} onClick={() => setConfirmId(unit.id)}>Remove unit</button>)}
        </article>)}
      </details>)}
    </div>
    <form className="rg-form eg-owner-curriculum-form" onSubmit={submit}>
      <h3>{school ? 'Add a school-only unit' : 'Upload to this syllabus'}</h3>
      <fieldset disabled={busy}>
        <label>Class<select required value={className} onChange={(event) => { setClassName(event.target.value); invalidatePreview(); }}>
          <option value="">Choose a class</option>
          {Array.from({ length: 12 }, (_, i) => <option key={i}>Class {i + 1}</option>)}
        </select></label>
        <label>Subject<input required maxLength={120} list={subjectListId} autoComplete="off" value={subject} onChange={(event) => { setSubject(event.target.value); invalidatePreview(); }} placeholder="e.g. Mathematics or Information Technology" /></label>
        <datalist id={subjectListId}>
          {subjectSuggestions((units || []).map((unit) => unit.subject)).map((name) => <option key={name} value={name} />)}
        </datalist>
        <label>Upload type<select value={mode} onChange={(event) => { setMode(event.target.value); setFile(null); invalidatePreview(); }}>
          <option value="unit-pdf">Single unit PDF</option><option value="preview">Multi-unit PDF</option><option value="unit-text">Plain text file or pasted text</option>
        </select></label>
        {mode !== 'preview' && <label>Unit title<input required maxLength={160} value={title} onChange={(event) => setTitle(event.target.value)} /></label>}
        <label>{mode === 'unit-text' ? 'Text file (up to 1 MB)' : 'PDF file (up to 100 MiB)'}
          <input key={`${mode}:${fileVersion}`} type="file" accept={mode === 'unit-text' ? '.txt,text/plain' : '.pdf,application/pdf'}
            required={mode !== 'unit-text'} onChange={(event) => { setFile(event.target.files?.[0] || null); invalidatePreview(); }} />
        </label>
        {mode === 'unit-text' && !file && <label>Unit text<textarea required rows={7} value={text} onChange={(event) => setText(event.target.value)} /></label>}
        {preview && <div className="eg-owner-curriculum-preview">
          <h4>Review detected units</h4>
          <p><a href={previewUrl} target="_blank" rel="noreferrer">Review the complete source PDF</a></p>
          <ol>{preview.lessons.map((unit) => <li key={unit.startPage} value={unit.lessonNumber || undefined}>{unit.title} · <a href={`${previewUrl}#page=${unit.startPage}`} target="_blank" rel="noreferrer">pages {unit.startPage}–{unit.endPage}</a></li>)}</ol>
          {preview.excludedPages?.length > 0 && <p>Excluded pages: {preview.excludedPages.join(', ')}</p>}
          <label><input type="checkbox" checked={reviewed} onChange={(event) => setReviewed(event.target.checked)} /> I reviewed the units and page ranges.</label>
        </div>}
        <button className="rg-submit" type="submit" disabled={busy || (preview && !reviewed)}>
          {busy ? 'Processing…' : mode === 'preview' && !preview ? 'Analyse PDF' : 'Publish curriculum'}
        </button>
      </fieldset>
    </form>
  </>;
}
