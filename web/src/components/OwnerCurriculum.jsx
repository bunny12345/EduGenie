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
  const [diagramLibrary, setDiagramLibrary] = useState(null);
  const [diagramError, setDiagramError] = useState('');
  const [diagramRevision, setDiagramRevision] = useState(0);
  const [diagramPage, setDiagramPage] = useState(0);
  const [diagramRefreshing, setDiagramRefreshing] = useState(false);
  const [diagramPreviews, setDiagramPreviews] = useState({});
  const [diagramLinks, setDiagramLinks] = useState({});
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
  const [textInputMode, setTextInputMode] = useState('paste');
  const [bankUnitId, setBankUnitId] = useState('');
  const [bankInputMode, setBankInputMode] = useState('pdf');
  const [bankText, setBankText] = useState('');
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

  useEffect(() => {
    let active = true;
    setDiagramError('');
    ownerCurriculumRequest(token, 'diagrams', { ...(schoolId ? { schoolId } : { syllabus }), ...(diagramPage ? { diagramPage } : {}) }).then(({ diagramLibrary }) => {
      if (!active) return;
      if (!Array.isArray(diagramLibrary?.sources) || !Array.isArray(diagramLibrary?.diagrams)) {
        throw new Error('Could not read the diagram review queue.');
      }
      setDiagramLibrary(diagramLibrary);
    }).catch((failure) => {
      if (!active) return;
      if ([401, 403].includes(failure.status)) onSessionExpired(failure.message);
      else setDiagramError(failure.message || 'Could not load diagrams.');
    }).finally(() => {
      if (active) setDiagramRefreshing(false);
    });
    return () => { active = false; };
  }, [token, onSessionExpired, schoolId, syllabus, diagramRevision, diagramPage]);

  useEffect(() => {
    if (!diagramLibrary?.matchingInProgress) return undefined;
    const timer = setTimeout(() => setDiagramRevision((value) => value + 1), 10000);
    return () => clearTimeout(timer);
  }, [diagramLibrary]);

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
    setDiagramRevision((value) => value + 1);
  }

  function refreshDiagrams(message) {
    if (message) setNotice(message);
    setDiagramRevision((value) => value + 1);
  }

  function refresh() {
    manualRefresh.current = true;
    setError(''); setNotice('');
    setRevision((value) => value + 1);
  }

  function chooseClass(value) {
    setClassName(value);
    setBankUnitId('');
    if (value) setBrowseClass(value);
    invalidatePreview();
  }

  function chooseSubject(value) {
    setSubject(value);
    setBankUnitId('');
    invalidatePreview();
  }

  function submit(event) {
    event.preventDefault();
    const options = { ...target, className, subject: subject.trim(), title: title.trim() };
    run(async () => {
      if (mode === 'question-bank') {
      const bankOptions = { ...target, className, subject: subject.trim(), ...(bankUnitId ? { unitId: bankUnitId } : {}) };
      if (bankInputMode === 'text' && (!bankText.trim() || new Blob([bankText]).size > 100 * 1024)) {
        throw new Error('Paste question-bank text no larger than 100 KB.');
      }
      try {
        if (bankInputMode === 'text') await ownerCurriculumRequest(token, 'question-bank-text', {}, { ...bankOptions, text: bankText });
        else await ownerCurriculumPdf(token, 'question-bank', bankOptions, file);
      }
        catch (failure) {
          if (failure.curriculumStatusUnknown) refresh();
          throw failure;
        }
      setFile(null); setBankText(''); setFileVersion((value) => value + 1); setBankOffer(null);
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
        if (textInputMode === 'file' && (!file || file.size > 1024 * 1024 || !/\.txt$/i.test(file.name))) {
          throw new Error('Choose a plain text (.txt) file no larger than 1 MB.');
        }
        if (textInputMode === 'paste' && (!text.trim() || new Blob([text]).size > 1024 * 1024)) {
          throw new Error('Paste readable Unit text no larger than 1 MB.');
        }
        await ownerCurriculumRequest(token, mode, {}, { ...options, text: textInputMode === 'file' ? await file.text() : text });
      } else {
        await ownerCurriculumPdf(token, mode, options, file);
      }
      invalidatePreview();
      setFile(null); setText(''); setTitle(''); setFileVersion((value) => value + 1);
      setBankUnitId('');
      setBankOffer({ className, subject: subject.trim() });
      reload('Curriculum published. Games are prepared in the background.');
    });
  }

  function startQuestionBank(forClass, forSubject, unitId = '') {
    setClassName(forClass); setBrowseClass(forClass); setSubject(forSubject);
    setMode('question-bank'); setFile(null); setBankText(''); setBankInputMode('pdf'); setBankOffer(null); setBankUnitId(unitId); invalidatePreview();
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
          <div className="eg-owner-unit-banks">
            {banksFor(unit.class_name, unit.subject).filter((bank) => bank.unitId === unit.id).map(renderBank)}
            <button className="eg-owner-school-edit" type="button" disabled={busy}
              onClick={() => startQuestionBank(unit.class_name, unit.subject, unit.id)}>Add question bank for this Unit</button>
          </div>
        </article>;

  const renderBank = (bank) => {
    const linkedUnit = bank.unitId ? units?.find((unit) => unit.id === bank.unitId) : null;
    return <article key={bank.id} className={`eg-owner-bank-row is-${bank.status}`}>
      <div><strong>{bank.fileName}</strong>
        <small>{bank.unitId ? `Unit: ${linkedUnit?.title || 'specific Unit'} · ` : 'Whole subject · '}
          {bank.status === 'completed' ? `${plural(bank.questionCount, 'question')} · placed under each concept as students learn`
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
  };

  const renderSubjectBanks = (forClass, forSubject) => {
    const banks = banksFor(forClass, forSubject).filter((bank) => !bank.unitId);
    return <div className="eg-owner-bank" aria-label={`${forSubject} question bank`}>
      {banks.length ? banks.map(renderBank) : <p className="eg-owner-bank-empty">No whole-subject question bank. Add one for this subject or choose a Unit below.</p>}
      <button className="eg-owner-school-edit" type="button" disabled={busy} onClick={() => startQuestionBank(forClass, forSubject)}>
        {banks.length ? 'Add another whole-subject question bank' : 'Add question bank for whole subject'}</button>
    </div>;
  };

  const renderDiagramReview = () => {
    const sources = diagramLibrary?.sources || [];
    const diagrams = diagramLibrary?.diagrams || [];
    const pending = diagrams.filter((diagram) => diagram.status === 'pending');
    const approved = diagrams.filter((diagram) => diagram.status === 'approved');
    return <section className="eg-owner-diagram-review" aria-label="Diagram preparation and review">
      <div className="eg-owner-library-head">
        <div><h3>PDF diagrams</h3><small>Clear matches are published automatically; uncertain diagrams remain here for review.</small></div>
        <button type="button" className="eg-owner-school-edit" disabled={busy || diagramRefreshing} onClick={() => {
          setDiagramPreviews({});
          setDiagramLinks({});
          setDiagramPage(0);
          setDiagramRefreshing(true);
          refreshDiagrams();
        }}>{diagramRefreshing ? 'Refreshing diagrams…' : 'Refresh diagrams'}</button>
      </div>
      {diagramError && <p className="rg-error" role="alert">{diagramError}</p>}
      {diagramLibrary?.matchingError && <p className="rg-error" role="alert">{diagramLibrary.matchingError}</p>}
      {diagramLibrary?.matchingInProgress && <p role="status" className="eg-owner-diagram-status">Matching diagrams to learning content…</p>}
      {sources.filter((source) => source.status === 'processing').map((source) =>
        <p key={source.id} role="status" className="eg-owner-diagram-status">Preparing diagrams from {source.sourceName}…</p>)}
      {sources.filter((source) => source.status === 'failed').map((source) =>
        <div key={source.id} className="eg-owner-bank-row is-failed">
          <span>{source.sourceName}: {source.errorMessage || 'Diagram extraction failed.'}</span>
          <button type="button" className="eg-owner-school-edit" disabled={busy} onClick={() => run(async () => {
            await ownerCurriculumRequest(token, 'diagram-retry', {}, { ...target, sourceId: source.id });
            refreshDiagrams('Diagram extraction restarted.');
          })}>Retry extraction</button>
        </div>)}
      {diagramLibrary && !diagramError && !pending.length && !sources.some((source) => source.status === 'processing' || source.status === 'failed') &&
        <p className="eg-owner-bank-empty">No diagrams are waiting for review. Existing textbook and question-bank PDFs are checked in the background.</p>}
      {[...pending, ...approved].map((diagram) => {
        const selection = diagramLinks[diagram.id] || {
          lessonId: diagram.lessonId || undefined, conceptTitle: diagram.conceptTitle || undefined, bankItemId: diagram.bankItemId || undefined,
        };
        const preview = diagramPreviews[diagram.id];
        const selectedUnit = diagram.sourceKind === 'unit_document' ? diagram.lessonId : selection.lessonId || '';
        const concepts = preview?.concepts || [];
        const questions = preview?.questions || [];
        const linkedUnits = preview?.units || [];
        return <article className="eg-owner-diagram-card" key={diagram.id}>
          <div className="eg-owner-diagram-card-head">
            <strong>{diagram.sourceName} · page {diagram.pageNumber}</strong>
            <small>{diagram.description}</small>
            {diagram.matchingMessage && <small>{diagram.matchingMessage}</small>}
            {diagram.status === 'approved' && <small>Approved for students{diagram.conceptTitle ? ` · ${diagram.conceptTitle}` : ''}</small>}
          </div>
          {!preview ? <button type="button" className="eg-owner-school-edit" disabled={busy}
            onClick={() => run(async () => {
              const result = await ownerCurriculumRequest(token, 'diagram-preview', {}, { ...target, diagramId: diagram.id });
              setDiagramPreviews((current) => ({ ...current, [diagram.id]: result }));
            })}>Preview crop</button>
            : <img className="eg-owner-diagram-preview" src={preview.imageDataUrl} alt={`Extracted diagram from page ${diagram.pageNumber}`} />}
          {preview && (diagram.sourceKind === 'unit_document' ? <label>Mastery Path concept
            <select value={selection.conceptTitle || ''} onChange={(event) => setDiagramLinks((current) => ({
              ...current, [diagram.id]: { ...selection, conceptTitle: event.target.value },
            }))}>
              <option value="">Choose a concept</option>
              {concepts.map((concept) => <option key={concept} value={concept}>{concept}</option>)}
            </select>
          </label> : <>
            <label>Unit
              <select value={selectedUnit} onChange={(event) => setDiagramLinks((current) => ({
                ...current, [diagram.id]: { lessonId: event.target.value, bankItemId: '' },
              }))}>
                <option value="">Choose a Unit</option>
                {linkedUnits.map((unit) => <option key={unit.id} value={unit.id}>{unit.title}</option>)}
              </select>
            </label>
            <label>Question
              <select value={selection.bankItemId || ''} disabled={!selectedUnit} onChange={(event) => setDiagramLinks((current) => ({
                ...current, [diagram.id]: { ...selection, bankItemId: event.target.value },
              }))}>
                <option value="">Choose the question shown with this diagram</option>
                {questions.map((question) => <option key={question.id} value={question.id}>{question.question.slice(0, 180)}</option>)}
              </select>
            </label>
          </>)}
          {preview && diagram.sourceKind === 'unit_document' && !concepts.length &&
            <p className="eg-owner-diagram-status">No prepared Mastery Path concepts yet. Refresh diagrams to try again.</p>}
          <div className="eg-owner-diagram-actions">
            <button type="button" disabled={busy || (diagram.sourceKind === 'unit_document' ? !selection.conceptTitle : !selectedUnit || !selection.bankItemId)}
              onClick={() => run(async () => {
                await ownerCurriculumRequest(token, 'diagram-review', {}, {
                  ...target, diagramId: diagram.id, status: 'approved', lessonId: selectedUnit,
                  conceptTitle: selection.conceptTitle, bankItemId: selection.bankItemId,
                });
                refreshDiagrams('Diagram approved and linked to the selected lesson content.');
              })}>{diagram.status === 'approved' ? 'Update link' : 'Approve and link'}</button>
            <button type="button" disabled={busy} onClick={() => run(async () => {
              await ownerCurriculumRequest(token, 'diagram-review', {}, { ...target, diagramId: diagram.id, status: 'rejected' });
              refreshDiagrams('Diagram rejected.');
            })}>Reject</button>
          </div>
        </article>;
      })}
      {approved.length > 0 &&
        <p className="eg-owner-diagram-status">{plural(approved.length, 'diagram')} approved for students on this page.</p>}
      {(diagramPage > 0 || diagramLibrary?.hasMore) && <div className="eg-owner-diagram-actions">
        <button type="button" disabled={diagramPage === 0 || diagramRefreshing} onClick={() => {
          setDiagramPreviews({}); setDiagramLinks({}); setDiagramPage((value) => value - 1);
        }}>Previous diagrams</button>
        <button type="button" disabled={!diagramLibrary?.hasMore || diagramRefreshing} onClick={() => {
          setDiagramPreviews({}); setDiagramLinks({}); setDiagramPage((value) => value + 1);
        }}>Next diagrams</button>
      </div>}
    </section>;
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
        Add a whole-subject question bank PDF</button> Sam will place its questions under matching concepts in the subject's Units. You can also add a bank to an individual Unit below.</p>}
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
          <option value="unit-pdf">Single unit PDF</option><option value="preview">Multi-unit PDF</option><option value="unit-text">Create one Unit from pasted plain text or .txt file</option>
          <option value="question-bank">Question bank PDF (whole subject or one Unit)</option>
        </select></label>
        {mode === 'question-bank' && <p className="eg-owner-subject-hint">Choose whole subject to make this bank available to matching Units, or choose one Unit to keep it limited to that Unit. A multi-Unit textbook PDF is split into Units; question-bank PDFs are not automatically split by Unit. Questions without printed answers are answered by Sam using the Unit text, so please review a few.</p>}
        {mode === 'question-bank' && <label>Question bank source<select value={bankInputMode} onChange={(event) => {
          setBankInputMode(event.target.value); setFile(null); setBankText(''); setFileVersion((value) => value + 1);
        }}>
          <option value="pdf">Upload a PDF</option><option value="text">Paste plain-text questions</option>
        </select></label>}
        {mode === 'question-bank' && matchingSubject?.lessons.length > 0 && <label>Question bank scope
          <select value={bankUnitId} onChange={(event) => setBankUnitId(event.target.value)}>
            <option value="">Whole subject — all matching Units</option>
            {matchingSubject.lessons.map((unit) => <option key={unit.id} value={unit.id}>This Unit only — {unit.title}</option>)}
          </select>
        </label>}
        {mode !== 'preview' && mode !== 'question-bank' && <label>Unit title<input required maxLength={160} value={title} onChange={(event) => setTitle(event.target.value)} /></label>}
        {mode === 'question-bank' && bankInputMode === 'text' && <label>Paste question-bank text (up to 100 KB)
          <textarea required rows={8} value={bankText} onChange={(event) => setBankText(event.target.value)} />
        </label>}
        {mode !== 'unit-text' && (mode !== 'question-bank' || bankInputMode === 'pdf') && <label>{mode === 'question-bank' ? 'Question bank PDF (up to 100 MiB)' : 'PDF file (up to 100 MiB)'}
          <input key={`${mode}:${fileVersion}`} type="file" accept=".pdf,application/pdf" required onChange={(event) => { setFile(event.target.files?.[0] || null); invalidatePreview(); }} />
        </label>}
        {mode === 'unit-text' && <>
          <label>Unit text input<select value={textInputMode} onChange={(event) => { setTextInputMode(event.target.value); setFile(null); setText(''); }}>
            <option value="paste">Paste plain text</option><option value="file">Upload a .txt file</option>
          </select></label>
          {textInputMode === 'paste' ? <label>Paste Unit text (up to 1 MB)<textarea required rows={7} value={text} onChange={(event) => setText(event.target.value)} /></label>
            : <label>Plain text .txt file (up to 1 MB)
              <input key={`unit-text:${fileVersion}`} type="file" accept=".txt,text/plain" required onChange={(event) => setFile(event.target.files?.[0] || null)} />
            </label>}
        </>}
        {preview && <div className="eg-owner-curriculum-preview">
          <h4>Review detected units</h4>
          <p><a href={previewUrl} target="_blank" rel="noreferrer">Review the complete source PDF</a></p>
          <ol>{preview.lessons.map((unit) => <li key={unit.startPage} value={unit.lessonNumber || undefined}>{unit.title} · <a href={`${previewUrl}#page=${unit.startPage}`} target="_blank" rel="noreferrer">pages {unit.startPage}–{unit.endPage}</a></li>)}</ol>
          {preview.excludedPages?.length > 0 && <p>Excluded pages: {preview.excludedPages.join(', ')}</p>}
          <label><input type="checkbox" checked={reviewed} onChange={(event) => setReviewed(event.target.checked)} /> I reviewed the units and page ranges.</label>
        </div>}
        <button className="rg-submit" type="submit" disabled={busy || (preview && !reviewed)}>
          {busy ? 'Processing…' : mode === 'question-bank' ? bankInputMode === 'text' ? 'Add pasted questions' : 'Upload question bank' : mode === 'preview' && !preview ? 'Analyse PDF' : 'Publish curriculum'}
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
    {renderDiagramReview()}
  </>;
}
