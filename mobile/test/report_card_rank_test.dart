import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';

import 'package:mobile/models/report_card.dart';
import 'package:mobile/screens/student/student_report_card_screen.dart';
import 'package:mobile/screens/student/student_leaderboard.dart';
import 'package:mobile/state/student_providers.dart';
import 'package:mobile/widgets/rank_badge.dart';
import 'package:mobile/widgets/rank_celebration.dart';

Map<String, dynamic> _cardJson({int? rank, bool pending = false}) => {
  'examId': 'e1',
  'examName': 'Annual Exam',
  'className': 'Class 8',
  'maxMarks': 100,
  'subjects': [
    {'subject': 'Mathematics', 'marks': 90, 'maxMarks': 100, 'percentage': 90, 'grade': 'A+', 'remarks': 'Great', 'teacherName': 'M'},
    {'subject': 'Telugu', 'marks': 80, 'maxMarks': 100, 'percentage': 80, 'grade': 'A', 'remarks': '', 'teacherName': 'T'},
  ],
  'total': 170,
  'maxTotal': 200,
  'percentage': 85,
  'grade': 'A',
  'rank': rank,
  'classSize': 5,
  'toppers': [
    {'rank': 1, 'name': 'Anu'},
    {'rank': 2, 'name': 'Bannu'},
  ],
  'celebrationPending': pending,
};

void main() {
  testWidgets('report card and leaderboard tabs work on a narrow phone', (tester) async {
    tester.view.physicalSize = const Size(320, 680);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.resetPhysicalSize);
    addTearDown(tester.view.resetDevicePixelRatio);
    var rank = 1;
    await tester.pumpWidget(ProviderScope(
      overrides: [reportCardsProvider.overrideWith((ref) async => ReportCardsData.fromJson({
        'leaderboardPending': true,
        'leaderboard': {
          'examName': 'Term 1', 'className': 'Class 8', 'ownRank': rank,
          'ownPercentage': 80, 'classSize': 2,
          'entries': [
            {'name': 'Banu', 'rank': 1, 'isSelf': false},
            {'name': 'Asha', 'rank': rank, 'isSelf': true},
          ],
        },
      }))],
      child: const MaterialApp(home: StudentReportCardScreen()),
    ));
    await tester.pumpAndSettle();
    expect(find.text('No report card yet'), findsOneWidget);
    await tester.tap(find.text('Leaderboard'));
    await tester.pumpAndSettle();
    expect(find.text('Class Leaderboard'), findsOneWidget);
    expect(find.text('1st of 2'), findsOneWidget);
    rank = 2;
    await tester.pump(const Duration(minutes: 1));
    await tester.pumpAndSettle();
    expect(find.text('2nd of 2'), findsOneWidget);
    expect(tester.takeException(), isNull);
    await tester.tap(find.text('Report Card').last);
    await tester.pumpAndSettle();
    expect(find.text('No report card yet'), findsOneWidget);
  });

  testWidgets('leaderboard shows private own score, shared ranks and pending results', (tester) async {
    final data = ReportCardsData.fromJson({
      'leaderboardPending': true,
      'leaderboard': {
        'examName': 'Term 1', 'className': 'Class 8', 'ownRank': 4,
        'ownPercentage': 72.5, 'classSize': 4,
        'entries': [
          {'name': 'Asha', 'rank': 1, 'isSelf': false},
          {'name': 'Banu', 'rank': 1, 'isSelf': false},
          {'name': 'Chitra', 'rank': 3, 'isSelf': false},
          {'name': 'Dee', 'rank': 4, 'isSelf': true},
        ],
      },
    });
    await tester.binding.setSurfaceSize(const Size(400, 1400));
    await tester.pumpWidget(MaterialApp(home: Scaffold(body: SingleChildScrollView(child: StudentLeaderboard(data: data)))));
    expect(find.text('Class Leaderboard'), findsOneWidget);
    expect(find.textContaining('newer exam'), findsOneWidget);
    expect(find.text('4th of 4'), findsOneWidget);
    expect(find.text('72.5%'), findsNWidgets(2));
    expect(find.text('Asha'), findsWidgets);
    expect(find.text('Banu'), findsWidgets);
    final avatars = find.byType(CircleAvatar);
    expect(find.descendant(of: avatars.at(0), matching: find.byIcon(Icons.workspace_premium)), findsOneWidget);
    expect(find.descendant(of: avatars.at(1), matching: find.byIcon(Icons.emoji_events_rounded)), findsOneWidget);
    expect(find.descendant(of: avatars.at(2), matching: find.byIcon(Icons.star_rounded)), findsOneWidget);
    expect(tester.takeException(), isNull);
    await tester.binding.setSurfaceSize(null);
  });

  test('ReportCardsData parses rank, toppers, celebration flag and badge', () {
    final data = ReportCardsData.fromJson({
      'reportCards': [_cardJson(rank: 1, pending: true)],
      'badge': {'rank': 1, 'examId': 'e1', 'examName': 'Annual Exam'},
    });
    expect(data.cards.single.rank, 1);
    expect(data.cards.single.celebrationPending, isTrue);
    expect(data.cards.single.toppers.map((t) => t.name), ['Anu', 'Bannu']);
    expect(data.badge?.rank, 1);
    expect(ReportCardsData.fromJson({'reportCards': []}).badge, isNull);
  });

  testWidgets('RankBadge renders all three ranks and animates without errors', (tester) async {
    await tester.pumpWidget(
      const MaterialApp(
        home: Scaffold(
          body: Row(children: [RankBadge(rank: 1), RankBadge(rank: 2), RankBadge(rank: 3, animated: false)]),
        ),
      ),
    );
    await tester.pump(const Duration(milliseconds: 600));
    expect(find.byType(RankBadge), findsNWidgets(3));
    expect(tester.takeException(), isNull);
  });

  testWidgets('RankCelebration runs its particle show and closes on tap', (tester) async {
    var closed = false;
    await tester.binding.setSurfaceSize(const Size(400, 800));
    await tester.pumpWidget(
      MaterialApp(
        home: RankCelebration(rank: 1, name: 'Bunny', className: 'Class 9', examName: 'Annual Exam', onClose: () => closed = true),
      ),
    );
    for (var i = 0; i < 40; i++) {
      await tester.pump(const Duration(milliseconds: 100));
    }
    expect(find.textContaining('Congratulations, Bunny'), findsOneWidget);
    expect(find.textContaining('1st Rank'), findsOneWidget);
    expect(tester.takeException(), isNull);
    await tester.tap(find.text('Continue'));
    expect(closed, isTrue);
    // Let the ticker finish before teardown.
    await tester.pumpWidget(const SizedBox.shrink());
    await tester.binding.setSurfaceSize(null);
  });

  testWidgets('ReportCardSheet shows the rank pill for students and real rank for teachers', (tester) async {
    await tester.binding.setSurfaceSize(const Size(420, 1600));
    await tester.pumpWidget(
      MaterialApp(
        home: Scaffold(
          body: SingleChildScrollView(child: ReportCardSheet(card: ReportCard.fromJson(_cardJson(rank: 2)), studentName: 'Bannu')),
        ),
      ),
    );
    expect(find.text('2nd in Class 8'), findsOneWidget);
    expect(find.textContaining('Class Toppers'), findsOneWidget);

    await tester.pumpWidget(
      MaterialApp(
        home: Scaffold(
          body: SingleChildScrollView(
            child: ReportCardSheet(card: ReportCard.fromJson(_cardJson(rank: 4)), studentName: 'Dee', teacherView: true),
          ),
        ),
      ),
    );
    expect(find.text('4 of 5'), findsOneWidget);

    await tester.pumpWidget(
      MaterialApp(
        home: Scaffold(
          body: SingleChildScrollView(child: ReportCardSheet(card: ReportCard.fromJson(_cardJson()), studentName: 'Dee')),
        ),
      ),
    );
    expect(find.textContaining('in Class 8'), findsNothing);
    await tester.binding.setSurfaceSize(null);
  });
}
