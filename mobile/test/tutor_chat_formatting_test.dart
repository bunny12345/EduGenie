import 'dart:convert';
import 'dart:io';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_math_fork/flutter_math.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:mobile/models/chat_message.dart';
import 'package:mobile/models/curriculum_lesson.dart';
import 'package:mobile/models/dashboard.dart';
import 'package:mobile/screens/student/student_ai_tutor_screen.dart';
import 'package:mobile/state/exam_access_provider.dart';
import 'package:mobile/state/student_providers.dart';
import 'package:mobile/state/talk_to_sam_provider.dart';
import 'package:mobile/state/tutor_providers.dart';

class _TutorStub extends TutorNotifier {
  @override
  TutorState build() => const TutorState(
    subject: 'Mathematics',
    lesson: CurriculumLesson(
      id: 'unit',
      title: 'Fractions',
      subject: 'Mathematics',
    ),
    messages: [
      ChatMessage(id: 'user', role: 'user', text: r'What is \(1/2\)?', ts: ''),
      ChatMessage(
        id: 'ai',
        role: 'ai',
        text: r'**Half** is \(\frac{1}{2}\).',
        ts: '',
      ),
    ],
  );
}

class _SendingTutor extends TutorNotifier {
  @override
  TutorState build() => const TutorState(
    subject: 'Mathematics',
    lesson: CurriculumLesson(
      id: 'unit',
      title: 'Fractions',
      subject: 'Mathematics',
    ),
    sending: true,
  );

  @override
  void stopSending() {
    state = state.copyWith(sending: false);
  }
}

class _StreamingTutor extends _SendingTutor {
  @override
  TutorState build() => super.build().copyWith(streamingReply: 'A partial answer');
}

class _ApprovedTutor extends _SendingTutor {
  @override
  TutorState build() => super.build().copyWith(
    approvedReply: 'An approved explanation.',
    messages: [ChatMessage.ai('An approved explanation.')],
  );
}

class _VoiceTutor extends TalkToSamNotifier {
  String? sent;

  @override
  TalkToSamState build() =>
      const TalkToSamState(open: true, sessionActive: true);

  @override
  ({double level, double bright})? sampleVoice() => null;

  @override
  Future<void> startRecording() async {
    state = state.copyWith(recording: true);
  }

  @override
  Future<void> stopRecordingForReview() async {
    state = state.copyWith(recording: false, transcript: 'Explain plants');
  }

  @override
  Future<void> sendTranscript() async {
    sent = state.transcript;
    state = state.copyWith(transcript: '');
  }
}

class _IdleVoiceTutor extends TalkToSamNotifier {
  @override
  TalkToSamState build() => const TalkToSamState();
}

void main() {
  testWidgets('Sam captions show approved text while audio is still pending', (tester) async {
    await tester.pumpWidget(ProviderScope(
      overrides: [
        examAccessProvider.overrideWith((ref) => Stream.value(const ExamAccess())),
        studentSubjectsProvider.overrideWith((ref) => ['Mathematics']),
        dashboardProvider.overrideWith((ref) async => const DashboardData()),
        curriculumLessonsProvider('Mathematics').overrideWith((ref) async => []),
        tutorProvider.overrideWith(_ApprovedTutor.new),
        talkToSamProvider.overrideWith(_VoiceTutor.new),
      ],
      child: const MaterialApp(home: StudentAiTutorScreen()),
    ));
    await tester.pump();
    await tester.pump();
    expect(find.text('An approved explanation.'), findsNWidgets(2));
    expect(find.text('Stop'), findsWidgets);
    expect(tester.takeException(), isNull);
    await tester.pumpWidget(const SizedBox.shrink());
  });

  testWidgets('an in-progress reply is visible without a voice action', (tester) async {
    await tester.pumpWidget(ProviderScope(
      overrides: [
        examAccessProvider.overrideWith((ref) => Stream.value(const ExamAccess())),
        studentSubjectsProvider.overrideWith((ref) => ['Mathematics']),
        curriculumLessonsProvider('Mathematics').overrideWith((ref) async => []),
        tutorProvider.overrideWith(_StreamingTutor.new),
        talkToSamProvider.overrideWith(_IdleVoiceTutor.new),
      ],
      child: const MaterialApp(home: StudentAiTutorScreen()),
    ));
    await tester.pump();
    await tester.pump();
    expect(find.text('A partial answer'), findsOneWidget);
    expect(find.text('Play Voice'), findsNothing);
    expect(find.text('Stop'), findsOneWidget);
    expect(tester.takeException(), isNull);
    await tester.pumpWidget(const SizedBox.shrink());
  });

  testWidgets('a camera photo is added to the existing tutor image preview', (
    tester,
  ) async {
    late Directory directory;
    const png =
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=';
    final file = (await tester.runAsync(() async {
      directory = await Directory.systemTemp.createTemp('tutor-camera-test-');
      return File(
        '${directory.path}/photo.png',
      ).writeAsBytes(base64Decode(png));
    }))!;
    addTearDown(() async {
      await file.delete();
      await directory.delete();
    });
    const channel = MethodChannel('plugins.flutter.io/image_picker');
    final messenger =
        TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger;
    messenger.setMockMethodCallHandler(channel, (call) async => file.path);
    addTearDown(() => messenger.setMockMethodCallHandler(channel, null));
    final container = ProviderContainer(
      overrides: [
        examAccessProvider.overrideWith(
          (ref) => Stream.value(const ExamAccess()),
        ),
        studentSubjectsProvider.overrideWith((ref) => ['Mathematics']),
        curriculumLessonsProvider(
          'Mathematics',
        ).overrideWith((ref) async => []),
        tutorProvider.overrideWith(_TutorStub.new),
        talkToSamProvider.overrideWith(_IdleVoiceTutor.new),
      ],
    );
    addTearDown(container.dispose);
    await tester.pumpWidget(
      UncontrolledProviderScope(
        container: container,
        child: const MaterialApp(home: StudentAiTutorScreen()),
      ),
    );
    await tester.pump();
    await tester.pump();
    await tester.tap(find.byIcon(Icons.attach_file_rounded));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Take Photo'));
    await tester.pumpAndSettle();
    await tester.runAsync(() async {
      for (
        var attempt = 0;
        attempt < 100 && container.read(tutorProvider).chatImages.isEmpty;
        attempt++
      ) {
        await Future<void>.delayed(const Duration(milliseconds: 10));
        await tester.pump();
      }
    });
    await tester.pumpAndSettle();
    final images = container.read(tutorProvider).chatImages;
    expect(images, hasLength(1));
    expect(images.single.name, 'photo.png');
    expect(images.single.dataUrl.split(',').last, png);
    expect(find.byType(Image), findsOneWidget);
    expect(container.read(tutorProvider).sending, isFalse);
    expect(tester.takeException(), isNull);
    await tester.pumpWidget(const SizedBox.shrink());
  });

  for (final (label, method) in [
    ('Take Photo', 'pickImage'),
    ('Choose from Gallery', 'pickMultiImage'),
  ]) {
    testWidgets(
      'AI Tutor attachment offers $label and preserves cancellation',
      (tester) async {
        MethodCall? picked;
        const channel = MethodChannel('plugins.flutter.io/image_picker');
        final messenger =
            TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger;
        messenger.setMockMethodCallHandler(channel, (call) async {
          picked = call;
          return null;
        });
        addTearDown(() => messenger.setMockMethodCallHandler(channel, null));
        await tester.pumpWidget(
          ProviderScope(
            overrides: [
              examAccessProvider.overrideWith(
                (ref) => Stream.value(const ExamAccess()),
              ),
              studentSubjectsProvider.overrideWith((ref) => ['Mathematics']),
              curriculumLessonsProvider(
                'Mathematics',
              ).overrideWith((ref) async => []),
              tutorProvider.overrideWith(_TutorStub.new),
            ],
            child: const MaterialApp(home: StudentAiTutorScreen()),
          ),
        );
        await tester.pump();
        await tester.pump();
        await tester.tap(find.byIcon(Icons.attach_file_rounded));
        await tester.pumpAndSettle();
        expect(find.text('Take Photo'), findsOneWidget);
        expect(find.text('Choose from Gallery'), findsOneWidget);
        await tester.tap(find.text(label));
        await tester.pumpAndSettle();
        expect(picked?.method, method);
        if (method == 'pickImage') {
          expect(picked?.arguments['source'], 0);
        } else {
          expect(picked?.arguments['limit'], 6);
        }
        expect(find.text(r'What is \(1/2\)?'), findsOneWidget);
        expect(tester.takeException(), isNull);
        await tester.pumpWidget(const SizedBox.shrink());
      },
    );
  }

  testWidgets('AI Tutor shows camera permission errors without losing chat', (
    tester,
  ) async {
    const channel = MethodChannel('plugins.flutter.io/image_picker');
    final messenger =
        TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger;
    messenger.setMockMethodCallHandler(channel, (call) async {
      throw PlatformException(code: 'camera_access_denied');
    });
    addTearDown(() => messenger.setMockMethodCallHandler(channel, null));
    await tester.pumpWidget(
      ProviderScope(
        overrides: [
          examAccessProvider.overrideWith(
            (ref) => Stream.value(const ExamAccess()),
          ),
          studentSubjectsProvider.overrideWith((ref) => ['Mathematics']),
          curriculumLessonsProvider(
            'Mathematics',
          ).overrideWith((ref) async => []),
          tutorProvider.overrideWith(_TutorStub.new),
        ],
        child: const MaterialApp(home: StudentAiTutorScreen()),
      ),
    );
    await tester.pump();
    await tester.pump();
    await tester.tap(find.byIcon(Icons.attach_file_rounded));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Take Photo'));
    await tester.pumpAndSettle();
    expect(
      find.text(
        'Could not open the camera or photos. Check permissions and try again.',
      ),
      findsOneWidget,
    );
    expect(find.text(r'What is \(1/2\)?'), findsOneWidget);
    await tester.pumpWidget(const SizedBox.shrink());
  });

  testWidgets(
    'AI Tutor renders assistant math and preserves student text and voice action',
    (tester) async {
      await tester.pumpWidget(
        ProviderScope(
          overrides: [
            examAccessProvider.overrideWith(
              (ref) => Stream.value(const ExamAccess()),
            ),
            studentSubjectsProvider.overrideWith((ref) => ['Mathematics']),
            curriculumLessonsProvider(
              'Mathematics',
            ).overrideWith((ref) async => []),
            tutorProvider.overrideWith(_TutorStub.new),
          ],
          child: const MaterialApp(home: StudentAiTutorScreen()),
        ),
      );
      await tester.pump();
      await tester.pump();
      expect(find.byType(Math), findsOneWidget);
      expect(find.text(r'What is \(1/2\)?'), findsOneWidget);
      expect(find.text('Play Voice'), findsOneWidget);
      expect(tester.takeException(), isNull);
      await tester.pumpWidget(const SizedBox.shrink());
    },
  );

  testWidgets('Stop button ends the sending state', (tester) async {
    await tester.pumpWidget(
      ProviderScope(
        overrides: [
          examAccessProvider.overrideWith(
            (ref) => Stream.value(const ExamAccess()),
          ),
          studentSubjectsProvider.overrideWith((ref) => ['Mathematics']),
          curriculumLessonsProvider(
            'Mathematics',
          ).overrideWith((ref) async => []),
          tutorProvider.overrideWith(_SendingTutor.new),
        ],
        child: const MaterialApp(home: StudentAiTutorScreen()),
      ),
    );
    await tester.pump();
    await tester.pump();
    expect(find.text('Stop'), findsOneWidget);
    await tester.tap(find.text('Stop'));
    await tester.pump();
    expect(find.text('Stop'), findsNothing);
    expect(find.byIcon(Icons.send_rounded), findsOneWidget);
    await tester.pumpWidget(const SizedBox.shrink());
  });

  testWidgets('Sam lets a student review and edit a recording before sending', (
    tester,
  ) async {
    tester.view.physicalSize = const Size(320, 680);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.resetPhysicalSize);
    addTearDown(tester.view.resetDevicePixelRatio);
    final container = ProviderContainer(
      overrides: [
        examAccessProvider.overrideWith(
          (ref) => Stream.value(const ExamAccess()),
        ),
        studentSubjectsProvider.overrideWith((ref) => ['Mathematics']),
        dashboardProvider.overrideWith((ref) async => const DashboardData()),
        curriculumLessonsProvider(
          'Mathematics',
        ).overrideWith((ref) async => []),
        tutorProvider.overrideWith(_TutorStub.new),
        talkToSamProvider.overrideWith(_VoiceTutor.new),
      ],
    );
    addTearDown(container.dispose);
    await tester.pumpWidget(
      UncontrolledProviderScope(
        container: container,
        child: const MaterialApp(home: StudentAiTutorScreen()),
      ),
    );
    await tester.pump();
    await tester.pump();
    await tester.ensureVisible(find.text('Record'));
    await tester.tap(find.text('Record'));
    await tester.pump();
    await tester.tap(find.text('Finish'));
    await tester.pump();
    expect(find.text('Explain plants'), findsOneWidget);
    await tester.enterText(
      find.widgetWithText(TextField, 'Review your question'),
      'Explain roots',
    );
    await tester.ensureVisible(find.text('Send'));
    await tester.tap(find.text('Send'));
    await tester.pump();
    expect(
      (container.read(talkToSamProvider.notifier) as _VoiceTutor).sent,
      'Explain roots',
    );
    expect(tester.takeException(), isNull);
    await tester.pumpWidget(const SizedBox.shrink());
  });
}
