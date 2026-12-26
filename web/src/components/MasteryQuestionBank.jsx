import React, { useEffect, useRef, useState } from 'react';
import { unitMasteryPath } from '../api';

const marksLabel = (marks) => `${marks} ${marks === 1 ? 'mark' : 'marks'}`;

function BankQuestion({ unitId, item }) {
  const [revealed, setRevealed] = useState(0);
  const [everything, setEverything] = useState(false);
  const [story, setStory] = useState({ status: 'idle' });
  const request = useRef(null);
  useEffect(() => () => request.current?.abort(), []);

  const steps = item.steps || [];
  const started = everything || revealed > 0;
  const shown = everything ? steps.length : revealed;
  const finished = everything || (revealed > 0 && revealed >= steps.length);

  async function loadStory() {
    if (story.status === 'loading') return;
    if (story.data) {
      setStory({ status: 'ready', data: story.data });
      return;
    }
    const controller = new AbortController();
    request.current = controller;
    setStory({ status: 'loading' });
    try {
      const response = await unitMasteryPath(unitId, controller.signal, { action: 'story', itemId: item.id });
      if (!controller.signal.aborted) setStory({ status: 'ready', data: response.story });
    } catch (error) {
      if (!controller.signal.aborted) setStory({ status: 'error', error: error.message || 'Sam could not write this story yet. Try again.' });
    }
  }

  return <article className="eg-mastery-bank-item">
    <div className="eg-mastery-bank-head">
      <p className="eg-mastery-bank-question">{item.question}</p>
      {item.marks != null && <span className="eg-mastery-bank-marks">{marksLabel(item.marks)}</span>}
    </div>
    {item.diagrams?.map((diagram) => <figure className="eg-mastery-diagram" key={diagram.id}>
      <img src={diagram.imageDataUrl} alt={diagram.description || `Question diagram from page ${diagram.pageNumber}`} />
      <figcaption>{diagram.description || `Question diagram · page ${diagram.pageNumber}`}</figcaption>
    </figure>)}
    {!started && <div className="eg-mastery-bank-actions">
      <button type="button" onClick={() => setRevealed(1)}>Show me how</button>
      <button type="button" onClick={() => setEverything(true)}>Show everything</button>
    </div>}
    {shown > 0 && <ol className="eg-mastery-bank-steps" aria-label="Steps to answer">
      {steps.slice(0, shown).map((step, index) => <li key={index}><small>Step {index + 1} of {steps.length}</small><p>{step}</p></li>)}
    </ol>}
    {started && !finished && <button type="button" className="eg-mastery-bank-next" onClick={() => setRevealed((value) => value + 1)}>Next step</button>}
    {finished && <div className="eg-mastery-bank-answer">
      <strong>Exam-ready answer</strong>
      <p>{item.answer}</p>
      {item.remember && <>
        <strong>Remember it</strong>
        <p>{item.remember}</p>
      </>}
      {item.keywords?.length > 0 && <ul className="eg-mastery-bank-keywords" aria-label="Keywords to include">
        {item.keywords.map((word) => <li key={word}>{word}</li>)}
      </ul>}
    </div>}
    {story.status === 'loading' && <p role="status" className="eg-mastery-bank-note">Sam is writing your story…</p>}
    {story.status === 'error' && <p role="alert" className="eg-mastery-error">{story.error}</p>}
    {story.status === 'ready' && story.data && <section className="eg-mastery-bank-story" aria-label="Story">
      <strong>{story.data.title}</strong>
      {story.data.paragraphs.map((paragraph, index) => <p key={index}>{paragraph}</p>)}
      <p className="eg-mastery-bank-takeaway"><strong>Remember:</strong> {story.data.takeaway}</p>
      <button type="button" onClick={() => setStory({ status: 'idle', data: story.data })}>Hide story</button>
    </section>}
    {story.status !== 'loading' && story.status !== 'ready' && <button type="button" className="eg-mastery-bank-story-button" onClick={loadStory}>
      {story.status === 'error' ? 'Try the story again' : 'Teach me as a story'}</button>}
  </article>;
}

export default function MasteryQuestionBank({ unitId, bank, stalled, onCheckAgain }) {
  return <section className="eg-mastery-bank" aria-label="Exam questions for this concept">
    <h6 className="eg-mastery-bank-title">Questions you may get on this concept</h6>
    {bank.status === 'preparing' && (stalled
      ? <p className="eg-mastery-bank-note">These questions are taking a little longer than usual. <button type="button" onClick={onCheckAgain}>Check again</button></p>
      : <div role="status"><p className="eg-mastery-bank-note">{bank.message || 'Sam is preparing exam questions for this concept…'}</p>
        <progress aria-label="Preparing exam questions" /></div>)}
    {bank.status === 'withheld' && <p role="status" className="eg-mastery-bank-note">{bank.message}</p>}
    {bank.status === 'ready' && bank.items.map((item) => <BankQuestion key={item.id} unitId={unitId} item={item} />)}
  </section>;
}
