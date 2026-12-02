import 'package:flutter/material.dart';
import 'package:flutter_math_fork/flutter_math.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:mobile/widgets/tutor_message.dart';

void main() {
  Future<void> showMessage(WidgetTester tester, String message) async {
    await tester.pumpWidget(MaterialApp(
      home: Scaffold(
        body: Center(
          child: SizedBox(
            width: 240,
            child: TutorMessage(text: message, style: const TextStyle(color: Colors.white, fontSize: 14)),
          ),
        ),
      ),
    ));
  }

  testWidgets('renders multilingual text, markdown and inline fractions', (tester) async {
    await showMessage(tester, r'**Example**: \( \frac{4}{5} \) and \( \frac{5}{6} \). தமிழ் 日本語');
    expect(find.byType(Math), findsNWidgets(2));
    expect(tester.widgetList<Math>(find.byType(Math)).every((math) => math.parseError == null), isTrue);
    expect(find.textContaining('தமிழ் 日本語', findRichText: true), findsOneWidget);
    expect(tester.takeException(), isNull);
  });

  testWidgets('renders math adjacent to non-Latin text and punctuation', (tester) async {
    await showMessage(tester, r'値\( \frac{1}{2} \)です; \(x\)+\(y\).');
    expect(find.byType(Math), findsNWidgets(3));
    expect(tester.takeException(), isNull);
  });

  testWidgets('renders display math and keeps incomplete expressions readable', (tester) async {
    await showMessage(tester, '\\[\n\\frac{1}{2} + \\frac{3}{4}\n\\]\n\nUnfinished: \\( x');
    expect(find.byType(Math), findsOneWidget);
    expect(find.textContaining('Unfinished:', findRichText: true), findsOneWidget);
    expect(tester.takeException(), isNull);
  });

  testWidgets('long formulas fit a narrow bubble', (tester) async {
    await showMessage(tester, r'$$\frac{12345678901234567890}{12345678901234567890}$$');
    expect(find.byType(Math), findsOneWidget);
    expect(tester.takeException(), isNull);
  });

  testWidgets('unsupported formulas remain visible without hiding the reply', (tester) async {
    await showMessage(tester, r'Before \(\unsupportedcommand{2}\) after');
    expect(find.text(r'\unsupportedcommand{2}'), findsOneWidget);
    expect(find.textContaining('after', findRichText: true), findsOneWidget);
    expect(tester.takeException(), isNull);
  });

  testWidgets('unclosed display delimiters do not swallow the rest of the message', (tester) async {
    await showMessage(tester, '\$\$\nNot a finished equation\n\nThe rest remains visible.');
    expect(find.byType(Math), findsNothing);
    expect(find.textContaining('The rest remains visible.', findRichText: true), findsOneWidget);
    expect(tester.takeException(), isNull);
  });
}
