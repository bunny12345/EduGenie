import React, { useCallback, useEffect, useId, useRef, useState } from 'react';
import { unitMasteryPath } from '../api';
import { useStudentPageData } from '../studentPageCache';
import MasteryVisual from './MasteryVisual';
import MasteryQuestionBank from './MasteryQuestionBank';
import CircleAnglePilot from './CircleAnglePilot';
import MathText, { PlainMathContext } from './MathText';
import MasteryRoadmap, { masteryStops, RoadmapLandmark } from './MasteryRoadmap';

const LETTERS = ['A', 'B', 'C', 'D'];

function waitForPreparation(signal, delay) {
  return new Promise((resolve) => {
    if (signal.aborted) { resolve(); return; }
    const done = () => {
      clearTimeout(timer);
      signal.removeEventListener('abort', done);
      resolve();
    };
    const timer = setTimeout(done, delay);
    signal.addEventListener('abort', done, { once: true });
  });
}

function LessonText({ lesson }) {
  return <>
    <p className={lesson.points ? 'eg-mastery-teach' : undefined}><MathText text={lesson.teach} /></p>
    {lesson.points?.length > 0 && <ul className="eg-mastery-points">
      {lesson.points.map((point) => <li key={point}><MathText text={point} /></li>)}
    </ul>}
    {lesson.example && <div className="eg-mastery-example">
      <strong>{lesson.points ? 'Example' : 'Worked example'}</strong>
      <p><MathText text={lesson.example} /></p>
    </div>}
  </>;
}

export default function UnitMasteryPath({ unit, preparePhoto, onAskSam, onOrchardCredit }) {
  const [snapshot, loadSnapshot] = useStudentPageData(`mastery:${unit.id}`);
  const [path, setPath] = useState(() => snapshot?.path ?? undefined);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [answer, setAnswer] = useState('');
  const [photo, setPhoto] = useState(null);
  const [preparing, setPreparing] = useState(false);
  const [checkPosition, setCheckPosition] = useState(null);
  const [bankStalled, setBankStalled] = useState(false);
  const [bankRetry, setBankRetry] = useState(0);
  const [revisit, setRevisit] = useState(null);
  const [pageChoice, setPageChoice] = useState(null);
  const roomId = useId();
  const pagesId = useId();
  const room = useRef(null);
  const checkForm = useRef(null);
  const focusCheck = useRef(false);
  const creditNotified = useRef(false);
  const request = useRef(null);

  const saveSnapshot = useCallback((next) => {
    loadSnapshot(() => ({ success: true, path: next }), { force: true }).catch(() => {});
  }, [loadSnapshot]);
  useEffect(() => { if (path) saveSnapshot(path); }, [path, saveSnapshot]);

  const run = useCallback(async (action, open = false) => {
    // A student may act on the saved path while it is still refreshing; their action replaces the refresh.
    if (request.current) {
      if (!action || !request.current.refreshing) return;
      request.current.abort();
    }
    const controller = new AbortController();
    controller.refreshing = open;
    request.current = controller;
    setError('');
    if (action) setBusy(true);
    try {
      let response = await unitMasteryPath(unit.id, controller.signal, action);
      if (open && !response.path && !controller.signal.aborted) {
        action = { action: 'start' };
        response = await unitMasteryPath(unit.id, controller.signal, action);
      }
      const preparingSince = Date.now();
      while (action?.action === 'start' && response.preparing && !controller.signal.aborted) {
        await waitForPreparation(controller.signal, Date.now() - preparingSince < 60_000 ? 3000 : 10_000);
        if (!controller.signal.aborted) response = await unitMasteryPath(unit.id, controller.signal, action);
      }
      if (controller.signal.aborted) return;
      if (open && !response.path) throw new Error('Could not open Mastery Path. Try again.');
      setPath(response.path);
      if (action?.action === 'answer') {
        setAnswer('');
        setPhoto(null);
      }
    } catch (e) {
      if (!controller.signal.aborted) {
        if (e.status === 409) {
          setPath(undefined);
          saveSnapshot(null);
          setAnswer('');
          setPhoto(null);
        }
        setError(e.message || 'Could not open Mastery Path.');
      }
    } finally {
      if (request.current === controller) {
        request.current = null;
        setBusy(false);
      }
    }
  }, [unit.id, saveSnapshot]);

  const cancel = useCallback(() => {
    request.current?.abort();
    request.current = null;
  }, []);

  useEffect(() => {
    run(undefined, true);
    return cancel;
  }, [run, cancel]);

  useEffect(() => {
    if (!path?.orchardCredited || creditNotified.current) return;
    creditNotified.current = true;
    onOrchardCredit?.();
  }, [path?.orchardCredited, onOrchardCredit]);

  // Exam questions are optional study material that Sam can still be preparing. Quietly re-read the same step and
  // merge only the questions, and only while the student is still on that exact step.
  const bankKey = path?.questionBank?.status === 'preparing' ? `${path.version}:${path.session?.key}` : '';
  useEffect(() => {
    if (!bankKey) return undefined;
    const controller = new AbortController();
    setBankStalled(false);
    (async () => {
      for (let attempt = 0; attempt < 24 && !controller.signal.aborted; attempt++) {
        await waitForPreparation(controller.signal, Math.min(2000 + attempt * 1000, 8000));
        if (controller.signal.aborted) return;
        try {
          const fresh = (await unitMasteryPath(unit.id, controller.signal)).path;
          if (controller.signal.aborted || `${fresh?.version}:${fresh?.session?.key}` !== bankKey) return;
          if (fresh.questionBank?.status !== 'preparing') {
            setPath((current) => current && `${current.version}:${current.session?.key}` === bankKey
              ? { ...current, questionBank: fresh.questionBank } : current);
            return;
          }
        } catch {
          break;
        }
      }
      if (!controller.signal.aborted) setBankStalled(true);
    })();
    return () => controller.abort();
  }, [bankKey, bankRetry, unit.id]);

  const result = path?.turns?.at(-1);
  const session = path?.session;
  const key = session?.key ?? path?.completed;
  const showCheck = (session && !session.teach) || path?.final || key === checkPosition ||
    (result?.step === path?.completed && result?.outcome !== 'pass');
  const earlier = path?.turns?.slice(0, -1) || [];
  const step = path?.step;
  const quick = step?.type === 'choice' || step?.type === 'number';
  const triedOptions = new Set((session ? [] : path?.turns || [])
    .filter((turn) => turn.step === path?.completed && turn.outcome !== 'pass').map((turn) => turn.answered));
  const progress = session ? session.conceptsDone : path?.completed;
  const progressTotal = session ? path.concepts.length : path?.total;
  const questionLabel = session
    ? session.recovery ? 'GUIDED PRACTICE' : `${{ concept: 'PRACTICE', final: 'MIXED CHALLENGE', review: 'NEXT-DAY REVIEW' }[session.phase]} · ${session.check} OF ${session.checks}`
    : path?.final ? `FINAL CHALLENGE · ${path.completed - path.concepts.length + 1} OF 2` : 'YOUR TURN';
  const submit = (payload) => {
    if (!busy && !preparing) run({ action: 'answer', version: path.version, ...payload });
  };
  // Unmarked notation is only typeset where slashes and letters are likely to be maths.
  const plainMath = /math|physics|chemistry|^(?!.*social).*science/i.test(unit.subject || '');
  const route = path ? masteryStops(path) : null;
  const visited = route?.stops.find((stop) => stop.id === revisit && stop.state === 'done' && stop.lesson);
  const selected = visited || route?.stops.find((stop) => stop.id === route.current);
  const teaching = step && (session ? session.teach : !path.final);
  const reviewLesson = visited?.lesson || (!teaching ? path?.currentConceptReview : null);
  const pastChecks = reviewLesson?.completedChecks ?? [];
  const pages = selected?.kind === 'house' ? [
    ...(teaching || reviewLesson ? [{ id: 'lesson', label: 'Lesson' }] : []),
    ...pastChecks.map(({ position }, index) => ({ id: position, label: `Check ${index + 1}` })),
    ...(!visited && showCheck ? [{ id: 'live', label: session ? `Check ${session.check} · Current` : 'Check · Current' }] : []),
  ] : [];
  const defaultPage = !visited && showCheck ? 'live' : 'lesson';
  const page = pageChoice && pageChoice.house === selected?.id && pages.some(({ id }) => id === pageChoice.id)
    ? pageChoice.id : defaultPage;
  const pastCheck = pastChecks.find(({ position }) => position === page);
  const passedTurn = pastCheck && path.turns?.filter((turn) => turn.step === pastCheck.position && turn.outcome === 'pass').at(-1);
  const checking = showCheck && (selected?.kind !== 'house' || page === 'live');
  useEffect(() => {
    if (checking && focusCheck.current) {
      focusCheck.current = false;
      checkForm.current?.focus();
    }
  }, [checking]);
  const openStop = (id) => {
    setRevisit(id === route.current ? null : id);
    setPageChoice(null);
    room.current.focus({ preventScroll: true });
    room.current.scrollIntoView?.({ block: 'nearest' });
  };
  return (
    <PlainMathContext.Provider value={plainMath}>
    <div className="eg-mastery" aria-label="Mastery Path">
      <header className="eg-mastery-head">
        <div>
          <small>MASTERY PATH</small>
          <h4>{unit.title}</h4>
        </div>
        {path && <div className="eg-mastery-progress">
          {session ? <progress aria-label="Unit concepts practised" value={progress} max={progressTotal} /> :
            <div className="eg-mastery-segments" role="progressbar" aria-label="Mastery progress" aria-valuemin={0}
              aria-valuemax={progressTotal} aria-valuenow={progress} aria-valuetext={`${progress} of ${progressTotal} checks passed`}>
              {Array.from({ length: progressTotal }, (_, i) => <span key={i}
                className={i < progress ? 'is-done' : i === progress ? 'is-current' : ''} />)}
            </div>}
          <small>{session ? `${progress} of ${progressTotal} concepts practised`
            : path.mastered ? `All ${path.total} steps passed` : `Step ${Math.min(path.completed + 1, path.total)} of ${path.total}`}</small>
        </div>}
      </header>
      {!path && !error && <div className="eg-mastery-card" role="status">
        <h5>Your Mastery Path is being prepared</h5>
        <p>Sam is getting your Unit lessons and practice ready. This can take a little while the first time.</p>
        <progress aria-label="Preparing your Mastery Path" />
      </div>}
      {error && <p role="alert" className="eg-mastery-error">{error}</p>}
      {!path && error && <button type="button" onClick={() => run(undefined, true)}>Retry Mastery Path</button>}
      {route && <MasteryRoadmap route={route} selected={selected?.id} roomId={roomId} onSelect={openStop} />}
      <section id={roomId} ref={room} className="eg-roadmap-room" tabIndex={-1} hidden={!selected} aria-label="Roadmap stop">
        {selected && <div className="eg-roadmap-room-head">
          <div>
            <small>{visited ? 'REVISIT A LESSON' : selected.caption.toUpperCase()}</small>
            <h5><MathText text={selected.title} /></h5>
          </div>
          {visited && <button type="button" onClick={() => openStop(route.current)}>Return to current stop</button>}
        </div>}
        {pages.length > 1 && <nav className="eg-roadmap-pages" aria-label="Pages in this concept">
          {pages.map(({ id, label }) => <button key={id} type="button" aria-controls={pagesId}
            aria-current={id === page ? 'page' : undefined} onClick={() => setPageChoice({ house: selected.id, id })}>
            {label}
          </button>)}
        </nav>}
        <div id={pagesId}>
        {reviewLesson && page === 'lesson' && <article className="eg-mastery-card eg-mastery-learn">
          <LessonText lesson={reviewLesson} />
          {reviewLesson.visual && <MasteryVisual key={selected.id} visual={reviewLesson.visual} />}
        </article>}
        {pastCheck && <article className="eg-mastery-card eg-mastery-check">
          <small className="eg-mastery-chip">COMPLETED CHECK · REVIEW ONLY</small>
          <p className="eg-mastery-question"><MathText text={pastCheck.question} /></p>
          {pastCheck.source && <small>Unit reference: {pastCheck.source}</small>}
          {passedTurn?.answered && <p><strong>You:</strong> <MathText text={passedTurn.answered} /></p>}
          {passedTurn?.feedback && <p><strong>Sam:</strong> <MathText text={passedTurn.feedback} /></p>}
        </article>}
        <div hidden={!!visited}>
      {path?.mastered && <div className="eg-mastery-card eg-roadmap-reward" role="status">
        <RoadmapLandmark kind="tree" credited={path.orchardCredited} />
        <h5>🏅 Unit Mastered</h5>
        <p>{session ? `You passed the concept practice, mixed challenge and next-day review for ${unit.title}.`
          : `You passed all concept checks and the final challenge for ${unit.title}.`}</p>
        {path.orchardCredited ? <p>This Unit’s Orchard roots grew.</p> : <button type="button" onClick={() => run()}>Sync Orchard growth</button>}
      </div>}
      {session?.waiting && <div className="eg-mastery-card" role="status">
        <h5>Mixed challenge passed!</h5>
        <p>Come back for a short review to earn Unit Mastered and Orchard credit.</p>
        {session.reviewAt && <p>Unlocks {new Date(session.reviewAt).toLocaleString()}.</p>}
        <button type="button" onClick={() => run()}>Check review availability</button>
      </div>}
      {earlier.length > 0 && <details className="eg-mastery-card" hidden={!!pastCheck || (showCheck && !checking)}>
        <summary>Earlier attempts</summary>
        {earlier.map((turn, i) => <div key={i} className="eg-mastery-turn">
          {turn.answered && <p><strong>You:</strong> <MathText text={turn.answered} /></p>}
          <p><strong>Sam:</strong> <MathText text={turn.feedback} /></p>
        </div>)}
      </details>}
      {result && <div className={`eg-mastery-card eg-mastery-result is-${result.outcome === 'pass' ? 'pass' : 'retry'}`}
        role="status" hidden={!!pastCheck || (showCheck && !checking)}>
        <strong>{result.outcome === 'pass' ? '✓ Check passed' : result.outcome === 'retry' ? 'Not quite — try again' : 'Sam'}</strong>
        <p><MathText text={result.feedback} /></p>
        {result.outcome === 'redirect' && <button type="button" onClick={onAskSam}>Switch to Ask Sam</button>}
      </div>}
      {teaching && <section className="eg-mastery-card eg-mastery-learn" hidden={page !== 'lesson'}>
        <small className="eg-mastery-chip">LEARN · {session ? session.conceptIndex + 1 : path.completed + 1} OF {path.concepts.length}</small>
        {step.title !== selected?.title && <h5><MathText text={step.title} /></h5>}
        <LessonText lesson={step} />
        {step.visual && <MasteryVisual key={`${path.version}:${path.completed}`} visual={step.visual} />}
        {step.circleAngle && <CircleAnglePilot key={`${path.version}:${path.completed}:circle`} centralAngle={step.circleAngle.centralAngle} />}
        {session && path.questionBank && <MasteryQuestionBank key={`${path.version}:${session.key}`} unitId={unit.id} bank={path.questionBank}
          stalled={bankStalled} onCheckAgain={() => setBankRetry((value) => value + 1)} />}
        {!showCheck && <button type="button" className="eg-mastery-primary"
          onClick={() => {
            focusCheck.current = true;
            setCheckPosition(key);
            setPageChoice(null);
          }}>{step.points ? 'Quick check →' : 'Try the check'}</button>}
      </section>}
      {step && showCheck && <form ref={checkForm} tabIndex={-1} className="eg-mastery-card eg-mastery-check" hidden={!checking} onSubmit={(event) => {
        event.preventDefault();
        if (step.type === 'choice') return;
        if (step.type === 'number') {
          if (answer.trim()) submit({ answer });
        } else if (answer.trim() || photo) {
          submit({ answer, imageDataUrl: photo?.url });
        }
      }}>
        <small className="eg-mastery-chip">{questionLabel}</small>
        {path.final && step.title !== selected?.title && <h5><MathText text={step.title} /></h5>}
        {session?.recovery && <p>Try this simpler example, then return to the original check.</p>}
        {step.kind && <strong className="eg-mastery-kind">{step.kind === 'scenario' ? 'Scenario practice' : 'Textbook-based practice'}</strong>}
        <p className="eg-mastery-question"><MathText text={step.question} /></p>
        {step.source && <small>Unit reference: {step.source}</small>}
        {step.type === 'choice' && <div className="eg-mastery-options" role="group" aria-label="Choose an answer">
          {step.options.map((option, i) => <button key={option} type="button" className="eg-mastery-option"
            disabled={busy || triedOptions.has(option)} onClick={() => submit({ choice: i })}>
            <span aria-hidden="true">{LETTERS[i]}</span><span className="eg-mastery-option-text"><MathText text={option} /></span>
          </button>)}
        </div>}
        {step.type === 'number' && <>
          <label htmlFor="eg-mastery-number">Your answer</label>
          <div className="eg-mastery-number">
            <input id="eg-mastery-number" type="text" inputMode="decimal" autoComplete="off" maxLength={40} value={answer}
              disabled={busy} onChange={(event) => setAnswer(event.target.value)} />
            {step.unit && <span>{step.unit}</span>}
          </div>
          <button type="submit" className="eg-mastery-primary" disabled={busy || !answer.trim()}>{busy ? 'Checking…' : 'Check'}</button>
        </>}
        {!quick && <>
          <label htmlFor="eg-mastery-answer">Your answer</label>
          <textarea id="eg-mastery-answer" maxLength={3000} rows={3} value={answer} disabled={busy}
            onChange={(event) => setAnswer(event.target.value)} />
          {step.written && <p>Try writing this by hand and sending a photo of your work. You can also type it.</p>}
          <label className="eg-mastery-photo">
            Add a photo of your written work
            <input type="file" accept="image/jpeg,image/png,image/webp" disabled={busy || preparing}
              onChange={async (event) => {
                const file = event.target.files?.[0];
                event.target.value = '';
                if (!file) return;
                setError('');
                setPreparing(true);
                try {
                  if (!/^image\/(?:jpeg|png|webp)$/.test(file.type) || file.size > 20 * 1024 * 1024) throw new Error('Choose a JPG, PNG or WebP under 20 MB.');
                  const url = await preparePhoto(file);
                  if (!url || url.length > 8_000_000) throw new Error('The prepared photo is too large. Try a smaller image.');
                  setPhoto({ url, name: file.name });
                } catch (e) {
                  setError(e.message || 'Could not prepare the photo.');
                } finally {
                  setPreparing(false);
                }
              }} />
          </label>
          <small>Include just your work, not your face or personal details.</small>
          {photo && <div className="eg-mastery-attachment"><img src={photo.url} alt="Your written work" />
            <button type="button" disabled={busy} onClick={() => setPhoto(null)}>Remove photo</button></div>}
          <button type="submit" className="eg-mastery-primary" disabled={busy || preparing || (!answer.trim() && !photo)}>{busy ? 'Checking your work…' : 'Check my answer'}</button>
        </>}
      </form>}
        </div>
        </div>
      </section>
      {busy && <button type="button" onClick={async () => {
        cancel();
        setBusy(false);
        setPath(undefined);
        await run();
      }}>Stop</button>}
    </div>
    </PlainMathContext.Provider>
  );
}
