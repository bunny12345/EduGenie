import React, { useId, useMemo, useState } from 'react';
import { evaluateFormula, formatNumber, parseFormula, substituteExpression } from '../masteryFormula';
import MathText from './MathText';

const WIDTH = 320;
const HEIGHT = 150;
const PLOT = { left: 40, right: 14, top: 14, bottom: 28 };

function sampleSeries(node, visual, values) {
  const x = visual.variables.find((variable) => variable.name === visual.xVar);
  const points = [];
  if (visual.view === 'dots') {
    const total = Math.floor((x.max - x.min) / x.step + 1e-9) + 1;
    const stride = Math.max(1, Math.ceil(total / 40));
    for (let k = 0; k < total; k += stride) {
      const at = x.min + k * x.step;
      points.push([at, evaluateFormula(node, { ...values, [x.name]: at })]);
    }
  } else {
    for (let i = 0; i < 48; i += 1) {
      const at = x.min + ((x.max - x.min) * i) / 47;
      points.push([at, evaluateFormula(node, { ...values, [x.name]: at })]);
    }
  }
  return { x, points };
}

function yRange(points) {
  const ys = points.map(([, y]) => y).filter(Number.isFinite);
  if (!ys.length) return [-1, 1];
  let low = Math.min(...ys);
  let high = Math.max(...ys);
  if (low === high) return [low - 1, high + 1];
  const pad = (high - low) * 0.08;
  low -= pad;
  high += pad;
  return [low, high];
}

function PlotAxes({ xLow, xHigh, yMarks, xLabel }) {
  return (
    <g className="eg-mastery-axes" aria-hidden="true">
      <line x1={PLOT.left} y1={HEIGHT - PLOT.bottom} x2={WIDTH - PLOT.right} y2={HEIGHT - PLOT.bottom} />
      <line x1={PLOT.left} y1={PLOT.top} x2={PLOT.left} y2={HEIGHT - PLOT.bottom} />
      <text x={PLOT.left} y={HEIGHT - 8} textAnchor="start">{formatNumber(xLow)}</text>
      <text x={WIDTH - PLOT.right} y={HEIGHT - 8} textAnchor="end">{formatNumber(xHigh)}</text>
      <text x={(PLOT.left + WIDTH - PLOT.right) / 2} y={HEIGHT - 8} textAnchor="middle">{xLabel}</text>
      {yMarks.map(([value, y]) => <g key={value}>
        <line className="eg-mastery-tick" x1={PLOT.left - 3} y1={y} x2={PLOT.left} y2={y} />
        <text x={PLOT.left - 6} y={y + 3} textAnchor="end">{formatNumber(value)}</text>
      </g>)}
    </g>
  );
}

function GraphView({ node, visual, values, result }) {
  const { x, points } = sampleSeries(node, visual, values);
  const [yLow, yHigh] = yRange(points);
  const px = (value) => PLOT.left + ((value - x.min) / (x.max - x.min)) * (WIDTH - PLOT.left - PLOT.right);
  const py = (value) => HEIGHT - PLOT.bottom - ((value - yLow) / (yHigh - yLow)) * (HEIGHT - PLOT.top - PLOT.bottom);
  const finite = points.filter(([, y]) => Number.isFinite(y));
  const ys = finite.map(([, y]) => y);
  const marks = ys.length ? [...new Set([Math.min(...ys), Math.max(...ys)])].map((value) => [value, py(value)]) : [];
  const crossesZero = yLow < 0 && yHigh > 0;
  const current = Number.isFinite(result) ? [px(values[x.name]), py(result)] : null;
  return (
    <svg viewBox={`0 0 ${WIDTH} ${HEIGHT}`} role="img" className="eg-mastery-plot"
      aria-label={`${visual.view === 'dots' ? 'Dot plot' : 'Graph'} of ${visual.result} against ${x.label}`}>
      {crossesZero && <line className="eg-mastery-zero" x1={PLOT.left} y1={py(0)} x2={WIDTH - PLOT.right} y2={py(0)} />}
      <PlotAxes xLow={x.min} xHigh={x.max} yMarks={marks} xLabel={x.label} />

      {visual.view === 'dots'
        ? finite.map(([xv, yv]) => <circle key={xv} className="eg-mastery-dot" cx={px(xv)} cy={py(yv)} r="3.2" />)
        : <polyline className="eg-mastery-curve" points={finite.map(([xv, yv]) => `${px(xv).toFixed(1)},${py(yv).toFixed(1)}`).join(' ')} />}
      {current && <>
        <line className="eg-mastery-guide" x1={current[0]} y1={current[1]} x2={current[0]} y2={HEIGHT - PLOT.bottom} />
        <circle className="eg-mastery-marker" cx={current[0]} cy={current[1]} r="5.5" />
      </>}
    </svg>
  );
}

function LineView({ visual, result }) {
  const { scaleMin: low, scaleMax: high } = visual;
  const left = 18;
  const right = WIDTH - 18;
  const base = 78;
  const px = (value) => left + ((Math.min(high, Math.max(low, value)) - low) / (high - low)) * (right - left);
  const ticks = Array.from({ length: 11 }, (_, i) => low + ((high - low) * i) / 10);
  const labelEvery = ticks.every((tick) => formatNumber(tick).length <= 4) ? 1 : 2;
  const hasResult = Number.isFinite(result);
  return (
    <svg viewBox={`0 0 ${WIDTH} 120`} role="img" className="eg-mastery-plot"
      aria-label={`Number line from ${formatNumber(low)} to ${formatNumber(high)}`}>
      <g className="eg-mastery-axes" aria-hidden="true">
        <line x1={left} y1={base} x2={right} y2={base} />
        {ticks.map((tick, i) => <g key={i}>
          <line x1={px(tick)} y1={base - 5} x2={px(tick)} y2={base + 5} />
          {i % labelEvery === 0 && <text x={px(tick)} y={base + 22} textAnchor="middle">{formatNumber(tick)}</text>}
        </g>)}
      </g>
      {low < 0 && high > 0 && <line className="eg-mastery-guide" x1={px(0)} y1={base - 22} x2={px(0)} y2={base} />}
      {hasResult && <g>
        <line className="eg-mastery-guide" x1={px(result)} y1={base - 26} x2={px(result)} y2={base} />
        <circle className="eg-mastery-marker" cx={px(result)} cy={base} r="6" />
        <text className="eg-mastery-marker-label" x={px(result)} y={base - 32} textAnchor="middle">{formatNumber(result)}</text>
      </g>}
    </svg>
  );
}

function FormulaExplorer({ visual, node }) {
  const id = useId();
  const [values, setValues] = useState(() => Object.fromEntries(visual.variables.map((variable) => [variable.name, variable.value])));
  const result = evaluateFormula(node, values);
  const unit = visual.unit ? ` ${visual.unit}` : '';
  return (
    <figure className="eg-mastery-visual eg-mastery-formula">
      <figcaption>{visual.title}</figcaption>
      <p className="eg-mastery-formula-display"><MathText text={visual.display} /></p>
      <div className="eg-mastery-sliders">
        {visual.variables.map((variable) => {
          const inputId = `${id}-${variable.name}`;
          return (
            <div className="eg-mastery-slider" key={variable.name}>
              <label htmlFor={inputId}>{variable.label}</label>
              <output htmlFor={inputId}>{formatNumber(values[variable.name])}{variable.unit ? ` ${variable.unit}` : ''}</output>
              <input id={inputId} type="range" min={variable.min} max={variable.max} step={variable.step}
                value={values[variable.name]}
                onChange={(event) => setValues((current) => ({ ...current, [variable.name]: Number(event.target.value) }))} />
            </div>
          );
        })}
      </div>
      <p className="eg-mastery-live" role="status">
        <span><MathText text={`${visual.result} = ${substituteExpression(visual.expression, values)}`} /></span>
        <strong>= {formatNumber(result)}{Number.isFinite(result) ? unit : ''}</strong>
      </p>
      {visual.view === 'line'
        ? <LineView visual={visual} result={result} />
        : <GraphView node={node} visual={visual} values={values} result={result} />}
    </figure>
  );
}

function ExploreCards({ visual }) {
  const [active, setActive] = useState(0);
  const item = visual.items[active];
  return (
    <figure className={`eg-mastery-visual eg-mastery-explore eg-mastery-explore-${visual.layout}`}>
      <figcaption>{visual.title}</figcaption>
      <ol className="eg-mastery-explore-items">
        {visual.items.map((entry, i) => <li key={entry.label}>
          <button type="button" aria-pressed={i === active} onClick={() => setActive(i)}>
            {entry.tag && <small>{entry.tag}</small>}
            <span><MathText text={entry.label} /></span>
          </button>
          {visual.layout === 'flow' && i < visual.items.length - 1 && <span className="eg-mastery-arrow" aria-hidden="true">→</span>}
        </li>)}
      </ol>
      <p className="eg-mastery-explore-detail" role="status"><strong><MathText text={item.label} />.</strong> <MathText text={item.detail} /></p>
    </figure>
  );
}

export default function MasteryVisual({ visual }) {
  const node = useMemo(() => {
    if (visual?.type !== 'formula') return null;
    try {
      return parseFormula(visual.expression, visual.variables.map((variable) => variable.name));
    } catch {
      return null;
    }
  }, [visual]);
  if (visual?.type === 'formula' && node) return <FormulaExplorer visual={visual} node={node} />;
  if (visual?.type === 'explore' && Array.isArray(visual.items) && visual.items.length) return <ExploreCards visual={visual} />;
  return null;
}
