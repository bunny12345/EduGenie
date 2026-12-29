import React, { createContext, useContext, useMemo } from 'react';
import katex from 'katex';
import 'katex/dist/katex.min.css';
import { mathSegments } from '../mathText';

export const PlainMathContext = createContext(false);

export default function MathText({ text }) {
  const plain = useContext(PlainMathContext);
  const parts = useMemo(() => mathSegments(text, plain).map((segment) => {
    if (segment.tex == null) return segment;
    try {
      return { ...segment, html: katex.renderToString(segment.tex, { displayMode: segment.display, strict: false }) };
    } catch {
      return { text: segment.text };
    }
  }), [text, plain]);
  return <>{parts.map((part, index) => (part.html
    ? <span key={index} className="eg-math" dangerouslySetInnerHTML={{ __html: part.html }} />
    : <React.Fragment key={index}>{part.text}</React.Fragment>))}</>;
}
