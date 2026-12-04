import 'package:flutter/material.dart';
import 'package:flutter_math_fork/flutter_math.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:mobile/models/chat_message.dart';
import 'package:mobile/screens/teacher/teacher_ai_assistant_tab.dart';
import 'package:mobile/state/teacher_providers.dart';
import 'package:mobile/state/teacher_tutor_providers.dart';

class _TeacherTutorStub extends TeacherTutorNotifier {
  @override
  TeacherTutorState build() => const TeacherTutorState(
    lesson: {'id': 'unit', 'title': 'Fractions'},
    followups: [
      'What should I cover next in Fractions?',
      'Give me a check question',
    ],
    messages: [
      ChatMessage(id: 'user', role: 'user', text: r'Explain \(1/2\)', ts: ''),
      ChatMessage(
        id: 'ai',
        role: 'ai',
        text:
            r'**Half** is \(\frac{1}{2}\).'
            '\n\n'
            r'\[\sqrt{4} + \frac{1}{2} = \frac{5}{2}\]'
            '\n\nதமிழ் हिन्दी తెలుగు മലയാളം 日本語',
        ts: '',
      ),
    ],
  );
}

void main() {
  testWidgets(
    'teacher assistant formats math and languages without suggestions and preserves input and voice control',
    (tester) async {
      await tester.pumpWidget(
        ProviderScope(
          overrides: [
            teacherTutorProvider.overrideWith(_TeacherTutorStub.new),
            teacherProfileProvider.overrideWith(
              (ref) async => {'subject': 'Mathematics'},
            ),
            teacherLessonsProvider.overrideWith(
              (ref) async => [
                {'id': 'unit', 'title': 'Fractions'},
              ],
            ),
          ],
          child: const MaterialApp(
            home: Scaffold(body: TeacherAiAssistantTab()),
          ),
        ),
      );
      await tester.pump();
      await tester.pump();
      expect(find.byType(Math), findsNWidgets(2));
      expect(
        tester
            .widgetList<Math>(find.byType(Math))
            .every((math) => math.parseError == null),
        isTrue,
      );
      expect(
        find.textContaining(
          'தமிழ் हिन्दी తెలుగు മലയാളം 日本語',
          findRichText: true,
        ),
        findsOneWidget,
      );
      expect(find.text('What should I cover next in Fractions?'), findsNothing);
      expect(find.text('Give me a check question'), findsNothing);
      expect(find.text(r'Explain \(1/2\)'), findsOneWidget);
      expect(find.text('Play Voice'), findsOneWidget);
      expect(tester.takeException(), isNull);
      await tester.pumpWidget(const SizedBox.shrink());
    },
  );
}
