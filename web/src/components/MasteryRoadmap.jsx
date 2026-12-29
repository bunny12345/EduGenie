import React, { useEffect, useRef, useState } from 'react';
import MathText from './MathText';

export function masteryStops(path) {
  const { concepts, session, completed, mastered, orchardCredited } = path;
  const done = mastered ? concepts.length : Math.min(session?.conceptsDone ?? completed, concepts.length);
  const current = mastered ? 'orchard' : session?.phase === 'review' ? 'review'
    : session?.phase === 'final' || path.final ? 'challenge' : `concept-${session?.conceptIndex ?? completed}`;
  const stops = concepts.map((title, index) => {
    const id = `concept-${index}`;
    return { id, title, caption: `House ${index + 1}`, kind: 'house', index,
      state: id === current ? 'current' : index < done ? 'done' : 'locked',
      lesson: path.completedLessons?.[index] };
  });
  stops.push({ id: 'challenge', title: session ? 'Mixed challenge' : 'Final challenge', caption: 'Checkpoint', kind: 'flag',
    state: current === 'challenge' ? 'current' : current === 'review' || mastered ? 'done' : 'locked' });
  if (session) stops.push({ id: 'review', title: 'Next-day review', caption: 'Checkpoint', kind: 'flag',
    state: current === 'review' ? 'current' : mastered ? 'done' : 'locked', waiting: session.waiting });
  stops.push({ id: 'orchard', title: 'Orchard finish', caption: 'Finish line', kind: 'tree',
    state: orchardCredited ? 'done' : mastered ? 'current' : 'locked', credited: orchardCredited });
  return { stops, current, done };
}

export function RoadmapLandmark({ kind, credited }) {
  return <svg className="eg-roadmap-art" viewBox="0 0 112 84" aria-hidden="true" focusable="false">
    <ellipse cx="56" cy="76" rx="44" ry="6" fill="#111a3f" opacity=".6" />
    {kind === 'house' ? <>
      <path d="M22 71h68l-5 5H27z" fill="#9ebddd" />
      <path d="M30 39h51v32H30z" fill="var(--roadmap-wall)" />
      <path d="M80 40l9 4v23l-9 4z" fill="var(--roadmap-side)" />
      <path d="M67 17h10v17H67z" fill="var(--roadmap-side)" />
      <path d="M21 43l34-31 36 31z" fill="var(--roadmap-roof)" />
      <path d="M55 12l42 29-6 2z" fill="var(--roadmap-side)" />
      <path d="M28 40l27-25 29 25" fill="none" stroke="#fff" strokeOpacity=".28" strokeWidth="2" />
      <circle cx="55" cy="31" r="5" fill="#ffecaa" />
      <path d="M49 71V56a7 7 0 0 1 14 0v15" fill="#354069" />
      <circle cx="59" cy="63" r="1" fill="#ffecaa" />
      <path d="M35 50h9v10h-9zm34 0h8v10h-8z" fill="#fff1b8" />
      <path d="M39.5 50v10M73 50v10" stroke="var(--roadmap-side)" />
      <path d="M15 73c-3-6 3-9 6-5 3-4 8 0 6 5zm69 0c-2-7 5-12 9-6 5-3 9 2 7 6z" fill="#72d4ad" />
    </> : kind === 'tree' ? <>
      <path d="M46 75c6-5 7-14 6-27h8c-2 12 1 22 6 27z" fill="#bd8262" />
      <path d="M55 59l-11-14m13 10 13-13" fill="none" stroke="#bd8262" strokeWidth="4" />
      <path d="M26 50c-12-9-5-25 7-25 1-14 17-20 27-13 11-5 25 3 25 14 17 3 19 22 6 28-8 9-24 7-33 3-11 7-25 3-32-7z" fill="#318f75" />
      <path d="M24 39c-1-7 6-13 14-12 2-11 17-15 24-8 8-5 18 0 19 9 7 0 12 6 12 12-7 8-19 8-31 4-9 6-29 5-38-5z" fill="#58b996" />
      <path d="M38 26c5-6 12-9 19-5" fill="none" stroke="#acf1b2" strokeLinecap="round" strokeWidth="3" />
      {credited && [[35, 40], [56, 29], [74, 44], [59, 51], [84, 33]].map(([x, y]) => <g key={x}>
        <circle cx={x} cy={y} r="4.5" fill="#ffc465" />
        <path d={`M${x} ${y - 4}q1-4 5-4q-1 4-5 4`} fill="#d6ffab" />
      </g>)}
      <path d="M28 75q5-8 10 0m40 0q5-10 10 0" fill="#72d4ad" />
    </> : <>
      <path d="M31 70h49l9 5H22z" fill="#9ebddd" />
      <path d="M35 67h41v4H35z" fill="#b6a4ee" />
      <path d="M47 65V20" stroke="#c8d5ed" strokeWidth="4" strokeLinecap="round" />
      <circle cx="47" cy="17" r="4" fill="#ffd487" />
      <path d="M50 22c15-7 23 7 39 0l-8 10 8 9c-16 7-24-7-39 0z" fill="#bca7fc" />
      <path d="M63 25l2 5 5 1-4 3 1 5-4-3-4 2 1-5-4-3 5-1z" fill="#fff2c9" />
    </>}
  </svg>;
}

export default function MasteryRoadmap({ route, selected, onSelect, roomId }) {
  const { stops, current, done } = route;
  const track = useRef(null);
  const [edges, setEdges] = useState({ start: true, end: true });
  useEffect(() => {
    const viewport = track.current;
    const stop = viewport.querySelector('[aria-current="step"]')?.closest('li');
    if (stop) viewport.scrollLeft = stop.offsetLeft - (viewport.clientWidth - stop.offsetWidth) / 2;
    const update = () => {
      const { scrollLeft, scrollWidth, clientWidth } = viewport;
      const start = scrollLeft <= 1;
      const end = scrollLeft + clientWidth >= scrollWidth - 1;
      setEdges((previous) => previous.start === start && previous.end === end ? previous : { start, end });
    };
    update();
    viewport.addEventListener('scroll', update, { passive: true });
    window.addEventListener('resize', update);
    return () => {
      viewport.removeEventListener('scroll', update);
      window.removeEventListener('resize', update);
    };
  }, [current, stops.length]);

  const move = (direction) => track.current.scrollBy({ left: direction * Math.max(160, track.current.clientWidth * .8),
    behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });

  return <nav className="eg-roadmap" aria-label="Unit roadmap">
    <div className="eg-roadmap-head">
      <div><small>CONCEPT TRAIL</small><h5>Your Unit roadmap</h5>
        <p>Visit each house, then follow the road to the Orchard.</p></div>
      <div className="eg-roadmap-controls">
        <span>{done}/{stops.filter(({ kind }) => kind === 'house').length} houses</span>
        <button type="button" onClick={() => move(-1)} disabled={edges.start} aria-label="Show earlier stops">←</button>
        <button type="button" onClick={() => move(1)} disabled={edges.end} aria-label="Show later stops">→</button>
      </div>
    </div>
    <div className="eg-roadmap-viewport" ref={track}>
      <ol className="eg-roadmap-track">
        {stops.map((stop) => {
          const here = stop.id === current;
          const available = here || (stop.state === 'done' && !!stop.lesson);
          const status = stop.credited ? 'Credit earned' : stop.waiting ? 'Review locked' : here
            ? (stop.kind === 'tree' ? 'Credit pending' : 'You are here') : stop.state === 'done' ? 'Complete' : 'Locked';
          return <li key={stop.id} className={`eg-roadmap-stop is-${stop.state}`}>
            <button type="button" className="eg-roadmap-stop-button" disabled={!available}
              aria-current={here ? 'step' : undefined} aria-controls={available ? roomId : undefined}
              aria-expanded={available ? selected === stop.id : undefined}
              onClick={() => onSelect(stop.id)}>
              <RoadmapLandmark kind={stop.kind} credited={stop.credited} />
              <span className="eg-roadmap-pin" aria-hidden="true">{stop.state === 'done' ? '✓' : here ? '●' : '·'}</span>
              <span className="eg-roadmap-label">
                <span className="eg-roadmap-caption">{stop.caption}</span>
                <strong><MathText text={stop.title} /></strong>
                <span className="eg-roadmap-status">{status}</span>
              </span>
            </button>
          </li>;
        })}
      </ol>
    </div>
  </nav>;
}
