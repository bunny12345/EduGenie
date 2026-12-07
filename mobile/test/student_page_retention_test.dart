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
import 'package:mobile/state/session_provider.dart';
import 'package:mobile/state/student_providers.dart';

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

  setUp(() async {
    requests = [];
    gate = null;
    gameTitle = 'Flashcards';
    dio = Dio();
    dio.interceptors.add(InterceptorsWrapper(
      onRequest: (options, handler) async {
        requests.add(options);
        await gate?.future;
        handler.resolve(Response(
          requestOptions: options, statusCode: 200,
          data: {
            'success': true, 'score': 400, 'trees': <dynamic>[],
            'games': [
              {'gameKey': 'flashcards', 'title': gameTitle, 'status': 'live'},
            ],
          },
        ));
      },
    ));
    session = _Session();
    container = ProviderContainer(overrides: [
      sessionProvider.overrideWith(() => session),
      studentApiServiceProvider.overrideWithValue(StudentApiService(ApiClient(dio: dio))),
      dashboardProvider.overrideWith((ref) async => DashboardData.fromJson({})),
    ]);
    await container.read(sessionProvider.future);
  });

  tearDown(() {
    container.dispose();
    dio.close();
  });

  for (final provider in [orchardProvider, learningScoreProvider, gamesCatalogProvider]) {
    test('recent ${provider.name ?? provider.runtimeType} data survives navigation but refresh still fetches', () async {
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

  test('signing out releases retained page data', () async {
    await container.read(gamesCatalogProvider.future);
    session.state = const AsyncData(null);
    await container.pump();
    expect(container.read(gamesCatalogProvider).hasError, isTrue);
    await container.pump();
    expect(container.exists(gamesCatalogProvider), isFalse);
  });
}
