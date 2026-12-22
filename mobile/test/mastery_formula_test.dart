import 'dart:math' as math;

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:mobile/utils/mastery_formula.dart';
import 'package:mobile/widgets/mastery_visual.dart';

double _eval(String expression, Map<String, double> values) =>
    evaluate(parseFormula(expression, values.keys), values);

void main() {
  group('substitution and evaluation vectors', () {
    final cases = <(String, Map<String, double>, String, double)>[
      ('a1 + (n - 1) * d', {'a1': 6, 'n': 6, 'd': -4}, '6 + (6 − 1) × (−4)', -14),
      ('V / R', {'V': 12, 'R': 4}, '12 ÷ 4', 3),
      ('sqrt(x^2 + y^2)', {'x': 3, 'y': 4}, 'sqrt(3^2 + 4^2)', 5),
      ('-b + 2', {'b': 3}, '− 3 + 2', -1),
      ('m * 9.8', {'m': 0.5}, '0.5 × 9.8', 4.9),
    ];
    for (final (expression, values, text, value) in cases) {
      test(expression, () {
        expect(substituteExpression(expression, values), text);
        expect(_eval(expression, values), closeTo(value, 1e-9));
      });
    }

    test('formats the first vector like the web port', () {
      expect(formatNumber(_eval('a1 + (n - 1) * d', {'a1': 6, 'n': 6, 'd': -4})), '−14');
    });
  });

  group('formatNumber', () {
    test('trims trailing zeros and uses the unicode minus', () {
      expect(formatNumber(14), '14');
      expect(formatNumber(0.5), '0.5');
      expect(formatNumber(0.1 + 0.2), '0.3');
      expect(formatNumber(-2.25), '−2.25');
      expect(formatNumber(-0.0), '0');
    });

    test('switches to exponent form for very large and very small values', () {
      expect(formatNumber(1e7), '1.000e+7');
      expect(formatNumber(9999999), '9999999');
      expect(formatNumber(0.00001), '1.000e−5');
      expect(formatNumber(-12345678), '−1.235e+7');
      expect(formatNumber(0.0001), '0.0001');
    });

    test('shows a dash for non-finite values', () {
      expect(formatNumber(double.nan), '—');
      expect(formatNumber(double.infinity), '—');
      expect(formatNumber(double.negativeInfinity), '—');
    });
  });

  group('grammar', () {
    test('precedence and associativity', () {
      expect(_eval('-2^2', {}), -4);
      expect(_eval('2^3^2', {}), 512);
      expect(_eval('2^-2', {}), 0.25);
      expect(_eval('(1 + 2) * 3 - 4 / 2', {}), 7);
      expect(_eval('+3 - -2', {}), 5);
      expect(_eval('.5 + 1.', {}), 1.5);
    });

    test('functions and constants', () {
      expect(_eval('sqrt(16) + abs(-3)', {}), 7);
      expect(_eval('log(1000)', {}), 3);
      expect(_eval('ln(e)', {}), closeTo(1, 1e-12));
      expect(_eval('min(3, 1, 2) + max(1, 5)', {}), 6);
      expect(_eval('rad(180)', {}), closeTo(math.pi, 1e-12));
      expect(_eval('sin(pi / 2) + cos(0) + exp(0)', {}), closeTo(3, 1e-12));
    });

    test('rejects anything outside the grammar', () {
      final bad = <String>[
        '', '   ', 'x + z', '2x', '2(3)', 'x y', 'foo(1)', 'sqrt(1, 2)', 'min(1)', 'min(1,2,3,4,5)',
        '(1 + 2', '1 +', '1 + * 2', r'1 $ 2', '1.2.3', 'x(2)', 'pi(2)', '1 2', 'x; y', 'a.b',
        '1' * 121, List.filled(41, '1').join('+'),
      ];
      for (final expression in bad) {
        expect(() => parseFormula(expression, ['x', 'y']), throwsA(isA<FormulaException>()), reason: expression);
      }
    });

    test('limits nesting depth', () {
      String nested(int depth) => '${'(' * depth}1${')' * depth}';
      expect(_eval(nested(9), {}), 1);
      expect(() => parseFormula(nested(10), []), throwsA(isA<FormulaException>()));
      expect(() => parseFormula('${'-' * 10}1', []), throwsA(isA<FormulaException>()));
    });

    test('keeps undefined results visible instead of throwing', () {
      expect(_eval('1 / x', {'x': 0}), double.infinity);
      expect(_eval('0 / x', {'x': 0}).isNaN, isTrue);
      expect(_eval('sqrt(x)', {'x': -1}).isNaN, isTrue);
      expect(formatNumber(_eval('1 / x', {'x': 0})), '—');
      expect(substituteExpression('1 / x', {'x': 0}), '1 ÷ 0');
    });

    test('matches JavaScript power edge cases', () {
      expect(_eval('1 ^ x', {'x': double.infinity}).isNaN, isTrue);
      expect(_eval('(-8) ^ (1 / 3)', {}).isNaN, isTrue);
      expect(_eval('0 ^ -1', {}), double.infinity);
    });
  });

  group('plot sampling', () {
    final node = parseFormula('sqrt(x)', ['x']);

    test('graph samples 48 points and leaves undefined ones out of the range', () {
      final points = sampleGraph(node, {'x': 1}, 'x', -4, 9);
      expect(points, hasLength(48));
      expect(points.first.dx, -4);
      expect(points.last.dx, 9);
      expect(points.first.dy.isNaN, isTrue);
      final range = paddedRange(points.map((p) => p.dy));
      expect(range.min, inInclusiveRange(0, 0.39));
      expect(range.max, greaterThan(3));
    });

    test('flat series get +/-1 and a lone gap stays finite', () {
      expect(paddedRange([2, 2, 2]), (min: 1.0, max: 3.0));
      expect(paddedRange([double.nan]), (min: -1.0, max: 1.0));
      final padded = paddedRange([0, 10]);
      expect(padded.min, closeTo(-0.8, 1e-9));
      expect(padded.max, closeTo(10.8, 1e-9));
    });

    test('dots stay on the step grid and are thinned to at most 40', () {
      final line = parseFormula('2 * x', ['x']);
      final few = sampleDots(line, {'x': 1}, 'x', 1, 5, 1);
      expect(few.map((p) => p.dx), [1, 2, 3, 4, 5]);
      final many = sampleDots(line, {'x': 1}, 'x', 0, 100, 1);
      expect(many.length, lessThanOrEqualTo(40));
      expect(many.first.dx, 0);
      expect(many[1].dx, 3);
    });

    test('number line ticks are tidy', () {
      expect(numberLineTicks(0, 100), [for (var i = 0; i <= 10; i++) i * 10.0]);
      expect(numberLineTicks(-1, 1), [for (var i = -5; i <= 5; i++) i / 5]);
    });
  });

  group('visual views', () {
    Map<String, dynamic> formula(String view, {String expression = 'x * 2', Map<String, dynamic>? extra}) => {
      'type': 'formula', 'title': 'Double it', 'display': 'y = 2x', 'result': 'y', 'expression': expression,
      'variables': [{'name': 'x', 'label': 'Amount', 'min': -5, 'max': 5, 'step': 1, 'value': 2}],
      'view': view, 'xVar': 'x', ...?extra,
    };

    for (final visual in [
      formula('graph'),
      formula('dots'),
      formula('line', extra: {'scaleMin': -10, 'scaleMax': 10}),
      formula('graph', expression: '1 / (x - 2)'),
    ]) {
      testWidgets('${visual['view']} view draws without errors', (tester) async {
        await tester.pumpWidget(MaterialApp(home: Scaffold(body: SingleChildScrollView(child: MasteryVisualView(visual: visual)))));
        expect(find.text('Double it'), findsOneWidget);
        expect(find.byType(Slider), findsOneWidget);
        expect(tester.takeException(), isNull);
      });
    }

    testWidgets('an unreadable visual renders nothing', (tester) async {
      await tester.pumpWidget(MaterialApp(home: Scaffold(body: MasteryVisualView(visual: formula('graph', expression: 'x * q')))));
      expect(find.byType(Slider), findsNothing);
      expect(find.text('Double it'), findsNothing);
    });
  });
}
