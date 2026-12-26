import React, { useCallback, useEffect, useRef, useState } from 'react';
import { unitMasteryPath } from '../api';
import MasteryVisual from './MasteryVisual';
import MasteryQuestionBank from './MasteryQuestionBank';
import CircleAnglePilot from './CircleAnglePilot';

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

export default function UnitMasteryPath({ unit, preparePhoto, onAskSam, onOrchardCredit }) {
  const [path, setPath] = useState();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [answer, setAnswer] = useState('');
  const [photo, setPhoto] = useState(null);
  const [preparing, setPreparing] = useState(false);
  const [checkPosition, setCheckPosition] = useState(null);
  const [bankStalled, setBankStalled] = useState(false);
  const [bankRetry, setBankRetry] = useState(0);
  const creditNotified = useRef(false);
  const request = useRef(null);

  const run = useCallback(async (action, open = false) => {
    if (request.current) return;
    const controller = new AbortController();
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
  }, [unit.id]);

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
  return (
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
      {path?.mastered && <div className="eg-mastery-card" role="status">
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
      {earlier.length > 0 && <details className="eg-mastery-card">
        <summary>Earlier attempts</summary>
        {earlier.map((turn, i) => <div key={i} className="eg-mastery-turn">
          {turn.answered && <p><strong>You:</strong> {turn.answered}</p>}
          <p><strong>Sam:</strong> {turn.feedback}</p>
        </div>)}
      </details>}
      {result && <div className={`eg-mastery-card eg-mastery-result is-${result.outcome === 'pass' ? 'pass' : 'retry'}`} role="status">
        <strong>{result.outcome === 'pass' ? '✓ Check passed' : result.outcome === 'retry' ? 'Not quite — try again' : 'Sam'}</strong>
        <p>{result.feedback}</p>
        {result.outcome === 'redirect' && <button type="button" onClick={onAskSam}>Switch to Ask Sam</button>}
      </div>}
      {step && (session ? session.teach : !path.final) && <section className="eg-mastery-card eg-mastery-learn">
        <small className="eg-mastery-chip">LEARN · {session ? session.conceptIndex + 1 : path.completed + 1} OF {path.concepts.length}</small>
        <h5>{step.title}</h5>
        <p className={step.points ? 'eg-mastery-teach' : undefined}>{step.teach}</p>
        {step.points?.length > 0 && <ul className="eg-mastery-points">
          {step.points.map((point) => <li key={point}>{point}</li>)}
        </ul>}
        {step.example && <div className="eg-mastery-example">
          <strong>{step.points ? 'Example' : 'Worked example'}</strong>
          <p>{step.example}</p>
        </div>}
        {step.visual && <MasteryVisual key={`${path.version}:${path.completed}`} visual={step.visual} />}
        {step.diagrams?.length > 0 && <section className="eg-mastery-diagrams" aria-label="Reviewed Unit diagrams">
          <strong>From your Unit</strong>
          {step.diagrams.map((diagram) => <figure key={diagram.id}>
            <img src={diagram.imageDataUrl} alt={diagram.description || `Unit diagram from page ${diagram.pageNumber}`} />
            <figcaption>{diagram.description || `Page ${diagram.pageNumber}`}</figcaption>
          </figure>)}
        </section>}
        {step.circleAngle && <CircleAnglePilot key={`${path.version}:${path.completed}:circle`} centralAngle={step.circleAngle.centralAngle} />}
        {session && path.questionBank && <MasteryQuestionBank key={`${path.version}:${session.key}`} unitId={unit.id} bank={path.questionBank}
          stalled={bankStalled} onCheckAgain={() => setBankRetry((value) => value + 1)} />}
        {!showCheck && <button type="button" className="eg-mastery-primary"
          onClick={() => setCheckPosition(key)}>{step.points ? 'Quick check →' : 'Try the check'}</button>}
      </section>}
      {step && showCheck && <form className="eg-mastery-card eg-mastery-check" onSubmit={(event) => {
        event.preventDefault();
        if (step.type === 'choice') return;
        if (step.type === 'number') {
          if (answer.trim()) submit({ answer });
        } else if (answer.trim() || photo) {
          submit({ answer, imageDataUrl: photo?.url });
        }
      }}>
        <small className="eg-mastery-chip">{questionLabel}</small>
        {(path.final || (session && !session.teach)) && <h5>{session?.phase === 'concept' ? path.concepts[session.conceptIndex] : step.title}</h5>}
        {session?.recovery && <p>Try this simpler example, then return to the original check.</p>}
        {step.kind && <strong className="eg-mastery-kind">{step.kind === 'scenario' ? 'Scenario practice' : 'Textbook-based practice'}</strong>}
        <p className="eg-mastery-question">{step.question}</p>
        {step.source && <small>Unit reference: {step.source}</small>}
        {step.type === 'choice' && <div className="eg-mastery-options" role="group" aria-label="Choose an answer">
          {step.options.map((option, i) => <button key={option} type="button" className="eg-mastery-option"
            disabled={busy || triedOptions.has(option)} onClick={() => submit({ choice: i })}>
            <span aria-hidden="true">{LETTERS[i]}</span>{option}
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
      {busy && <button type="button" onClick={async () => {
        cancel();
        setBusy(false);
        setPath(undefined);
        await run();
      }}>Stop</button>}
    </div>
  );
}
