import 'package:flutter/material.dart';
import 'package:flutter_math_fork/flutter_math.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:mobile/models/chat_message.dart';
import 'package:mobile/models/curriculum_lesson.dart';
import 'package:mobile/screens/student/student_ai_tutor_screen.dart';
import 'package:mobile/state/exam_access_provider.dart';
import 'package:mobile/state/student_providers.dart';
import 'package:mobile/state/tutor_providers.dart';

class _TutorStub extends TutorNotifier {
  @override
  TutorState build() => const TutorState(
        subject: 'Mathematics',
        lesson: CurriculumLesson(id: 'unit', title: 'Fractions', subject: 'Mathematics'),
        messages: [
          ChatMessage(id: 'user', role: 'user', text: r'What is \(1/2\)?', ts: ''),
          ChatMessage(id: 'ai', role: 'ai', text: r'**Half** is \(\frac{1}{2}\).', ts: ''),
        ],
      );
}

void main() {
  testWidgets('AI Tutor renders assistant math and preserves student text and voice action', (tester) async {
    await tester.pumpWidget(ProviderScope(
      overrides: [
        examAccessProvider.overrideWith((ref) => Stream.value(const ExamAccess())),
        studentSubjectsProvider.overrideWith((ref) => ['Mathematics']),
        curriculumLessonsProvider('Mathematics').overrideWith((ref) async => []),
        tutorProvider.overrideWith(_TutorStub.new),
      ],
      child: const MaterialApp(home: StudentAiTutorScreen()),
    ));
    await tester.pump();
    await tester.pump();
    expect(find.byType(Math), findsOneWidget);
    expect(find.text(r'What is \(1/2\)?'), findsOneWidget);
    expect(find.text('Play Voice'), findsOneWidget);
    expect(tester.takeException(), isNull);
    await tester.pumpWidget(const SizedBox.shrink());
  });
}
