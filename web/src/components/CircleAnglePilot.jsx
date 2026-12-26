import React, { useEffect, useState } from 'react';

const STEPS = [
  'A and B are on the circle. O is the centre, and P is on the other arc.',
  'The highlighted arc AB is subtended by the angle at the centre.',
  'The angle APB at the circumference subtends the same highlighted arc.',
  'The angle at the circumference is half the angle at the centre.',
];

export default function CircleAnglePilot({ centralAngle }) {
  const [step, setStep] = useState(0);
  const [playing, setPlaying] = useState(false);

  useEffect(() => {
    if (!playing) return undefined;
    const timer = setTimeout(() => {
      if (step < STEPS.length - 1) setStep(step + 1);
      if (step >= STEPS.length - 2) setPlaying(false);
    }, 2500);
    return () => clearTimeout(timer);
  }, [playing, step]);

  if (!Number.isInteger(centralAngle) || centralAngle < 40 || centralAngle > 320 || centralAngle % 10 !== 0) return null;

  const angle = centralAngle;
  const x = 160;
  const y = 140;
  const r = 90;
  const half = angle * Math.PI / 360;
  const a = { x: x + r * Math.sin(half), y: y + r * Math.cos(half) };
  const b = { x: x - r * Math.sin(half), y: y + r * Math.cos(half) };
  const p = { x, y: y - r };
  const along = (from, to, distance) => {
    const length = Math.hypot(to.x - from.x, to.y - from.y);
    return { x: from.x + (to.x - from.x) * distance / length, y: from.y + (to.y - from.y) * distance / length };
  };
  const ca = along({ x, y }, a, 24);
  const cb = along({ x, y }, b, 24);
  const pa = along(p, a, 24);
  const pb = along(p, b, 24);
  const large = angle > 180 ? 1 : 0;
  const showCentral = step >= 1;
  const showInscribed = step >= 2;

  return <figure className="eg-mastery-visual eg-circle-pilot">
    <figcaption>Circle angles: an interactive example</figcaption>
    <p>This is a new example, not a copy of the question’s diagram.</p>
    <svg viewBox="0 0 320 250" role="img" className="eg-circle-pilot-drawing"
      aria-label={`Circle with centre O, points A and B on the highlighted arc, and point P on the other arc. Central angle ${angle} degrees.`}>
      <circle cx={x} cy={y} r={r} fill="none" stroke="#ddd8ff" strokeWidth="2" />
      {showCentral && <>
        <path d={`M ${a.x} ${a.y} A ${r} ${r} 0 ${large} 1 ${b.x} ${b.y}`} fill="none" stroke="#ffca78" strokeWidth="5" />
        <line x1={x} y1={y} x2={a.x} y2={a.y} stroke="#ffca78" strokeWidth="2" />
        <line x1={x} y1={y} x2={b.x} y2={b.y} stroke="#ffca78" strokeWidth="2" />
        <path d={`M ${x} ${y} L ${ca.x} ${ca.y} A 24 24 0 ${large} 1 ${cb.x} ${cb.y} Z`} fill="#ffca78" fillOpacity=".35" />
      </>}
      {showInscribed && <>
        <line x1={p.x} y1={p.y} x2={a.x} y2={a.y} stroke="#83e5ba" strokeWidth="2" />
        <line x1={p.x} y1={p.y} x2={b.x} y2={b.y} stroke="#83e5ba" strokeWidth="2" />
        <path d={`M ${p.x} ${p.y} L ${pa.x} ${pa.y} A 24 24 0 0 1 ${pb.x} ${pb.y} Z`} fill="#83e5ba" fillOpacity=".55" />
      </>}
      {[['A', a, 10, 4], ['B', b, -17, 4], ['P', p, -4, -10], ['O', { x, y }, 7, -7]].map(([label, point, dx, dy]) =>
        <g key={label}><circle cx={point.x} cy={point.y} r="3" fill="white" />
          <text x={point.x + dx} y={point.y + dy} fill="white" fontSize="14">{label}</text></g>)}
    </svg>
    <p role="status">Step {step + 1} of {STEPS.length}: {STEPS[step]}</p>
    {showCentral && <p>Centre ∠AOB = {angle}°{showInscribed && ` · Circumference ∠APB = ${angle / 2}°`}</p>}
    {step === 3 && <p><strong>{angle}° ÷ 2 = {angle / 2}°</strong></p>}
    <div className="eg-circle-pilot-controls">
      <button type="button" onClick={() => {
        if (step === STEPS.length - 1 && !playing) setStep(0);
        setPlaying(!playing);
      }}>{playing ? 'Pause' : step === STEPS.length - 1 ? 'Replay' : 'Play'}</button>
      <button type="button" disabled={step === 0} onClick={() => { setPlaying(false); setStep(step - 1); }}>Previous step</button>
      <button type="button" disabled={step === STEPS.length - 1} onClick={() => { setPlaying(false); setStep(step + 1); }}>Next step</button>
    </div>
  </figure>;
}
