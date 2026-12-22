// Safe, eval-free formula engine for Mastery Path visuals. It mirrors the
// grammar in backend/src/chat/mastery-formula.ts (and the web port) so a
// sandboxed expression behaves identically on every client; keep them in sync.
import 'dart:math' as math;

sealed class FormulaNode {
  const FormulaNode();
}

class NumNode extends FormulaNode {
  const NumNode(this.value);
  final double value;
}

class VarNode extends FormulaNode {
  const VarNode(this.name);
  final String name;
}

class NegNode extends FormulaNode {
  const NegNode(this.operand);
  final FormulaNode operand;
}

class BinNode extends FormulaNode {
  const BinNode(this.op, this.left, this.right);
  final String op;
  final FormulaNode left;
  final FormulaNode right;
}

class CallNode extends FormulaNode {
  const CallNode(this.fn, this.args);
  final String fn;
  final List<FormulaNode> args;
}

class FormulaException implements Exception {
  const FormulaException(this.reason);
  final String reason;

  @override
  String toString() => 'FormulaException($reason)';
}

const _maxLength = 120;
const _maxTokens = 80;
const _maxDepth = 10;

final _tokenPattern = RegExp(r'\s*(?:\d+\.?\d*|\.\d+|[A-Za-z][A-Za-z0-9_]*|[-+*/^(),]|\S)');
final _numberStart = RegExp(r'^(?:\d|\.\d)');
final _identifierStart = RegExp(r'^[A-Za-z]');
final _whitespace = RegExp(r'\s');

const _constants = <String, double>{'pi': math.pi, 'e': math.e};

class _Fn {
  const _Fn(this.arity, this.run);
  final int? arity; // null means 2-4 arguments
  final double Function(List<double>) run;
}

// Math.log10 returns exact integers for powers of ten; log(x) / ln10 can be 1 ulp off.
double _log10(double x) {
  final r = math.log(x) / math.ln10;
  final n = r.roundToDouble();
  return r.isFinite && (r - n).abs() < 1e-12 && math.pow(10, n) == x ? n : r;
}

// Matches JS `**` where Dart's pow differs: 1 ** NaN and (+/-1) ** infinity are NaN.
double _power(double a, double b) {
  if (b.isNaN || (a.abs() == 1 && b.isInfinite)) return double.nan;
  return math.pow(a, b).toDouble();
}

final _functions = <String, _Fn>{
  'sqrt': _Fn(1, (a) => math.sqrt(a[0])),
  'abs': _Fn(1, (a) => a[0].abs()),
  'sin': _Fn(1, (a) => math.sin(a[0])),
  'cos': _Fn(1, (a) => math.cos(a[0])),
  'tan': _Fn(1, (a) => math.tan(a[0])),
  'ln': _Fn(1, (a) => math.log(a[0])),
  'log': _Fn(1, (a) => _log10(a[0])),
  'exp': _Fn(1, (a) => math.exp(a[0])),
  'rad': _Fn(1, (a) => a[0] * math.pi / 180),
  'min': _Fn(null, (a) => a.reduce((x, y) => math.min(x, y))),
  'max': _Fn(null, (a) => a.reduce((x, y) => math.max(x, y))),
};

/// Parses [source], allowing only the identifiers in [variableNames].
/// Throws [FormulaException] for anything outside the grammar.
FormulaNode parseFormula(String source, Iterable<String> variableNames) {
  if (source.trim().isEmpty || source.length > _maxLength) throw const FormulaException('length');
  final raw = _tokenPattern.allMatches(source).map((m) => m[0]!).toList();
  if (raw.length > _maxTokens || raw.join().replaceAll(_whitespace, '') != source.replaceAll(_whitespace, '')) {
    throw const FormulaException('tokens');
  }
  final parser = _Parser(raw.map((t) => t.trim()).toList(), variableNames.toSet());
  final root = parser.expression();
  if (parser.index != parser.tokens.length) throw const FormulaException('trailing');
  return root;
}

class _Parser {
  _Parser(this.tokens, this.known);

  final List<String> tokens;
  final Set<String> known;
  int index = 0;
  int _depth = 0;

  String? peek() => index < tokens.length ? tokens[index] : null;
  String? take() => index < tokens.length ? tokens[index++] : null;

  void _enter() {
    if (++_depth > _maxDepth) throw const FormulaException('depth');
  }

  FormulaNode expression() {
    _enter();
    var node = _term();
    while (peek() == '+' || peek() == '-') {
      final op = take()!;
      node = BinNode(op, node, _term());
    }
    _depth--;
    return node;
  }

  FormulaNode _term() {
    var node = _unary();
    while (peek() == '*' || peek() == '/') {
      final op = take()!;
      node = BinNode(op, node, _unary());
    }
    return node;
  }

  FormulaNode _unary() {
    if (peek() == '-') {
      take();
      _enter();
      final node = NegNode(_unary());
      _depth--;
      return node;
    }
    if (peek() == '+') {
      take();
      return _unary();
    }
    return _power();
  }

  FormulaNode _power() {
    final base = _primary();
    if (peek() == '^') {
      take();
      return BinNode('^', base, _unary());
    }
    return base;
  }

  FormulaNode _primary() {
    final token = take();
    if (token == null) throw const FormulaException('end');
    if (_numberStart.hasMatch(token)) {
      final value = double.tryParse(token.endsWith('.') ? token.substring(0, token.length - 1) : token);
      if (value == null || !value.isFinite) throw const FormulaException('number');
      return NumNode(value);
    }
    if (token == '(') {
      final node = expression();
      if (take() != ')') throw const FormulaException('paren');
      return node;
    }
    if (_identifierStart.hasMatch(token)) {
      if (peek() == '(') {
        final fn = _functions[token];
        if (fn == null) throw const FormulaException('function');
        take();
        final args = <FormulaNode>[];
        if (peek() != ')') {
          args.add(expression());
          while (peek() == ',') {
            take();
            args.add(expression());
          }
        }
        if (take() != ')') throw const FormulaException('paren');
        final fits = fn.arity == null ? args.length >= 2 && args.length <= 4 : args.length == fn.arity;
        if (!fits) throw const FormulaException('arity');
        return CallNode(token, args);
      }
      final constant = _constants[token];
      if (constant != null) return NumNode(constant);
      if (!known.contains(token)) throw const FormulaException('variable');
      return VarNode(token);
    }
    throw const FormulaException('token');
  }
}

/// Evaluates [node]. Results can be NaN or infinite (for example division by
/// zero); callers decide how to show them.
double evaluate(FormulaNode node, Map<String, double> values) {
  switch (node) {
    case NumNode(:final value):
      return value;
    case VarNode(:final name):
      return values[name] ?? double.nan;
    case NegNode(:final operand):
      return -evaluate(operand, values);
    case CallNode(:final fn, :final args):
      return _functions[fn]!.run([for (final arg in args) evaluate(arg, values)]);
    case BinNode(:final op, :final left, :final right):
      final a = evaluate(left, values);
      final b = evaluate(right, values);
      return switch (op) {
        '+' => a + b,
        '-' => a - b,
        '*' => a * b,
        '/' => a / b,
        _ => _power(a, b),
      };
  }
}

/// Compact display: up to 4 decimals, exponent form for very large or small
/// values, a proper minus sign, and an em dash for non-finite results.
String formatNumber(double n) {
  if (!n.isFinite) return '—';
  if (n == 0) return '0';
  final magnitude = n.abs();
  var text = magnitude >= 1e7 || magnitude < 1e-4
      ? n.toStringAsExponential(3)
      : double.parse(n.toStringAsFixed(4)).toString();
  if (text.endsWith('.0')) text = text.substring(0, text.length - 2);
  return text.replaceAll('-', '−');
}

/// Rewrites [expression] with the current variable values filled in, using
/// reading-friendly operators, e.g. `V / R` -> `12 ÷ 4`.
String substituteExpression(String expression, Map<String, double> values) {
  final out = StringBuffer();
  for (final match in _tokenPattern.allMatches(expression)) {
    final token = match[0]!.trim();
    switch (token) {
      case '+': out.write(' + ');
      case '-': out.write(' − ');
      case '*': out.write(' × ');
      case '/': out.write(' ÷ ');
      case ',': out.write(', ');
      default:
        final value = values[token];
        if (value == null) {
          out.write(token);
        } else {
          final text = formatNumber(value);
          out.write(value < 0 ? '($text)' : text);
        }
    }
  }
  return out.toString()
      .replaceAll(RegExp(r'\s+'), ' ')
      .replaceAll(RegExp(r'\(\s+'), '(')
      .replaceAll(RegExp(r'\s+\)'), ')')
      .trim();
}
