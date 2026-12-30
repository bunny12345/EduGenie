import 'dart:async';

import 'package:dio/dio.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:mobile/models/dashboard.dart';
import 'package:mobile/models/session.dart';
import 'package:mobile/screens/student/student_games_screen.dart';
import 'package:mobile/services/api_client.dart';
import 'package:mobile/services/student_api_service.dart';
import 'package:mobile/services/chat_api_service.dart';
import 'package:mobile/services/support_api_service.dart';
import 'package:mobile/state/session_provider.dart';
import 'package:mobile/state/student_providers.dart';
import 'package:mobile/state/student_page_preload.dart';
import 'package:mobile/state/tutor_providers.dart';

class _Session extends SessionNotifier {
  @override
  Future<Session?> build() async =>
      const Session(role: 'student', userId: 'student-a', token: 'fixture');

  void select(String id) => state = AsyncData(
    Session(role: 'student', userId: id, token: 'fixture-$id'),
  );
}

void main() {
  late ProviderContainer container;
  late Dio dio;
  late _Session session;
  late List<RequestOptions> requests;
  Completer<void>? gate;
  var gameTitle = 'Flashcards';
  var activeRequests = 0;
  var maximumRequests = 0;
  var unitLessons = <Map<String, dynamic>>[];
  var exams = <Map<String, dynamic>>[];

  setUp(() async {
    requests = [];
    gate = null;
    gameTitle = 'Flashcards';
    activeRequests = 0;
    maximumRequests = 0;
    unitLessons = [];
    exams = [];
    dio = Dio();
    dio.interceptors.add(InterceptorsWrapper(
      onRequest: (options, handler) async {
        requests.add(options);
        activeRequests++;
        if (activeRequests > maximumRequests) maximumRequests = activeRequests;
        await gate?.future;
        handler.resolve(Response(
          requestOptions: options, statusCode: 200,
          data: {
            'success': true, 'score': 400, 'trees': <dynamic>[],
            'homework': [], 'tests': [], 'subjects': [], 'events': [],
            'resources': [], 'cards': [], 'tickets': [], 'lessons': [],
            'nextOffset': null, 'path': null, 'exams': exams,
            'preferences': <String, dynamic>{}, 'summary': <String, dynamic>{},
            'devices': 0,
            'games': [
              {'gameKey': 'flashcards', 'title': gameTitle, 'status': 'live'},
            ],
            if (options.path == '/curriculum/lessons') 'lessons': unitLessons,
          },
        ));
        activeRequests--;
      },
    ));
    session = _Session();
    container = ProviderContainer(overrides: [
      sessionProvider.overrideWith(() => session),
      studentApiServiceProvider.overrideWithValue(StudentApiService(ApiClient(dio: dio))),
      supportApiServiceProvider.overrideWithValue(SupportApiService(ApiClient(dio: dio))),
      chatApiServiceProvider.overrideWithValue(ChatApiService(ApiClient(dio: dio))),
      dashboardProvider.overrideWith((ref) async => DashboardData.fromJson({
        'classTeachers': [{'id': 'teacher', 'name': 'Teacher', 'subject': 'Science'}],
      })),
    ]);
    await container.read(sessionProvider.future);
  });

  tearDown(() {
    container.dispose();
    dio.close();
  });

  final pages = <String, FutureProvider<Object?>>{
    'orchard': orchardProvider,
    'tree': orchardTreeProvider('science'),
    'learning report': learningScoreProvider,
    'games': gamesCatalogProvider,
    'homework': homeworkProvider,
    'tests': testsProvider,
    'progress': progressProvider,
    'rewards': rewardsProvider,
    'calendar': calendarEventsProvider,
    'library': libraryProvider,
    'visual learning': visualLessonsProvider,
    'settings': settingsProvider,
    'report cards': reportCardsProvider,
    'attendance': studentAttendanceProvider,
    'leave': studentLeaveProvider,
    'timetable': studentTimetableProvider(null),
    'notifications': notificationPreviewProvider,
    'support': studentSupportTicketsProvider,
    'flashcards': flashcardOverviewProvider,
    'quiz units': quizRushOverviewProvider,
    'curriculum units': curriculumLessonsProvider('Science'),
  };
  for (final entry in pages.entries) {
    final provider = entry.value;
    test('recent ${entry.key} data survives navigation but refresh still fetches', () async {
      final first = container.listen(provider, (_, _) {});
      await container.read(provider.future);
      expect(requests, hasLength(1));
      first.close();
      await container.pump();

      final reopened = container.listen(provider, (_, _) {});
      expect(container.read(provider).hasValue, isTrue);
      expect(requests, hasLength(1));
      gate = Completer<void>();
      container.invalidate(provider);
      expect(container.read(provider).value, isNotNull);
      final refreshed = container.read(provider.future);
      gate!.complete();
      await refreshed;
      expect(requests, hasLength(2));
      reopened.close();
    });
  }

  test('retained orchard data is cleared when the signed-in student changes', () async {
    final sub = container.listen(orchardProvider, (_, _) {});
    await container.read(orchardProvider.future);
    session.select('student-b');
    final next = container.read(orchardProvider);
    expect(next.isLoading, isTrue);
    expect(next.when(data: (_) => 'old-data', error: (_, _) => 'error', loading: () => 'loading'), 'loading');
    await container.read(orchardProvider.future);
    expect(requests.last.queryParameters['studentId'], 'student-b');
    sub.close();
  });

  testWidgets('arcade revisit shows retained cards while fetching new data', (tester) async {
    Widget host(bool open) => UncontrolledProviderScope(
      container: container,
      child: MaterialApp(home: open ? const StudentGamesScreen() : const SizedBox()),
    );
    await tester.pumpWidget(host(true));
    await tester.pumpAndSettle();
    expect(find.text('Flashcards'), findsOneWidget);
    expect(requests, hasLength(1));
    await tester.pumpWidget(host(false));
    await tester.pumpAndSettle();
    expect(find.byType(StudentGamesScreen), findsNothing);

    gate = Completer<void>();
    gameTitle = 'New Flashcards';
    await tester.pumpWidget(host(true));
    await tester.pump(const Duration(milliseconds: 50));
    expect(container.read(gamesCatalogProvider).isRefreshing, isTrue);
    expect(find.text('Flashcards'), findsOneWidget);
    expect(requests, hasLength(2));
    gate!.complete();
    await tester.pumpAndSettle();
    expect(find.text('New Flashcards'), findsOneWidget);
    await tester.pumpWidget(host(false));
    await tester.pump(const Duration(minutes: 30));
    expect(container.read(gamesCatalogProvider).value?.single.title, 'New Flashcards');
  });

  testWidgets('opening a retained page after account change never renders the old catalog', (tester) async {
    Widget host(bool open) => UncontrolledProviderScope(
      container: container,
      child: MaterialApp(home: open ? const StudentGamesScreen() : const SizedBox()),
    );
    await tester.pumpWidget(host(true));
    await tester.pumpAndSettle();
    await tester.pumpWidget(host(false));
    await tester.pumpAndSettle();
    gate = Completer<void>();
    session.select('student-b');
    await tester.pumpWidget(host(true));
    await tester.pump(const Duration(milliseconds: 50));
    expect(find.text('Flashcards'), findsNothing);
    expect(requests, hasLength(2));
    gameTitle = 'New student games';
    gate!.complete();
    await tester.pumpAndSettle();
    expect(find.text('New student games'), findsOneWidget);
    await tester.pumpWidget(const SizedBox());
  });

  test('a load that finishes after leaving the page is kept for the next visit', () async {
    gate = Completer<void>();
    final sub = container.listen(orchardProvider, (_, _) {});
    sub.close();
    await container.pump();
    expect(container.exists(orchardProvider), isTrue);
    gate!.complete();
    await pumpEventQueue();
    expect(container.exists(orchardProvider), isTrue);
    expect(container.read(orchardProvider).hasValue, isTrue);
    expect(requests, hasLength(1));
  });

  test('a failed load is not retained', () async {
    dio.interceptors.insert(0, InterceptorsWrapper(
      onRequest: (options, handler) => handler.reject(
        DioException(requestOptions: options, message: 'offline'),
      ),
    ));
    final sub = container.listen(learningScoreProvider, (_, _) {});
    await pumpEventQueue();
    expect(container.read(learningScoreProvider).hasError, isTrue);
    sub.close();
    await container.pump();
    expect(container.exists(learningScoreProvider), isFalse);
  });

  test('a failed refresh preserves the successful snapshot after leaving', () async {
    final sub = container.listen(studentAttendanceProvider, (_, _) {});
    await container.read(studentAttendanceProvider.future);
    dio.interceptors.insert(0, InterceptorsWrapper(
      onRequest: (options, handler) => handler.reject(
        DioException(requestOptions: options, message: 'offline'),
      ),
    ));
    container.invalidate(studentAttendanceProvider);
    await expectLater(container.read(studentAttendanceProvider.future), throwsA(isA<Exception>()));
    sub.close();
    await container.pump();
    expect(container.exists(studentAttendanceProvider), isTrue);
    expect(container.read(studentAttendanceProvider).hasValue, isTrue);
    expect(container.read(studentAttendanceProvider).hasError, isTrue);
  });

  test('preloading shares pending reads, limits concurrency to two and stops after account change', () async {
    gate = Completer<void>();
    final preload = preloadStudentPages(container, () => true);
    await pumpEventQueue();
    expect(requests, hasLength(2));
    final opened = container.read(orchardProvider.future);
    final cancelled = expectLater(opened, throwsA(isA<StateError>()));
    await pumpEventQueue();
    expect(requests, hasLength(2));
    session.select('student-b');
    gate!.complete();
    await preload;
    await cancelled;
    expect(requests, hasLength(2));
    expect(requests.every((request) => request.method == 'GET'), isTrue);
  });

  test('the complete preload queue stays read-only and bounded, including late-discovered units', () async {
    gate = Completer<void>();
    final pending = preloadStudentPages(container, () => true);
    await pumpEventQueue();
    expect(requests, hasLength(2));
    gate!.complete();
    await pending;
    expect(maximumRequests, 2);
    expect(requests.length, greaterThan(16));
    expect(requests.every((request) => request.method == 'GET'), isTrue);
    expect(container.read(curriculumLessonsProvider('Science')).hasValue, isTrue);
  });

  for (final blocked in [false, true]) {
    test('sign-in prepares every accessible Unit without selection (exam blocked: $blocked)', () async {
      unitLessons = [
        {'id': 'plants', 'title': 'Plants', 'subject': 'Science'},
        {'id': 'light', 'title': 'Light', 'subject': 'Science'},
      ];
      if (blocked) exams = [{'testId': 'strict-exam'}];
      await preloadStudentPages(container, () => true);
      final posts = requests.where((request) => request.method != 'GET').toList();
      expect(posts.map((request) => request.path).toList(), blocked ? [] : [
        '/chat/mastery-path/plants?pathVersion=3',
        '/chat/mastery-path/light?pathVersion=3',
      ]);
      expect(posts.every((request) => request.data['action'] == 'prepare'), isTrue);
      expect(maximumRequests, lessThanOrEqualTo(2));
    });
  }

  test('sign-in prepares Units before unrelated page preloads finish', () async {
    unitLessons = [{'id': 'plants', 'title': 'Plants', 'subject': 'Science'}];
    final otherPages = Completer<void>();
    dio.interceptors.insert(0, InterceptorsWrapper(
      onRequest: (options, handler) async {
        if (options.path == '/orchard' || options.path == '/progress/learning-score') {
          await otherPages.future;
        }
        handler.next(options);
      },
    ));
    final pending = preloadStudentPages(container, () => true);
    try {
      await pumpEventQueue();
      expect(requests.any((request) => request.path == '/chat/mastery-path/plants?pathVersion=3'), isTrue);
    } finally {
      otherPages.complete();
      await pending;
    }
  });

  test('changing accounts during Mastery preparation cancels it and skips subsequent Units', () async {
    unitLessons = [
      {'id': 'plants', 'title': 'Plants', 'subject': 'Science'},
      {'id': 'light', 'title': 'Light', 'subject': 'Science'},
    ];
    final posts = <RequestOptions>[];
    dio.interceptors.insert(0, InterceptorsWrapper(
      onRequest: (options, handler) {
        if (options.method == 'POST') {
          posts.add(options);
          session.select('student-b');
        }
        handler.next(options);
      },
    ));
    await preloadStudentPages(container, () => true);
    expect(posts, hasLength(1));
    expect(posts.single.path, contains('/plants?'));
    expect(posts.single.cancelToken?.isCancelled, isTrue);
  });

  test('signing out releases retained page data', () async {
    await container.read(gamesCatalogProvider.future);
    session.state = const AsyncData(null);
    await container.pump();
    expect(container.read(gamesCatalogProvider).hasError, isTrue);
    await container.pump();
    expect(container.exists(gamesCatalogProvider), isFalse);
  });
}
