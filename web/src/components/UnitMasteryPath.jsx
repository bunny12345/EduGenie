import React, { useCallback, useEffect, useRef, useState } from 'react';
import { unitMasteryPath } from '../api';

export default function UnitMasteryPath({ unit, preparePhoto, onAskSam, onOrchardCredit }) {
  const [path, setPath] = useState();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [answer, setAnswer] = useState('');
  const [photo, setPhoto] = useState(null);
  const [preparing, setPreparing] = useState(false);
  const [checkPosition, setCheckPosition] = useState(null);
  const creditNotified = useRef(false);
  const request = useRef(null);

  const run = useCallback(async (action) => {
    if (request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setError('');
    if (action) setBusy(true);
    try {
      const { path: next } = await unitMasteryPath(unit.id, controller.signal, action);
      if (controller.signal.aborted) return;
      setPath(next);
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
    run();
    return cancel;
  }, [run, cancel]);

  useEffect(() => {
    if (!path?.orchardCredited || creditNotified.current) return;
    creditNotified.current = true;
    onOrchardCredit?.();
  }, [path?.orchardCredited, onOrchardCredit]);

  const result = path?.turns?.at(-1);
  const showCheck = path?.final || path?.completed === checkPosition ||
    (result?.step === path?.completed && result?.outcome !== 'pass');
  const earlier = path?.turns?.slice(0, -1) || [];
  return (
    <div className="eg-mastery" aria-label="Mastery Path">
      <header className="eg-mastery-banner">
        <small>GUIDED LEARNING WITH SAM</small>
        <h4>Mastery Path</h4>
        <p>Build your skills in {unit.title}, one check at a time.</p>
        {path && <div className="eg-mastery-progress">
          <label htmlFor="eg-mastery-progress">{path.completed} of {path.total} checks passed</label>
          <progress id="eg-mastery-progress" value={path.completed} max={path.total} />
        </div>}
      </header>
      {error && <p role="alert" className="eg-mastery-error">{error}</p>}
      {path === undefined && error && <button type="button" onClick={() => run()}>Refresh progress</button>}
      {path === null && <div className="eg-mastery-card">
        <h5>From first steps to a final challenge</h5>
        <p>Learn a small idea, study a worked example, then try it yourself. Each passed check unlocks the next step.</p>
        <button type="button" disabled={busy} onClick={() => run({ action: 'start' })}>{busy ? 'Preparing your path…' : 'Start Mastery Path'}</button>
      </div>}
      {path?.mastered && <div className="eg-mastery-card" role="status">
        <h5>🏅 Unit Mastered</h5>
        <p>You passed all concept checks and the final challenge for {unit.title}.</p>
        {path.orchardCredited ? <p>This Unit’s Orchard roots grew.</p> : <button type="button" onClick={() => run()}>Sync Orchard growth</button>}
      </div>}
      {earlier.length > 0 && <details className="eg-mastery-card">
        <summary>Earlier attempts</summary>
        {earlier.map((turn, i) => <div key={i} className="eg-mastery-turn">
          {turn.answered && <p><strong>You:</strong> {turn.answered}</p>}
          <p><strong>Sam:</strong> {turn.feedback}</p>
        </div>)}
      </details>}
      {result && <div className="eg-mastery-card" role="status">
        <strong>{result.outcome === 'pass' ? 'Check passed' : 'Sam'}</strong>
        <p>{result.feedback}</p>
        {result.outcome === 'redirect' && <button type="button" onClick={onAskSam}>Switch to Ask Sam</button>}
      </div>}
      {path?.step && !path.final && <section className="eg-mastery-card">
        <small>LEARN · CONCEPT {path.completed + 1} OF {path.concepts.length}</small>
        <h5>{path.step.title}</h5>
        <p>{path.step.teach}</p>
        {path.step.example && <><strong>Worked example</strong><p>{path.step.example}</p></>}
        {!showCheck && <button type="button" onClick={() => setCheckPosition(path.completed)}>Try the check</button>}
      </section>}
      {path?.step && showCheck && <form className="eg-mastery-card" onSubmit={(event) => {
        event.preventDefault();
        if (!busy && !preparing && (answer.trim() || photo)) {
          run({ action: 'answer', version: path.version, answer, imageDataUrl: photo?.url });
        }
      }}>
        <small>{path.final ? `FINAL CHALLENGE · ${path.completed - path.concepts.length + 1} OF 2` : 'YOUR TURN'}</small>
        {path.final && <h5>{path.step.title}</h5>}
        {path.step.kind && <strong>{path.step.kind === 'scenario' ? 'Scenario practice' : 'Textbook-based practice'}</strong>}
        <p className="eg-mastery-question">{path.step.question}</p>
        {path.step.source && <small>Unit reference: {path.step.source}</small>}
        <label htmlFor="eg-mastery-answer">Your answer</label>
        <textarea id="eg-mastery-answer" maxLength={3000} rows={3} value={answer} disabled={busy}
          onChange={(event) => setAnswer(event.target.value)} />
        {path.step.written && <p>Try writing this by hand and sending a photo of your work. You can also type it.</p>}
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
        <button type="submit" disabled={busy || preparing || (!answer.trim() && !photo)}>{busy ? 'Checking your work…' : 'Check my answer'}</button>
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
