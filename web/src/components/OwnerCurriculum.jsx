import React, { useEffect, useId, useRef, useState } from 'react';
import { ownerCurriculumPdf, ownerCurriculumRequest } from '../api';
import SchoolSyllabusField from './SchoolSyllabusField';
import CurriculumDocumentLink from './CurriculumDocumentLink';
import { classSubjectSuggestions, subjectSuggestions } from '../subjectSuggestions';

const CLASSES = Array.from({ length: 12 }, (_, i) => `Class ${i + 1}`);
const UNASSIGNED = 'Unassigned class';
const classOrder = (name) => { const match = /^Class (\d+)$/.exec(name); return match ? Number(match[1]) : 100; };
const plural = (count, word) => `${count} ${word}${count === 1 ? '' : 's'}`;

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
  const [questionBanks, setQuestionBanks] = useState([]);
  const [bankOffer, setBankOffer] = useState(null);
  const formRef = useRef(null);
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
  const [loading, setLoading] = useState(true);
  const [browseClass, setBrowseClass] = useState('');
  const manualRefresh = useRef(false);
  const schoolId = school?.id;

  useEffect(() => {
    if (mode !== 'preview' || !file) return;
    const url = URL.createObjectURL(file);
    setPreviewUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [mode, file]);

  useEffect(() => {
    let active = true;
    setLoading(true);
    ownerCurriculumRequest(token, '', schoolId ? { schoolId } : { syllabus }).then((result) => {
      if (!active) return;
      setUnits(result.units);
      setQuestionBanks(Array.isArray(result.questionBanks) ? result.questionBanks : []);
      if (manualRefresh.current) setNotice('Units refreshed.');
    }).catch((failure) => {
      if (!active) return;
      if ([401, 403].includes(failure.status)) onSessionExpired(failure.message);
      else setError(failure.message);
    }).finally(() => {
      if (!active) return;
      manualRefresh.current = false;
      setLoading(false);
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

  function refresh() {
    manualRefresh.current = true;
    setError(''); setNotice('');
    setRevision((value) => value + 1);
  }

  function chooseClass(value) {
    setClassName(value);
    if (value) setBrowseClass(value);
    invalidatePreview();
  }

  function chooseSubject(value) {
    setSubject(value);
    invalidatePreview();
  }

  function submit(event) {
    event.preventDefault();
    const options = { ...target, className, subject: subject.trim(), title: title.trim() };
    run(async () => {
      if (mode === 'question-bank') {
        try { await ownerCurriculumPdf(token, 'question-bank', { ...target, className, subject: subject.trim() }, file); }
        catch (failure) {
          if (failure.curriculumStatusUnknown) refresh();
          throw failure;
        }
        setFile(null); setFileVersion((value) => value + 1); setBankOffer(null);
        reload('Question bank added. Sam is now placing its questions under each concept in the background.');
        return;
      }
      if (mode === 'preview' && !preview) {
        setPreview(await ownerCurriculumPdf(token, 'preview', options, file));
        return;
      }
      if (mode === 'preview') {
        if (!reviewed) throw new Error('Review the detected unit boundaries before publishing.');
        try { await ownerCurriculumPdf(token, 'publish', { previewId: preview.previewId, confirmed: true }); }
        catch (failure) {
          if (failure.curriculumStatusUnknown) {
            invalidatePreview();
            refresh();
            throw failure;
          }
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
      setBankOffer({ className, subject: subject.trim() });
      reload('Curriculum published. Games are prepared in the background.');
    });
  }

  function startQuestionBank(forClass, forSubject) {
    setClassName(forClass); setBrowseClass(forClass); setSubject(forSubject);
    setMode('question-bank'); setFile(null); setBankOffer(null); invalidatePreview();
    setFileVersion((value) => value + 1);
    formRef.current?.scrollIntoView?.({ behavior: 'smooth', block: 'start' });
  }

  const sameSubject = (bank, forClass, forSubject) => bank.className === forClass && String(bank.subject).toLowerCase() === String(forSubject).toLowerCase();
  const banksFor = (forClass, forSubject) => questionBanks.filter((bank) => sameSubject(bank, forClass, forSubject));

  const library = new Map();
  for (const unit of units || []) {
    const classKey = unit.class_name || UNASSIGNED;
    if (!library.has(classKey)) library.set(classKey, new Map());
    const subjects = library.get(classKey);
    if (!subjects.has(unit.subject)) subjects.set(unit.subject, []);
    subjects.get(unit.subject).push(unit);
  }
  const classTabs = [...new Set([...CLASSES, ...library.keys()])].sort((a, b) => classOrder(a) - classOrder(b) || a.localeCompare(b));
  const firstFilled = classTabs.find((name) => library.has(name));
  const viewClass = browseClass || className || firstFilled || CLASSES[0];
  const subjectsOf = (name) => [...(library.get(name) || new Map()).entries()]
    .map(([subjectName, lessons]) => ({ name: subjectName, lessons: [...lessons].sort((a, b) => a.order_index - b.order_index) }))
    .sort((a, b) => a.name.localeCompare(b.name));
  const classSubjects = className ? subjectsOf(className) : [];
  const uploadedKeys = new Set(classSubjects.map((entry) => entry.name.toLowerCase()));
  const missingSubjects = [...new Set([...library.entries()].filter(([name]) => name !== className)
    .flatMap(([, subjects]) => [...subjects.keys()]))]
    .filter((name) => !uploadedKeys.has(name.toLowerCase())).sort((a, b) => a.localeCompare(b));
  const missingKeys = new Set(missingSubjects.map((name) => name.toLowerCase()));
  const commonEmptySubjects = classSubjectSuggestions(className)
    .filter((name) => !uploadedKeys.has(name.toLowerCase()) && !missingKeys.has(name.toLowerCase()))
    .sort((a, b) => a.localeCompare(b));
  const matchingSubject = classSubjects.find((entry) => entry.name.toLowerCase() === subject.trim().toLowerCase());

  const renderUnit = (unit) => <article key={unit.id}>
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
        </article>;

  const renderBank = (bank) => <article key={bank.id} className={`eg-owner-bank-row is-${bank.status}`}>
    <div><strong>{bank.fileName}</strong>
      <small>{bank.status === 'completed' ? `${plural(bank.questionCount, 'question')} · placed under each concept as students learn`
        : bank.status === 'processing' ? 'Sam is still reading this PDF'
          : `Could not be used${bank.errorMessage ? `: ${bank.errorMessage}` : ''}`}</small></div>
    {confirmId === bank.id ? <div>
      <button className="eg-owner-school-delete" type="button" disabled={busy} onClick={() => run(async () => {
        await ownerCurriculumRequest(token, 'delete-question-bank', {}, { ...target, bankId: bank.id });
        setConfirmId(''); reload('Question bank removed.');
      })}>Confirm question bank removal</button>
      <button className="eg-owner-school-edit" type="button" disabled={busy} onClick={() => setConfirmId('')}>Cancel</button>
    </div> : <button className="eg-owner-school-delete" type="button" disabled={busy} onClick={() => setConfirmId(bank.id)}>Remove question bank</button>}
  </article>;

  const renderSubjectBanks = (forClass, forSubject) => {
    const banks = banksFor(forClass, forSubject);
    return <div className="eg-owner-bank" aria-label={`${forSubject} question bank`}>
      {banks.length ? banks.map(renderBank) : <p className="eg-owner-bank-empty">No question bank yet. Students learn from the textbook only.</p>}
      <button className="eg-owner-school-edit" type="button" disabled={busy} onClick={() => startQuestionBank(forClass, forSubject)}>
        {banks.length ? 'Add another question bank' : 'Add question bank'}</button>
    </div>;
  };

  const librarySubjects = subjectsOf(viewClass);
  const bankOnly = questionBanks.filter((bank) => bank.className === viewClass &&
    !librarySubjects.some((entry) => entry.name.toLowerCase() === String(bank.subject).toLowerCase()));

  return <>
    <header className="eg-owner-school-header"><div>
      <span className="eg-owner-school-eyebrow">{school ? 'School curriculum' : 'Shared syllabus'}</span>
      <h2>{school?.schoolName || syllabus}</h2>
      <p>{school ? `Inherited syllabus: ${school.syllabus || 'Not set'}. Uploads here are available only to this school.`
        : 'Publish once for every school assigned to this syllabus. No teacher assignment is required to publish.'}</p>
    </div><button className="eg-owner-school-refresh" type="button" disabled={busy || loading} aria-busy={loading} onClick={refresh}>
      {loading && units !== null ? 'Refreshing…' : 'Refresh units'}</button></header>
    {error && <p className="rg-error" role="alert">{error}</p>}
    {notice && <p className="rg-otp-note" role="status">{notice}</p>}
    {bankOffer && <p className="eg-owner-bank-offer">Have a question bank for {bankOffer.subject}?{' '}
      <button className="eg-owner-school-edit" type="button" disabled={busy} onClick={() => startQuestionBank(bankOffer.className, bankOffer.subject)}>
        Add a question bank PDF</button> Sam will place its questions under each concept in the Mastery Path. It is optional.</p>}
    <form ref={formRef} className="rg-form eg-owner-curriculum-form" onSubmit={submit}>
      <h3>{school ? 'Add a school-only unit' : 'Upload to this syllabus'}</h3>
      <fieldset disabled={busy}>
        <label>Class<select required value={className} onChange={(event) => chooseClass(event.target.value)}>
          <option value="">Choose a class</option>
          {CLASSES.map((name) => <option key={name}>{name}</option>)}
        </select></label>
        {className && units && <div className="eg-owner-class-status" aria-label={`${className} upload status`}>
          <p className="eg-owner-class-status-title">{className} status</p>
          {classSubjects.length ? <>
            <span className="eg-owner-class-status-label">Already uploaded — pick one to add more units</span>
            <div className="eg-owner-subject-chips">{classSubjects.map((entry) => <button key={entry.name} type="button"
              className={`eg-owner-subject-chip is-done${matchingSubject?.name === entry.name ? ' is-selected' : ''}`}
              aria-pressed={matchingSubject?.name === entry.name} onClick={() => chooseSubject(entry.name)}>
              ✓ {entry.name} <small>{plural(entry.lessons.length, 'unit')}</small></button>)}</div>
          </> : <p className="eg-owner-class-status-empty">Nothing uploaded for {className} yet.</p>}
          {missingSubjects.length > 0 && <>
            <span className="eg-owner-class-status-label">Still empty — taught in other classes</span>
            <div className="eg-owner-subject-chips">{missingSubjects.map((name) => <button key={name} type="button"
              className={`eg-owner-subject-chip is-empty${subject.trim().toLowerCase() === name.toLowerCase() ? ' is-selected' : ''}`}
              onClick={() => chooseSubject(name)}>{name} <small>empty</small></button>)}</div>
          </>}
          {commonEmptySubjects.length > 0 && <>
            <span className="eg-owner-class-status-label">Still empty — common {className} subjects not uploaded yet</span>
            <div className="eg-owner-subject-chips">{commonEmptySubjects.map((name) => <button key={name} type="button"
              className={`eg-owner-subject-chip is-empty${subject.trim().toLowerCase() === name.toLowerCase() ? ' is-selected' : ''}`}
              onClick={() => chooseSubject(name)}>{name} <small>empty</small></button>)}</div>
            <small className="eg-owner-class-status-note">Another subject? Type it in Subject below.</small>
          </>}
        </div>}
        <label>Subject<input required maxLength={120} list={subjectListId} autoComplete="off" value={subject} onChange={(event) => chooseSubject(event.target.value)} placeholder="e.g. Mathematics or Information Technology" /></label>
        {matchingSubject && <p className="eg-owner-subject-hint">{matchingSubject.name} already has {plural(matchingSubject.lessons.length, 'unit')} in {className}. New units are added after them.</p>}
        <datalist id={subjectListId}>
          {subjectSuggestions((units || []).map((unit) => unit.subject)).map((name) => <option key={name} value={name} />)}
        </datalist>
        <label>Upload type<select value={mode} onChange={(event) => { setMode(event.target.value); setFile(null); invalidatePreview(); }}>
          <option value="unit-pdf">Single unit PDF</option><option value="preview">Multi-unit PDF</option><option value="unit-text">Plain text file or pasted text</option>
          <option value="question-bank">Question bank PDF (whole subject)</option>
        </select></label>
        {mode === 'question-bank' && <p className="eg-owner-subject-hint">Optional. Upload this subject's exam question bank for the class above. Sam places each question under the right concept in the Mastery Path and teaches it in easy steps, with a story option. Without a question bank, students keep learning from the textbook only. Answers missing from the PDF are written by Sam from the textbook, so please review a few.</p>}
        {mode !== 'preview' && mode !== 'question-bank' && <label>Unit title<input required maxLength={160} value={title} onChange={(event) => setTitle(event.target.value)} /></label>}
        <label>{mode === 'unit-text' ? 'Text file (up to 1 MB)' : mode === 'question-bank' ? 'Question bank PDF (up to 100 MiB)' : 'PDF file (up to 100 MiB)'}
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
          {busy ? 'Processing…' : mode === 'question-bank' ? 'Upload question bank' : mode === 'preview' && !preview ? 'Analyse PDF' : 'Publish curriculum'}
        </button>
      </fieldset>
    </form>
    <section className="eg-owner-library" aria-label="Uploaded curriculum">
      <div className="eg-owner-library-head"><h3>Uploaded curriculum</h3>
        {units && <small>{plural(library.size, 'class')} · {plural(units.length, 'unit')}</small>}</div>
      {units?.length === 0 && <p className="eg-owner-school-empty">No units have been published here yet.</p>}
      {units && <div className="eg-owner-class-tabs" role="group" aria-label="Choose a class to view">
        {classTabs.map((name) => {
          const count = library.get(name)?.size || 0;
          return <button key={name} type="button" aria-pressed={viewClass === name} onClick={() => setBrowseClass(name)}
            className={`eg-owner-class-tab${count ? ' is-filled' : ''}${viewClass === name ? ' is-active' : ''}`}>
            <strong>{name}</strong>
            <small>{count ? plural(count, 'subject') : 'Empty'}</small>
          </button>;
        })}
      </div>}
      <div className="eg-owner-curriculum-subjects" aria-busy={units === null && !error}>
        {units && units.length > 0 && !library.has(viewClass) && <p className="eg-owner-school-empty">No PDFs uploaded for {viewClass} yet.</p>}
        {librarySubjects.map(({ name, lessons }) => <details key={`${viewClass}:${name}`}>
          <summary><span className="eg-owner-subject-name">{name}</span> <small>{plural(lessons.length, 'unit')} · {plural(lessons.reduce((sum, unit) => sum + unit.documents.length, 0), 'document')}{banksFor(viewClass, name).length ? ' · question bank' : ''}</small></summary>
          {lessons.map(renderUnit)}
          {renderSubjectBanks(viewClass, name)}
        </details>)}
        {bankOnly.length > 0 && <details open>
          <summary><span className="eg-owner-subject-name">Question banks without units yet</span></summary>
          {bankOnly.map(renderBank)}
        </details>}
      </div>
    </section>
  </>;
}
