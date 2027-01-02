import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import katex from 'katex';
import 'katex/dist/katex.min.css';
import { visualLessons, visualMediaUrl } from '../api';
import { useStudentPageData } from '../studentPageCache';
import './VisualLearning.css';
import QuickSamBubble from './QuickSamBubble';
import { BankQuestion } from './MasteryQuestionBank';

const SPEEDS = [0.75, 1, 1.25, 1.5];
const HIGHLIGHT = '#FF4FD8';
// Loading a new clip resets playbackRate to defaultPlaybackRate, so both carry the chosen speed.
const applySpeed = (element, speed) => {
  element.defaultPlaybackRate = speed;
  element.playbackRate = speed;
};
const SUBJECT_THEMES = [
  [/math/i, 'math', '📐'], [/phys/i, 'physics', '⚡'], [/chem/i, 'chemistry', '⚗️'], [/bio/i, 'biology', '🧬'],
  [/science/i, 'science', '🔬'], [/social|history|geo|civic|econ/i, 'social', '🌍'], [/english|hindi|malayalam|tamil|language/i, 'language', '📖'],
];
const SCENE_LABELS = { title: 'Intro', concept: 'Idea', sequence: 'Pattern', steps: 'Steps', graph: 'Graph', example: 'Worked example',
  quiz: 'Try it', summary: 'Recap', realworld: 'Real world', gain: 'Why it matters' };

export const subjectTheme = (subject) => {
  const match = SUBJECT_THEMES.find(([pattern]) => pattern.test(subject || ''));
  return { key: match?.[1] || 'general', icon: match?.[2] || '✨' };
};
export const formatDuration = (ms) => {
  const seconds = Math.max(0, Math.floor((ms || 0) / 1000));
  const minutes = Math.floor(seconds / 60);
  const prefix = minutes < 60 ? minutes : `${Math.floor(minutes / 60)}:${String(minutes % 60).padStart(2, '0')}`;
  return `${prefix}:${String(seconds % 60).padStart(2, '0')}`;
};

function Tex({ tex, block }) {
  const html = useMemo(() => {
    try { return katex.renderToString(tex, { displayMode: Boolean(block), throwOnError: false, strict: false }); }
    catch { return null; }
  }, [tex, block]);
  return html ? <span className="eg-vl-tex" dangerouslySetInnerHTML={{ __html: html }} /> : <span className="eg-vl-tex">{tex}</span>;
}

const shown = (item, t) => t >= (item.at || 0);
const numeric = (value) => (/^-?\d+(\.\d+)?$/.test(String(value).trim()) ? Number(value) : null);

function Visual({ item, className = '' }) {
  return (
    <div className={`eg-vl-item ${className}`}>
      {item.emoji ? <span className="eg-vl-emoji" aria-hidden="true">{item.emoji}</span> : null}
      <div className="eg-vl-item-body">
        {item.title ? <strong>{item.title}</strong> : null}
        {item.text ? <span>{item.text}</span> : null}
        {item.math ? <Tex tex={item.math} block /> : null}
      </div>
    </div>
  );
}

// The audio position is the only clock: seeking backwards also undraws later strokes.
function DiagramMark({ mark, t, reduced }) {
  const { shape, coords, text, at, ms } = mark;
  // "hi" windows are when the narration is naming this part.
  const lit = Boolean(mark.hi?.some(([start, end]) => t >= start && t < end));
  if (t < at || (mark.flash && !lit)) return null;
  const progress = reduced ? 1 : Math.min(1, (t - at) / ms);
  const [x, y, a, b, sweep] = coords;
  const color = lit ? HIGHLIGHT : mark.color;
  const pen = { fill: 'none', stroke: color, strokeWidth: lit ? 6 : 3, strokeLinejoin: 'round', strokeLinecap: 'round' };
  const trace = { ...pen, pathLength: 1, strokeDasharray: `${progress} 1` };
  if (mark.flash) return <polyline {...pen} className="eg-vl-lit" points={coords.join(' ')} />;
  if (lit && shape === 'label') {
    const width = text.length * 11 + 16;
    return (
      <g className="eg-vl-lit">
        <rect x={x - width / 2} y={y - 13} width={width} height="26" rx="8" fill={HIGHLIGHT} />
        <text x={x} y={y} fill="#fff" textAnchor="middle" dominantBaseline="central">{text}</text>
      </g>
    );
  }
  switch (shape) {
    case 'line': return <polyline {...trace} points={coords.join(' ')} />;
    case 'polygon': return <polygon {...trace} points={coords.join(' ')} fill={color} fillOpacity={progress * 0.16} />;
    case 'tip': return <polygon points={coords.join(' ')} fill={color} opacity={progress} />;
    case 'circle': return <circle {...trace} aria-label="Circle outline" cx={x} cy={y} r={a} />;
    case 'ellipse': return <ellipse {...trace} cx={x} cy={y} rx={a} ry={b} />;
    case 'dot': return <circle cx={x} cy={y} r={5 * progress} fill={color} />;
    case 'move': return <circle cx={x + (a - x) * progress} cy={y + (b - y) * progress} r="6" fill={color} />;
    case 'label': return (
      <text x={x} y={y} fill={color} opacity={progress} textAnchor="middle" dominantBaseline="central"
        stroke="#122537" strokeWidth="5" paintOrder="stroke" strokeLinejoin="round">{text}</text>
    );
    case 'wedge':
    case 'arc': {
      const point = (degrees) => {
        const angle = degrees * Math.PI / 180;
        return `${x + a * Math.cos(angle)} ${y + a * Math.sin(angle)}`;
      };
      const turn = sweep * progress;
      const arc = `A${a} ${a} 0 ${Math.abs(turn) > 180 ? 1 : 0} ${turn > 0 ? 1 : 0} ${point(b + turn)}`;
      return shape === 'wedge'
        ? <path d={`M${x} ${y} L${point(b)} ${arc} Z`} fill={color} fillOpacity="0.17" />
        : <path {...pen} aria-label="Arc" strokeWidth={lit ? 8 : 5} d={`M${point(b)} ${arc}`} />;
    }
    default: return null;
  }
}

function IllustratedScene({ scene, t, current }) {
  const reduced = useMemo(() => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches, []);
  const item = scene.items[current];
  return (
    <div className="eg-vl-illustration">
      <svg viewBox="0 0 400 300" role="img" aria-label={scene.heading}>
        {scene.diagram.map((mark, index) => <DiagramMark key={index} mark={mark} t={t} reduced={reduced} />)}
      </svg>
      <div className="eg-vl-explanation">
        {item ? (
          <>
            <div className="eg-vl-step" aria-hidden="true">
              {scene.items.map((_, i) => <i key={i} className={i <= current ? 'is-on' : ''} />)}
              <span>{current + 1} / {scene.items.length}</span>
            </div>
            <Visual key={current} item={item} className={`is-on is-current ${scene.type === 'example' && current === scene.items.length - 1 ? 'is-answer' : ''}`} />
          </>
        ) : null}
      </div>
    </div>
  );
}

function SequenceScene({ scene, t }) {
  const visible = scene.items.filter((item) => shown(item, t));
  return (
    <div className="eg-vl-sequence">
      {scene.items.map((item, index) => {
        const value = item.text || item.title;
        const previous = scene.items[index - 1];
        const gap = previous && numeric(value) !== null && numeric(previous.text || previous.title) !== null
          ? numeric(value) - numeric(previous.text || previous.title) : null;
        const on = shown(item, t);
        return (
          <React.Fragment key={index}>
            {index > 0 ? (
              <span className={`eg-vl-gap ${on ? 'is-on' : ''}`} aria-hidden={!on}>
                {gap !== null ? `${gap >= 0 ? '+' : '−'}${Math.abs(gap)}` : '→'}
              </span>
            ) : null}
            <span className={`eg-vl-term ${on ? 'is-on' : ''} ${on && visible[visible.length - 1] === item ? 'is-current' : ''}`}>
              {item.math ? <Tex tex={item.math} /> : value}
              <small>{index + 1}</small>
            </span>
          </React.Fragment>
        );
      })}
    </div>
  );
}

function GraphScene({ scene, t, duration }) {
  const points = scene.points || [];
  const xs = points.map((p) => p.x);
  const ys = points.map((p) => p.y);
  const [minX, maxX] = [Math.min(0, ...xs), Math.max(...xs, 1)];
  const [minY, maxY] = [Math.min(0, ...ys), Math.max(...ys, 1)];
  const sx = (x) => 50 + ((x - minX) / (maxX - minX || 1)) * 520;
  const sy = (y) => 290 - ((y - minY) / (maxY - minY || 1)) * 250;
  const start = scene.items[0]?.at || 0;
  const count = points.filter((_, index) => t >= start + ((duration - start) * 0.7 * index) / Math.max(points.length, 1)).length;
  const path = points.slice(0, count).map((p, index) => `${index ? 'L' : 'M'}${sx(p.x)},${sy(p.y)}`).join(' ');
  return (
    <div className="eg-vl-graph">
      <svg viewBox="0 0 600 320" role="img" aria-label={scene.heading}>
        <line x1="50" y1={sy(0)} x2="585" y2={sy(0)} className="eg-vl-axis" />
        <line x1={sx(0)} y1="290" x2={sx(0)} y2="20" className="eg-vl-axis" />
        <text x="587" y={sy(0) - 5}>x</text>
        <text x={sx(0) - 14} y="20">y</text>
        {points.map((p, index) => (
          <g key={index} className={index < count ? 'is-on' : ''}>
            <line x1={sx(p.x)} y1={sy(0)} x2={sx(p.x)} y2={sy(p.y)} className="eg-vl-drop" />
            <text x={sx(p.x)} y="308" textAnchor="middle">{p.x}</text>
          </g>
        ))}
        {path ? <path d={path} className="eg-vl-line" /> : null}
        {points.slice(0, count).map((p, index) => (
          <g key={index} className="eg-vl-point">
            <circle cx={sx(p.x)} cy={sy(p.y)} r="7" />
            <text x={sx(p.x)} y={sy(p.y) - 14} textAnchor="middle">{p.y}</text>
          </g>
        ))}
      </svg>
      <div className="eg-vl-notes">
        {scene.items.filter((item) => shown(item, t)).map((item, index) => <Visual key={index} item={item} className="is-on" />)}
      </div>
    </div>
  );
}

function QuizScene({ scene, t }) {
  const revealed = scene.revealAt !== undefined && t >= scene.revealAt;
  const letters = ['A', 'B', 'C', 'D'];
  return (
    <div className="eg-vl-quiz">
      {!revealed ? <p className="eg-vl-think">⏸️ Pause and think — which one is right?</p> : null}
      <div className="eg-vl-options">
        {scene.items.map((item, index) => (
          <div key={index} className={`eg-vl-option ${shown(item, t) ? 'is-on' : ''} ${revealed ? (letters[index] === scene.answer ? 'is-right' : 'is-faded') : ''}`}>
            <span className="eg-vl-letter">{letters[index]}</span>
            <span>{item.math ? <Tex tex={item.math} /> : item.text || item.title}</span>
            {revealed && letters[index] === scene.answer ? <span className="eg-vl-tick" aria-label="Correct answer">✓</span> : null}
          </div>
        ))}
      </div>
    </div>
  );
}

export function SceneStage({ scene, t, duration }) {
  const items = scene.items || [];
  const lastOn = items.reduce((last, item, index) => (shown(item, t) ? index : last), -1);
  let body;
  if (scene.diagram?.length) body = <IllustratedScene scene={scene} t={t} current={lastOn} />;
  else if (scene.type === 'sequence') body = <SequenceScene scene={scene} t={t} />;
  else if (scene.type === 'graph') body = <GraphScene scene={scene} t={t} duration={duration} />;
  else if (scene.type === 'quiz') body = <QuizScene scene={scene} t={t} />;
  else if (scene.type === 'title') {
    body = (
      <div className="eg-vl-title-items">
        {items.map((item, index) => <Visual key={index} item={item} className={`eg-vl-tagline ${shown(item, t) ? 'is-on' : ''}`} />)}
      </div>
    );
  } else {
    const layout = ['steps', 'example', 'summary'].includes(scene.type) ? 'is-list' : 'is-grid';
    body = (
      <div className={`eg-vl-items ${layout} eg-vl-count-${items.length}`}>
        {items.map((item, index) => {
          const role = scene.type === 'example' && index === items.length - 1 ? 'is-answer'
            : scene.type === 'example' && index === 0 ? 'is-problem' : '';
          const prefix = scene.type === 'summary' ? { ...item, emoji: item.emoji || '✅' } : item;
          return <Visual key={index} item={prefix} className={`${shown(item, t) ? 'is-on' : ''} ${index === lastOn ? 'is-current' : ''} ${role}`} />;
        })}
      </div>
    );
  }
  return (
    <div className={`eg-vl-scene eg-vl-scene-${scene.type}`}>
      <div className="eg-vl-scene-head">
        <span className="eg-vl-chip">{SCENE_LABELS[scene.type] || 'Scene'}</span>
        <h2>{scene.heading}</h2>
      </div>
      {body}
      {scene.type === 'gain' && t >= duration - 2500 ? <p className="eg-vl-finale">🌱 You are building a useful way to think!</p> : null}
    </div>
  );
}

function ThinkCard({ pause, t }) {
  const [, end, question] = pause;
  return (
    <div className="eg-vl-thinkcard" role="status">
      <span className="eg-vl-countdown" aria-hidden="true">{Math.ceil((end - t) / 1000)}</span>
      <div><strong>🤔 Your turn — think!</strong><p>{question || 'Which one is right?'}</p></div>
    </div>
  );
}

function captionLine(words, t) {
  if (!words?.length) return null;
  let current = words.findIndex(([, start, end]) => t >= start && t < end + 120);
  if (current < 0) current = words.reduce((last, [, start], index) => (t >= start ? index : last), -1);
  if (current < 0) return null;
  const startIndex = Math.floor(current / 12) * 12;
  return words.slice(startIndex, startIndex + 12).map(([word], index) => (
    <span key={startIndex + index} className={startIndex + index <= current ? 'is-said' : ''}>{word} </span>
  ));
}

export function VisualPartsPlayer({ video, onProgress, onClose, title, subtitle, momentRef, onAskSam, questions }) {
  const scenes = video.scenes || [];
  const parts = video.parts?.length ? video.parts : [{ start: 0, end: scenes.length, title }];
  const [selected, setSelected] = useState(() => Math.max(0, parts.findIndex((part) => video.lastScene >= part.start && video.lastScene < part.end)));
  const speedState = useState(1);
  const part = parts[selected];
  const lastScene = video.lastScene >= part.start && video.lastScene < part.end ? video.lastScene - part.start : 0;
  const partVideo = { ...video, scenes: scenes.slice(part.start, part.end), lastScene };
  const partQuestions = questions ? {
    ...questions,
    groups: (questions.groups || []).filter((group) => group.scene >= part.start && group.scene < part.end)
      .map((group) => ({ ...group, scene: group.scene - part.start })),
  } : null;
  return (
    <>
      {parts.length > 1 ? (
        <div className="eg-vl-parts">
          <label htmlFor="eg-vl-part-select">Choose a video</label>
          <select id="eg-vl-part-select" value={selected} onChange={(event) => setSelected(Number(event.target.value))}>
            {parts.map((item, index) => <option key={item.start} value={index}>Part {index + 1}: {item.title} · {formatDuration(item.durationMs)}</option>)}
          </select>
          {selected < parts.length - 1 ? <button type="button" onClick={() => setSelected(selected + 1)}>Next part</button> : null}
        </div>
      ) : null}
      <VisualPlayer key={`${video.id}:${selected}`} video={partVideo} title={title} speedState={speedState}
        momentRef={momentRef} onAskSam={onAskSam} partStart={part.start} questions={partQuestions}
        subtitle={parts.length > 1 ? `${subtitle || ''} · Part ${selected + 1} of ${parts.length}` : subtitle}
        onClose={onClose} onNextPart={selected < parts.length - 1 ? () => setSelected(selected + 1) : undefined}
        onProgress={onProgress ? (scene, completed) => onProgress(scene + part.start, completed && selected === parts.length - 1) : undefined} />
    </>
  );
}

export function VisualPlayer({ video, onProgress, onClose, onNextPart, title, subtitle, speedState, momentRef, onAskSam, partStart = 0, questions }) {
  const scenes = useMemo(() => video.scenes || [], [video.scenes]);
  const [index, setIndex] = useState(() => Math.min(Math.max(video.lastScene || 0, 0), Math.max(scenes.length - 1, 0)));
  const [t, setT] = useState(0);
  const [playing, setPlaying] = useState(false);
  const ownSpeed = useState(1);
  const [speed, setSpeed] = speedState || ownSpeed;
  const [captions, setCaptions] = useState(true);
  const [finished, setFinished] = useState(false);
  const [audioError, setAudioError] = useState('');
  const [chapters, setChapters] = useState(false);
  const [practice, setPractice] = useState(-1);
  const practicePanel = useRef(null);
  const practiceTrigger = useRef(null);
  const audio = useRef(null);
  const frame = useRef(0);
  const wrap = useRef(null);
  const pendingSeek = useRef(0);
  const wantPlay = useRef(false);
  const scene = scenes[index];
  const duration = scene?.durationMs || 1;
  const offsets = useMemo(() => {
    const list = [0];
    scenes.forEach((item) => list.push(list[list.length - 1] + (item.durationMs || 0)));
    return list;
  }, [scenes]);
  const total = offsets[offsets.length - 1] || 1;
  const practiceBySceneIndex = useMemo(() => {
    const byScene = new Map();
    for (const group of questions?.groups || []) {
      if (!byScene.has(group.scene)) byScene.set(group.scene, []);
      byScene.get(group.scene).push(group);
    }
    return byScene;
  }, [questions]);
  const practiceCount = (questions?.groups || []).reduce((sum, group) => sum + group.items.length, 0);

  const tick = useCallback(() => {
    if (audio.current) setT(audio.current.currentTime * 1000);
    frame.current = requestAnimationFrame(tick);
  }, []);
  useEffect(() => {
    const element = audio.current;
    return () => {
      cancelAnimationFrame(frame.current);
      element?.pause();
    };
  }, []);

  useEffect(() => {
    const element = audio.current;
    if (!element || !scene) return;
    setAudioError('');
    element.src = visualMediaUrl(scene.audioUrl);
    applySpeed(element, speed);
    element.load();
    setT(pendingSeek.current);
    if (wantPlay.current) element.play().catch(() => setPlaying(false));
    onProgress?.(index, false);
    // Only a new scene reloads audio; speed changes apply directly below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [index, scene?.audioUrl]);

  useEffect(() => { if (audio.current) applySpeed(audio.current, speed); }, [speed]);

  const play = () => {
    if (!audio.current) return;
    if (finished) {
      setFinished(false);
      pendingSeek.current = 0;
      wantPlay.current = true;
      if (index === 0) { audio.current.currentTime = 0; audio.current.play().catch(() => setPlaying(false)); }
      else setIndex(0);
      return;
    }
    wantPlay.current = true;
    audio.current.play().catch(() => setPlaying(false));
  };
  const pause = () => { wantPlay.current = false; audio.current?.pause(); };
  useEffect(() => {
    if (!momentRef) return undefined;
    momentRef.current = () => {
      pause();
      if (document.fullscreenElement) document.exitFullscreen?.();
      return { scene: partStart + index, timeMs: Math.round((audio.current?.currentTime || 0) * 1000) };
    };
    return () => { momentRef.current = null; };
  });
  const goTo = (next, offset = 0) => {
    if (next < 0 || next >= scenes.length) return;
    setFinished(false);
    pendingSeek.current = offset;
    setT(offset);
    if (next === index && audio.current) audio.current.currentTime = offset / 1000;
    else setIndex(next);
  };
  const seekTotal = (event) => {
    const rect = event.currentTarget.getBoundingClientRect();
    const at = Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width)) * total;
    const target = at === total ? scenes.length - 1 : Math.max(0, offsets.findIndex((offset, i) => at >= offset && at < offsets[i + 1]));
    goTo(target, at - offsets[target]);
  };
  const onKey = (event) => {
    if (event.target.closest('button, input, select')) return;
    if (event.key === ' ' || event.key === 'k') { event.preventDefault(); playing ? pause() : play(); }
    if (event.key === 'ArrowRight') goTo(index + 1);
    if (event.key === 'ArrowLeft') goTo(index - 1);
  };
  const fullscreen = () => {
    if (document.fullscreenElement) document.exitFullscreen?.();
    else wrap.current?.requestFullscreen?.();
  };

  const togglePractice = (sceneIndex, trigger) => {
    if (practice === sceneIndex) {
      setPractice(-1);
      return;
    }
    pause();
    practiceTrigger.current = trigger;
    setPractice(sceneIndex);
  };

  useEffect(() => {
    if (practice >= 0) practicePanel.current?.focus();
  }, [practice]);

  if (!scene) return <p className="eg-loading">This video has no scenes yet.</p>;
  const scenePractice = practiceBySceneIndex.get(index);
  const elapsed = offsets[index] + Math.min(t, duration);
  const thinking = finished ? null : scene.pauses?.find(([start, end]) => t >= start && t < end);

  return (
    <div className="eg-vl-player" ref={wrap} tabIndex={-1} onKeyDown={onKey}>
      <div className="eg-vl-player-top">
        {onClose ? <button type="button" className="eg-vl-back" onClick={() => { pause(); onClose(); }}>← All videos</button> : null}
        <div className="eg-vl-player-title">
          <strong>{title}</strong>
          {subtitle ? <span>{subtitle}</span> : null}
        </div>
        <span className="eg-vl-scene-count">Scene {index + 1} / {scenes.length}</span>
      </div>
      <div className={`eg-vl-stage ${playing ? 'is-playing' : ''} ${scene.diagram?.length ? 'has-diagram' : ''}`} onClick={() => (playing ? pause() : play())}>
        <div className="eg-vl-board" key={index}>
          <SceneStage scene={scene} t={t} duration={duration} />
        </div>
        {thinking ? <ThinkCard pause={thinking} t={t} />
          : captions && t > 0 ? <p className="eg-vl-caption" aria-live="off">{captionLine(scene.words, t)}</p> : null}
        {!playing && !finished ? (
          <button type="button" className="eg-vl-bigplay" aria-label="Play video" onClick={(event) => { event.stopPropagation(); play(); }}>▶</button>
        ) : null}
        {finished ? (
          <div className="eg-vl-end" onClick={(event) => event.stopPropagation()}>
            <span aria-hidden="true">🎉</span>
            <h3>{onNextPart ? 'Part complete!' : 'Video complete!'}</h3>
            <p>{onNextPart ? 'Keep going with the next part of this Unit.' : 'Great focus. Try the Mastery Path for this Unit to practise what you just learned.'}</p>
            <div>
              {onNextPart ? <button type="button" onClick={onNextPart}>Continue to next part</button> : null}
              <button type="button" onClick={play}>↻ Watch again</button>
              {onClose ? <button type="button" className="is-ghost" onClick={onClose}>More videos</button> : null}
            </div>
          </div>
        ) : null}
        {audioError ? <p className="eg-vl-audio-error">{audioError}</p> : null}
      </div>
      <div className="eg-vl-controls">
        <div className="eg-vl-timeline" role="slider" tabIndex={0} aria-label="Video position" aria-valuemin={0} aria-valuemax={Math.round(total / 1000)}
          aria-valuenow={Math.round(elapsed / 1000)} onClick={seekTotal}
          onKeyDown={(event) => { if (event.key === 'ArrowRight') goTo(index + 1); if (event.key === 'ArrowLeft') goTo(index - 1); }}>
          {scenes.length > 48 ? (
            <span className="eg-vl-seg" style={{ flexGrow: 1 }}><i style={{ width: `${elapsed * 100 / total}%` }} /></span>
          ) : scenes.map((item, i) => (
            <span key={i} className={`eg-vl-seg ${i < index ? 'is-done' : ''}`} style={{ flexGrow: item.durationMs || 1 }} title={item.heading}>
              {i === index ? <i style={{ width: `${Math.min(100, (t / duration) * 100)}%` }} /> : null}
            </span>
          ))}
        </div>
        <div className="eg-vl-buttons">
          <button type="button" aria-label="Previous scene" onClick={() => goTo(index - 1)} disabled={index === 0}>⏮</button>
          <button type="button" className="eg-vl-play" aria-label={playing ? 'Pause' : 'Play'} onClick={() => (playing ? pause() : play())}>{playing ? '❚❚' : '▶'}</button>
          <button type="button" aria-label="Next scene" onClick={() => goTo(index + 1)} disabled={index === scenes.length - 1}>⏭</button>
          <span className="eg-vl-time">{formatDuration(elapsed)} / {formatDuration(total)}</span>
          <span className="eg-vl-spacer" />
          {onAskSam ? <button type="button" className="eg-vl-ask" onClick={onAskSam}>🙋 Ask Sam</button> : null}
          {scenePractice ? (
            <button type="button" className="eg-vl-practice-now" aria-expanded={practice === index}
              onClick={(event) => togglePractice(index, event.currentTarget)}>
              📝 Practise this concept
            </button>
          ) : null}
          <button type="button" aria-pressed={chapters} onClick={() => setChapters((open) => !open)}>
            ☰ Chapters{practiceCount ? <span className="eg-vl-chapter-badge" aria-label={`${practiceCount} exam questions`}>{practiceCount}</span> : null}
          </button>
          <button type="button" aria-pressed={captions} aria-label="Captions" onClick={() => setCaptions((on) => !on)}>CC</button>
          <select aria-label="Playback speed" value={speed} onChange={(event) => setSpeed(Number(event.target.value))}>
            {SPEEDS.map((value) => <option key={value} value={value}>{value}×</option>)}
          </select>
          <button type="button" aria-label="Full screen" onClick={fullscreen}>⛶</button>
        </div>
        {practiceCount > 0 ? (
          <section className="eg-vl-practice-index" aria-label="Practice questions">
            <h3>Practice questions <span>· {practiceCount} in this video</span></h3>
            <p>Choose a concept to see its Mastery Path questions and worked answers.</p>
            <div className="eg-vl-practice-links">
              {[...practiceBySceneIndex].map(([sceneIndex, groups]) => {
                const count = groups.reduce((sum, group) => sum + group.items.length, 0);
                return (
                  <button type="button" key={sceneIndex} aria-expanded={practice === sceneIndex}
                    onClick={(event) => togglePractice(sceneIndex, event.currentTarget)}>
                    {groups.map((group) => group.concept).join(' / ')}
                    <span>{count} {count === 1 ? 'question' : 'questions'}</span>
                  </button>
                );
              })}
            </div>
            {practiceBySceneIndex.has(practice) ? (
              <div className="eg-vl-practice" ref={practicePanel} tabIndex={-1}>
                {practiceBySceneIndex.get(practice).map((group, groupIndex) => (
                  <section key={groupIndex} aria-label={`Exam questions on ${group.concept}`}>
                    <header>
                      <small>From your Mastery Path question bank</small>
                      <strong>{group.concept}</strong>
                      <p>Try the question first, then reveal the steps.</p>
                    </header>
                    <div className="eg-mastery-bank">
                      {group.items.map((entry) => <BankQuestion key={entry.id} unitId={video.lessonId} item={entry} allowStory={false} />)}
                    </div>
                  </section>
                ))}
                <button type="button" className="eg-vl-practice-back" onClick={() => {
                  setPractice(-1);
                  practiceTrigger.current?.focus();
                  play();
                }}>▶ Back to the video</button>
              </div>
            ) : null}
          </section>
        ) : null}
        {chapters ? (
          <>
            {questions?.message ? <p className="eg-vl-practice-note" role="status">{questions.message}</p> : null}
            <ol className="eg-vl-chapters">
              {scenes.map((item, i) => {
                const count = practiceBySceneIndex.get(i)?.reduce((sum, group) => sum + group.items.length, 0) || 0;
                const expanded = practice === i;
                return (
                  <li key={i} className={count ? 'has-practice' : ''}>
                    <div className="eg-vl-chapter-row">
                      <button type="button" className={i === index ? 'is-active' : ''} onClick={() => goTo(i)}>
                        <span>{SCENE_LABELS[item.type]}</span>{item.heading}<em>{formatDuration(item.durationMs)}</em>
                      </button>
                      {count ? (
                        <button type="button" className="eg-vl-practice-chip" aria-expanded={expanded}
                          onClick={(event) => togglePractice(i, event.currentTarget)}>
                          📝 {count} {count === 1 ? 'question' : 'questions'} {expanded ? '▴' : '▾'}
                        </button>
                      ) : null}
                    </div>
                  </li>
                );
              })}
            </ol>
          </>
        ) : null}
      </div>
      <audio
        ref={audio}
        aria-label="Lesson narration"
        preload="auto"
        onPlay={() => { setPlaying(true); cancelAnimationFrame(frame.current); frame.current = requestAnimationFrame(tick); }}
        onPause={() => { setPlaying(false); cancelAnimationFrame(frame.current); }}
        onLoadedMetadata={() => {
          if (pendingSeek.current && audio.current) audio.current.currentTime = pendingSeek.current / 1000;
          pendingSeek.current = 0;
        }}
        onError={() => { if (scene.audioUrl) setAudioError('Narration could not load. Reopen the video to refresh it.'); }}
        onEnded={() => {
          cancelAnimationFrame(frame.current);
          if (index < scenes.length - 1) {
            wantPlay.current = true;
            pendingSeek.current = 0;
            setT(0);
            setIndex(index + 1);
          } else {
            setT(duration);
            wantPlay.current = false;
            setFinished(true);
            onProgress?.(index, true);
          }
        }}
      />
    </div>
  );
}

export default function VisualLearning({ sam }) {
  const momentRef = useRef(null);
  const [askCount, setAskCount] = useState(0);
  const [library, loadLibrary] = useStudentPageData('visual-lessons');
  const [error, setError] = useState('');
  const [subject, setSubject] = useState('All');
  const [open, setOpen] = useState(null);
  const [openError, setOpenError] = useState('');
  const [opening, setOpening] = useState('');
  const savedScene = useRef(-1);
  const [questions, setQuestions] = useState(null);
  const openLessonId = open?.lessonId;

  useEffect(() => {
    setQuestions(null);
    if (!openLessonId) return undefined;
    const controller = new AbortController();
    let timer = 0;
    let tries = 0;
    const load = () => {
      visualLessons(`${encodeURIComponent(openLessonId)}/questions`, undefined, controller.signal)
        .then((data) => {
          if (controller.signal.aborted) return;
          setQuestions({ groups: data.groups || [], message: data.message || '' });
          // A newly uploaded bank is sorted in the background; check back quietly.
          if (data.preparing && tries < 6) { tries += 1; timer = setTimeout(load, 20000); }
        })
        .catch(() => {});
    };
    load();
    return () => { controller.abort(); clearTimeout(timer); };
  }, [openLessonId]);

  const refresh = useCallback((force) => {
    setError('');
    return loadLibrary(() => visualLessons(), { force }).catch((e) => setError(e?.message || 'Unable to load Visual Learning.'));
  }, [loadLibrary]);
  useEffect(() => { refresh(true); }, [refresh]);

  const units = useMemo(() => [...(library?.units || [])].sort((a, b) =>
    Number(Boolean(b.video)) - Number(Boolean(a.video)) || a.subject.localeCompare(b.subject) || (a.orderIndex - b.orderIndex) || a.title.localeCompare(b.title)), [library]);
  const subjects = useMemo(() => ['All', ...new Set(units.map((unit) => unit.subject))], [units]);
  const visible = units.filter((unit) => subject === 'All' || unit.subject === subject);
  const ready = units.filter((unit) => unit.video).length;

  const openUnit = async (unit) => {
    if (!unit.video || opening) return;
    setOpening(unit.lessonId);
    setOpenError('');
    try {
      const data = await visualLessons(`${encodeURIComponent(unit.lessonId)}?multipart=1`);
      savedScene.current = data.video?.lastScene ?? -1;
      setOpen(data);
    } catch (e) {
      setOpenError(e?.message || 'Unable to open this video.');
    } finally {
      setOpening('');
    }
  };

  const onProgress = useCallback((scene, completed) => {
    if (!open) return;
    if (!completed && scene <= savedScene.current) return;
    savedScene.current = Math.max(savedScene.current, scene);
    visualLessons(`${encodeURIComponent(open.lessonId)}/progress`, { scene, completed })
      .then(() => { if (completed) refresh(true); })
      .catch(() => console.warn('Visual Learning progress could not be saved.'));
  }, [open, refresh]);

  const samBubble = sam?.studentId ? (
    <QuickSamBubble {...sam} openRequest={askCount}
      video={open ? { title: open.unitTitle, getMoment: () => {
        const moment = momentRef.current?.();
        return moment ? { lessonId: open.lessonId, ...moment } : null;
      } } : null} />
  ) : null;

  // Sam keeps the same position in both views so its chat survives moving between them.
  return (
    <div className="eg-vl">
      {open ? (
        <VisualPartsPlayer
          key={open.video.id}
          video={open.video}
          title={open.video.title || open.unitTitle}
          subtitle={`${open.subject} · ${open.className}`}
          onProgress={onProgress}
          momentRef={momentRef}
          questions={questions}
          onAskSam={samBubble ? () => setAskCount((count) => count + 1) : undefined}
          onClose={() => { setOpen(null); refresh(true); }}
        />
      ) : (
      <>
      <div className="eg-vl-hero">
        <img src="/assets/gifs/visual-learning.gif" alt="" aria-hidden="true" />
        <div>
          <h2>Watch it. See it. Get it.</h2>
          <p>Sam explains each Unit with animations, step-by-step working, a quick “Try it”, and where the idea is used in the real world.</p>
        </div>
        {units.length ? <span className="eg-vl-hero-count">{ready} of {units.length} Units ready</span> : null}
      </div>
      {error ? <p className="eg-loading">{error}</p> : null}
      {openError ? <p className="eg-loading">{openError}</p> : null}
      {subjects.length > 2 ? (
        <div className="eg-vl-filters" role="tablist" aria-label="Filter by subject">
          {subjects.map((name) => (
            <button key={name} type="button" role="tab" aria-selected={subject === name} className={subject === name ? 'is-active' : ''} onClick={() => setSubject(name)}>
              {name === 'All' ? 'All subjects' : `${subjectTheme(name).icon} ${name}`}
            </button>
          ))}
        </div>
      ) : null}
      <div className="eg-vl-grid">
        {visible.map((unit) => {
          const theme = subjectTheme(unit.subject);
          const video = unit.video;
          const percent = video ? (video.completed ? 100 : Math.round(((video.lastScene || 0) / Math.max(video.sceneCount, 1)) * 100)) : 0;
          return (
            <button
              key={unit.lessonId}
              type="button"
              className={`eg-vl-card eg-vl-theme-${theme.key} ${video ? '' : 'is-soon'}`}
              onClick={() => openUnit(unit)}
              disabled={!video}
              aria-label={video ? `Watch ${unit.title}` : `${unit.title}: video coming soon`}
            >
              <span className="eg-vl-thumb">
                <span className="eg-vl-thumb-icon" aria-hidden="true">{theme.icon}</span>
                {video ? <span className="eg-vl-thumb-play" aria-hidden="true">{opening === unit.lessonId ? '…' : '▶'}</span> : null}
                {video ? <span className="eg-vl-duration">{video.partCount > 1 ? `${video.partCount} videos` : formatDuration(video.durationMs)}</span> : <span className="eg-vl-soon">Coming soon</span>}
                {video?.completed ? <span className="eg-vl-done">✓ Watched</span> : null}
              </span>
              <span className="eg-vl-card-body">
                <small>{unit.subject} · {unit.className}</small>
                <strong>{unit.title}</strong>
                {video ? (
                  <span className="eg-vl-progress" aria-label={`${percent}% watched`}><i style={{ width: `${percent}%` }} /></span>
                ) : <span className="eg-vl-muted">Sam is preparing this animation.</span>}
              </span>
            </button>
          );
        })}
      </div>
      {library && !units.length && !error ? <p className="eg-vl-empty">Your Units will appear here once your school adds them.</p> : null}
      </>
      )}
      {samBubble}
    </div>
  );
}
