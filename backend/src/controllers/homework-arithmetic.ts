export interface HomeworkCalculation {
  step: string;
  left: string;
  right: string;
}

type Fraction = { numerator: bigint; denominator: bigint };

type ArithmeticCheck = HomeworkCalculation & (
  | { status: 'equal' | 'not_equal'; leftValue: string; rightValue: string; reason?: never }
  | { status: 'unverified'; reason: string; leftValue?: never; rightValue?: never }
);

function fraction(numerator: bigint, denominator: bigint): Fraction {
  if (denominator === 0n) throw new Error('Division by zero');
  if (denominator < 0n) {
    numerator = -numerator;
    denominator = -denominator;
  }
  let a = numerator < 0n ? -numerator : numerator;
  let b = denominator;
  while (b) [a, b] = [b, a % b];
  return { numerator: numerator / a, denominator: denominator / a };
}

function evaluate(expression: string): Fraction {
  if (!expression.trim() || expression.length > 512) throw new Error('Empty or oversized expression');
  const text = expression.replace(/×/g, '*').replace(/÷/g, '/').replace(/−/g, '-').trim();
  const matcher = /\s*(\d+(?:\.\d+)?|[()+*/-])\s*/y;
  const tokens: string[] = [];
  while (matcher.lastIndex < text.length) {
    const match = matcher.exec(text);
    if (!match || tokens.length >= 128) throw new Error('Unsupported or oversized expression');
    tokens.push(match[1]);
  }
  let index = 0;
  function primary(): Fraction {
    const token = tokens[index++];
    if (token === '+' || token === '-') {
      const value = primary();
      return token === '-' ? { ...value, numerator: -value.numerator } : value;
    }
    if (token === '(') {
      const value = sum();
      if (tokens[index++] !== ')') throw new Error('Unbalanced parentheses');
      return value;
    }
    if (!token || !/^\d+(?:\.\d+)?$/.test(token) || token.length > 40) {
      throw new Error('Unsupported number or expression');
    }
    const [whole, decimal = ''] = token.split('.');
    return fraction(BigInt(whole + decimal), 10n ** BigInt(decimal.length));
  }
  function product(): Fraction {
    let left = primary();
    while (tokens[index] === '*' || tokens[index] === '/') {
      const operator = tokens[index++];
      const right = primary();
      left = operator === '*'
        ? fraction(left.numerator * right.numerator, left.denominator * right.denominator)
        : fraction(left.numerator * right.denominator, left.denominator * right.numerator);
    }
    return left;
  }
  function sum(): Fraction {
    let left = product();
    while (tokens[index] === '+' || tokens[index] === '-') {
      const operator = tokens[index++];
      const right = product();
      left = fraction(
        left.numerator * right.denominator + (operator === '+' ? right.numerator : -right.numerator) * left.denominator,
        left.denominator * right.denominator,
      );
    }
    return left;
  }
  const result = sum();
  if (index !== tokens.length) throw new Error('Unsupported expression');
  return result;
}

function format(value: Fraction): string {
  return value.denominator === 1n ? String(value.numerator) : `${value.numerator}/${value.denominator}`;
}

export function checkHomeworkCalculation(calculation: HomeworkCalculation): ArithmeticCheck {
  try {
    const left = evaluate(calculation.left);
    const right = evaluate(calculation.right);
    return {
      ...calculation,
      status: left.numerator === right.numerator && left.denominator === right.denominator ? 'equal' : 'not_equal',
      leftValue: format(left),
      rightValue: format(right),
    };
  } catch (error) {
    return {
      ...calculation,
      status: 'unverified',
      reason: error instanceof Error ? error.message : 'Arithmetic verification failed',
    };
  }
}
