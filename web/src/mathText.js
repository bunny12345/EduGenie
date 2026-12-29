// Finds maths inside plain-text Mastery Path content and rewrites it as LaTeX, leaving prose untouched.

const DELIMITED = /\\\[([\s\S]*?)\\\]|\\\(([\s\S]*?)\\\)|\$\$([\s\S]*?)\$\$|\$(?!\s)([^$\n]*?[^$\s])\$(?!\d)/g;
const TOKEN = /(\d+(?:\.\d+)?)|([A-Za-z]+)|([⁰¹²³⁴⁵⁶⁷⁸⁹ⁿ]+)|([₀-₉]+)|([ \t]+)|([\s\S])/g;
const SUPERSCRIPTS = '⁰¹²³⁴⁵⁶⁷⁸⁹';
const SUBSCRIPTS = '₀₁₂₃₄₅₆₇₈₉';
const VULGAR = { '½': [1, 2], '⅓': [1, 3], '⅔': [2, 3], '¼': [1, 4], '¾': [3, 4], '⅕': [1, 5], '⅖': [2, 5], '⅗': [3, 5], '⅘': [4, 5], '⅙': [1, 6], '⅚': [5, 6], '⅛': [1, 8], '⅜': [3, 8], '⅝': [5, 8], '⅞': [7, 8] };
const SYMBOLS = { π: '\\pi ', θ: '\\theta ', α: '\\alpha ', β: '\\beta ', '□': '\\square ' };
const RELATIONS = { '=': '=', '≠': '\\ne ', '≈': '\\approx ', '<': '<', '>': '>', '≤': '\\le ', '≥': '\\ge ' };
const OPERATORS = { '+': '+', '-': '-', '−': '-', '×': '\\times ', '*': '\\times ', '÷': '\\div ', '·': '\\cdot ', '±': '\\pm ', ':': '{:}' };
const SIGNS = new Set(['-', '−', '+', '±']);
const FUNCTIONS = new Set(['sin', 'cos', 'tan', 'cot', 'sec', 'log']);
const UNITS = new Set(['m', 'cm', 'mm', 'km', 'g', 'kg', 'mg', 's', 'h', 'l', 'ml']);

function tokenize(text) {
  const tokens = [];
  let space = false;
  for (const match of text.matchAll(TOKEN)) {
    if (match[5]) {
      space = true;
      tokens.push({ type: 'space', value: match[0], space: false });
      continue;
    }
    const type = match[1] ? 'num' : match[2] ? 'word' : match[3] ? 'sup' : match[4] ? 'sub' : 'char';
    tokens.push({ type, value: match[0], space });
    space = false;
  }
  return tokens;
}

function parser(tokens) {
  const skip = (i) => (tokens[i]?.type === 'space' ? i + 1 : i);
  const is = (i, value) => tokens[i]?.value === value;
  const node = (tex, end, flags = {}) => ({ tex, end, ...flags });
  const merge = (...parts) => ({
    typeset: parts.some((part) => part?.typeset),
    variable: parts.some((part) => part?.variable),
    relation: parts.some((part) => part?.relation),
  });

  function group(i) {
    const close = is(i, '(') ? ')' : ']';
    const parts = [];
    let at = skip(i + 1);
    for (;;) {
      const part = expression(at);
      if (!part) return null;
      parts.push(part);
      at = skip(part.end);
      if (!is(at, ',')) break;
      at = skip(at + 1);
    }
    if (!is(at, close)) return null;
    const inner = parts.map((part) => part.tex).join(', ');
    return node(`\\left${is(i, '(') ? '(' : '['}${inner}\\right${close}`, at + 1, { ...merge(...parts), inner });
  }

  function atom(i, previous) {
    const token = tokens[i];
    if (!token) return null;
    const { type, value } = token;
    if (type === 'num') return node(value, i + 1, { number: true });
    if (type === 'word') {
      if (FUNCTIONS.has(value)) {
        const argument = factor(skip(i + 1));
        return argument && node(`\\${value} ${argument.tex}`, argument.end, merge(argument));
      }
      // "28 m³" is a measurement, not the variable m.
      if (UNITS.has(value) && tokens[i - 1]?.type === 'space' && tokens[i - 2]?.type === 'num') return null;
      const afterNumber = !token.space && (previous?.number || previous?.symbol);
      if (afterNumber && previous.number && UNITS.has(value)) return null;
      // Longer lowercase runs are words; capitals name geometry points (AB), short runs after a number are variables (4ac).
      if (value.length > 1 && !/^[A-Z]{2,4}$/.test(value) && !(afterNumber && value.length <= 3 && !UNITS.has(value))) return null;
      return node(value, i + 1, { variable: true });
    }
    if (VULGAR[value]) return node(`\\frac{${VULGAR[value][0]}}{${VULGAR[value][1]}}`, i + 1, { typeset: true });
    if (SYMBOLS[value]) return node(SYMBOLS[value], i + 1, { symbol: true });
    if (value === '(' || value === '[') return group(i);
    if (value === '√') {
      const radicand = factor(skip(i + 1));
      return radicand && node(`\\sqrt{${radicand.inner ?? radicand.tex}}`, radicand.end, { ...merge(radicand), typeset: true, symbol: true });
    }
    if ((value === '∠' || value === '△') && tokens[skip(i + 1)]?.type === 'word') {
      const at = skip(i + 1);
      return node(`${value === '∠' ? '\\angle' : '\\triangle'} ${tokens[at].value}`, at + 1);
    }
    return null;
  }

  function factor(i, previous) {
    let result = atom(i, previous);
    while (result) {
      const token = tokens[result.end];
      if (!token || token.type === 'space') break;
      let tex = null;
      let end = result.end + 1;
      let flags = {};
      if (token.type === 'sup') {
        tex = `{${result.tex}}^{${[...token.value].map((c) => (c === 'ⁿ' ? 'n' : SUPERSCRIPTS.indexOf(c))).join('')}}`;
        flags = { typeset: true };
      } else if (token.type === 'sub') {
        tex = `{${result.tex}}_{${[...token.value].map((c) => SUBSCRIPTS.indexOf(c)).join('')}}`;
      } else if (token.value === '^') {
        const power = atom(result.end + 1);
        if (!power) break;
        tex = `{${result.tex}}^{${power.inner ?? power.tex}}`;
        end = power.end;
        flags = { typeset: true };
      } else if (token.value === '°') {
        tex = `${result.tex}^{\\circ}`;
      } else if (token.value === '%') {
        tex = `${result.tex}\\%`;
      } else break;
      result = node(tex, end, { ...merge(result, flags), number: result.number, symbol: result.symbol });
    }
    return result;
  }

  function product(i) {
    const first = factor(i);
    if (!first) return null;
    const parts = [first];
    let last = first;
    while (tokens[last.end]) {
      let at = last.end;
      if (tokens[at].type === 'space') {
        // Only "4 sin 60°" or "2 √3" continue across a space.
        at += 1;
        if (!(last.number || last.variable) || !(FUNCTIONS.has(tokens[at]?.value) || is(at, '√'))) break;
      }
      const next = factor(at, last);
      // "5(2)" and "x(x + 6)" multiply; two numbers in a row never do.
      if (!next || (last.number && next.number)) break;
      parts.push(next);
      last = next;
    }
    if (parts.length === 1) return first;
    return node(parts.map((part) => part.tex).join(''), last.end, merge(...parts));
  }

  function fraction(i) {
    const top = product(i);
    if (!top) return null;
    const slash = skip(top.end);
    if (!is(slash, '/')) return top;
    const bottom = product(skip(slash + 1));
    if (!bottom) return top;
    // Speeds and rates such as m/s stay as written.
    if (UNITS.has(top.tex) && UNITS.has(bottom.tex)) return node('', bottom.end, { plain: true });
    const after = skip(bottom.end);
    // Chains such as 12/05/2026 are dates or codes rather than fractions.
    if (is(after, '/') && product(skip(after + 1))) {
      let end = after;
      for (let next = product(skip(end + 1)); is(end, '/') && next; next = product(skip(end + 1))) end = skip(next.end);
      return node('', end, { plain: true });
    }
    return node(`\\frac{${top.inner ?? top.tex}}{${bottom.inner ?? bottom.tex}}`, bottom.end, { ...merge(top, bottom), typeset: true });
  }

  function expression(i) {
    const sign = SIGNS.has(tokens[i]?.value) ? OPERATORS[tokens[i].value] : '';
    let result = fraction(sign ? skip(i + 1) : i);
    if (!result || result.plain) return result;
    if (sign) result = { ...result, tex: `${sign}${result.tex}`, inner: undefined };
    for (;;) {
      const at = skip(result.end);
      const value = tokens[at]?.value;
      const operator = RELATIONS[value] || OPERATORS[value];
      // A colon hugging the left side is punctuation ("A: x = 2"), not a ratio.
      if (!operator || (value === ':' && !tokens[at].space && tokens[at + 1]?.type === 'space')) return result;
      let start = skip(at + 1);
      const negative = SIGNS.has(tokens[start]?.value) ? OPERATORS[tokens[start].value] : '';
      if (negative) start = skip(start + 1);
      const right = fraction(start);
      if (!right || right.plain) return result;
      result = node(`${result.tex}${operator}${negative}${right.tex}`, right.end, merge(result, right, { relation: Boolean(RELATIONS[value]) }));
    }
  }

  return expression;
}

function plainSegments(text) {
  const tokens = tokenize(text);
  const expression = parser(tokens);
  const segments = [];
  let plain = '';
  for (let i = 0; i < tokens.length;) {
    const found = tokens[i].type === 'space' ? null : expression(i);
    if (found && !found.plain && (found.typeset || (found.relation && found.variable))) {
      if (plain) segments.push({ text: plain });
      plain = '';
      segments.push({ tex: found.tex, text: tokens.slice(i, found.end).map((token) => token.value).join('') });
      i = found.end;
    } else {
      const end = found ? found.end : i + 1;
      plain += tokens.slice(i, end).map((token) => token.value).join('');
      i = end;
    }
  }
  if (plain) segments.push({ text: plain });
  return segments;
}

// `plain` also typesets unmarked notation like 5/9 and √3; LaTeX delimiters are always honoured.
export function mathSegments(value, plain) {
  const source = String(value ?? '');
  const segments = [];
  const addText = (text) => {
    if (!text) return;
    if (plain) segments.push(...plainSegments(text));
    else segments.push({ text });
  };
  let last = 0;
  for (const match of source.matchAll(DELIMITED)) {
    addText(source.slice(last, match.index));
    segments.push({ tex: match[1] ?? match[2] ?? match[3] ?? match[4], text: match[0], display: match[1] != null || match[3] != null });
    last = match.index + match[0].length;
  }
  addText(source.slice(last));
  return segments;
}
