import 'package:dio/dio.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:mobile/models/curriculum_lesson.dart';
import 'package:mobile/screens/student/unit_mastery_path.dart';
import 'package:mobile/services/api_client.dart';
import 'package:mobile/services/chat_api_service.dart';
import 'package:mobile/state/tutor_providers.dart';

class _MasteryApi extends ChatApiService {
  _MasteryApi(super.client);

  Map<String, dynamic>? submitted;
  final path = <String, dynamic>{
    'version': 4,
    'completed': 4,
    'total': 5,
    'final': true,
    'concepts': ['One', 'Two', 'Three'],
    'step': {
      'title': 'Apply the idea',
      'question': 'Explain the ray diagram.',
      'teach': '',
      'written': true,
    },
    'turns': [],
  };

  @override
  Future<Map<String, dynamic>?> unitMasteryPath(String lessonId, {
    Map<String, dynamic>? action, CancelToken? cancelToken,
  }) async {
    expect(lessonId, 'lenses');
    if (action == null) return path;
    submitted = action;
    return {...path, 'completed': 5, 'mastered': true, 'orchardCredited': true, 'step': null};
  }
}

void main() {
  testWidgets('resumes a Unit final challenge and shows the badge after a passing answer', (tester) async {
    final api = _MasteryApi(ApiClient());
    await tester.pumpWidget(ProviderScope(
      overrides: [chatApiServiceProvider.overrideWithValue(api)],
      child: MaterialApp(home: Scaffold(body: UnitMasteryPath(
        unit: const CurriculumLesson(id: 'lenses', title: 'Lenses', subject: 'Physics'),
        onAskSam: () {},
      ))),
    ));
    await tester.pumpAndSettle();
    expect(find.text('FINAL CHALLENGE · 2 OF 2'), findsOneWidget);
    expect(tester.widget<LinearProgressIndicator>(find.byType(LinearProgressIndicator)).value, .8);
    expect(find.text('Try writing this by hand and sending a photo of your work. You can also type it.'), findsOneWidget);
    await tester.enterText(find.byType(TextField), 'The rays converge.');
    await tester.pumpAndSettle();
    await tester.ensureVisible(find.text('Check my answer'));
    await tester.tap(find.text('Check my answer'));
    await tester.pumpAndSettle();
    expect(api.submitted, {'action': 'answer', 'version': 4, 'answer': 'The rays converge.'});
    expect(find.text('🏅 Unit Mastered'), findsOneWidget);
    expect(find.text('This Unit’s Orchard roots grew.'), findsOneWidget);
  });
}
