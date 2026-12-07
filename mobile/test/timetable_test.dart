import 'package:flutter/cupertino.dart';
import 'package:flutter/material.dart';
import 'package:flutter/foundation.dart' show SynchronousFuture;
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:intl/intl.dart';
import 'package:mobile/screens/student/student_services_screen.dart';
import 'package:mobile/screens/student/student_timetable_screen.dart';
import 'package:mobile/screens/teacher/teacher_timetable_tab.dart';
import 'package:mobile/services/api_client.dart';
import 'package:mobile/services/student_api_service.dart';
import 'package:mobile/services/teacher_api_service.dart';
import 'package:mobile/state/student_providers.dart';
import 'package:mobile/models/session.dart';
import 'package:mobile/state/session_provider.dart';
import 'package:mobile/state/teacher_providers.dart';
import 'package:mobile/widgets/guided_highlight.dart';
import 'package:mobile/widgets/timetable_week.dart';

class _StudentSession extends SessionNotifier {
  @override
  Future<Session?> build() => SynchronousFuture(const Session(role: 'student', userId: 'fixture', token: 'fixture'));
}

class _Schedule {
  Map<String, dynamic>? saved;
  Map<String, dynamic> get snapshot => {
    'success': true,
    'classes': ['Class 8'],
    'className': 'Class 8',
    'period': {'startDate': '2026-01-01', 'endDate': '2026-12-31'},
    'date': '2026-03-02',
    'subjects': ['Science'],
    'version': 1,
    'days': [
      {'date': '2026-03-02', 'inPeriod': true, 'scope': saved?['scope'], 'slots': saved?['slots'] ?? []},
    ],
  };
}

class _TeacherApi extends TeacherApiService {
  final _Schedule schedule;
  _TeacherApi(this.schedule) : super(ApiClient());

  @override
  Future<Map<String, dynamic>> getTimetable({String? className, String? date}) async => schedule.snapshot;

  @override
  Future<void> saveTimetable(Map<String, dynamic> body) async {
    schedule.saved = body;
  }
}

class _StudentApi extends StudentApiService {
  final _Schedule schedule;
  _StudentApi(this.schedule) : super(ApiClient());

  @override
  Future<Map<String, dynamic>> getTimetable({String? date}) async => schedule.snapshot;
}

class _StudentWeekApi extends StudentApiService {
  _StudentWeekApi() : super(ApiClient());

  @override
  Future<Map<String, dynamic>> getTimetable({String? date}) async {
    final today = DateTime.now().toUtc().add(const Duration(hours: 5, minutes: 30));
    final selected = date == null ? today : DateTime.parse(date);
    final first = DateTime(selected.year, selected.month, selected.day - 6);
    return {
      'className': 'Class 8',
      'period': {'startDate': '2020-01-01', 'endDate': '2099-12-31'},
      'date': DateFormat('yyyy-MM-dd').format(selected),
      'days': List.generate(7, (index) => {
        'date': DateFormat('yyyy-MM-dd').format(first.add(Duration(days: index))),
        'inPeriod': true,
        'slots': <Map<String, String>>[],
      }),
    };
  }
}

Finder _timeField(String label) => find.byWidgetPredicate(
  (widget) => widget is TextField && widget.decoration?.labelText == label,
);

Future<void> _tapVisible(WidgetTester tester, Finder finder) async {
  await tester.ensureVisible(finder);
  await tester.pumpAndSettle();
  await tester.tap(finder);
  await tester.pumpAndSettle();
}

Future<void> _pickTime(WidgetTester tester, String label, int hour, [int minute = 0]) async {
  await _tapVisible(tester, _timeField(label));
  final picker = tester.widget<CupertinoDatePicker>(find.byType(CupertinoDatePicker));
  picker.onDateTimeChanged(DateTime(2026, 3, 2, hour, minute));
  await tester.tap(find.text('Done'));
  await tester.pumpAndSettle();
}

Future<void> _openEditor(WidgetTester tester, _Schedule schedule, {double width = 360, double height = 640, double scale = 1, bool reduceMotion = false}) async {
  tester.view.physicalSize = Size(width, height);
  tester.view.devicePixelRatio = 1;
  addTearDown(tester.view.resetPhysicalSize);
  addTearDown(tester.view.resetDevicePixelRatio);
  await tester.pumpWidget(ProviderScope(
    overrides: [teacherApiServiceProvider.overrideWithValue(_TeacherApi(schedule))],
    child: MaterialApp(
      builder: (context, child) => MediaQuery(
        data: MediaQuery.of(context).copyWith(textScaler: TextScaler.linear(scale), disableAnimations: reduceMotion),
        child: child!,
      ),
      home: const Scaffold(body: TeacherTimetableTab()),
    ),
  ));
  await tester.pumpAndSettle();
  for (var attempt = 0; attempt < 5 && find.text('Edit day').hitTestable().evaluate().isEmpty; attempt++) {
    await tester.drag(find.byType(ListView).first, const Offset(0, -500));
    await tester.pumpAndSettle();
  }
  await tester.tap(find.text('Edit day'));
  await tester.pumpAndSettle();
}

Future<void> _selectScope(WidgetTester tester) async {
  await _tapVisible(tester, find.byType(DropdownButtonFormField<String>).last);
  await tester.tap(find.text('This weekday throughout this month').last);
  await tester.pumpAndSettle();
}

void _expectGuided(WidgetTester tester, Finder field) {
  expect(field.hitTestable(), findsOneWidget);
  final highlight = find.ancestor(of: field, matching: find.byType(GuidedHighlight)).first;
  expect(tester.widget<GuidedHighlight>(highlight).active, isTrue);
}

void main() {
  testWidgets('student schedule reveals today, allows swiping, and does not mark another week', (tester) async {
    tester.view.physicalSize = const Size(320, 640);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.resetPhysicalSize);
    addTearDown(tester.view.resetDevicePixelRatio);
    await tester.pumpWidget(ProviderScope(
      overrides: [sessionProvider.overrideWith(_StudentSession.new), studentApiServiceProvider.overrideWithValue(_StudentWeekApi())],
      child: const MaterialApp(home: StudentTimetableScreen()),
    ));
    await tester.pumpAndSettle();
    expect(tester.getSize(find.byType(TimetableHeading)).height, lessThan(120));
    expect(find.text('Today').hitTestable(), findsOneWidget);
    expect(tester.widget<GuidedHighlight>(find.byType(GuidedHighlight)).active, isTrue);
    final week = find.byType(TimetableWeek);
    final scroll = find.descendant(of: week, matching: find.byType(SingleChildScrollView));
    final controller = tester.widget<SingleChildScrollView>(scroll).controller!;
    final initialOffset = controller.offset;
    expect(initialOffset, greaterThan(0));
    await tester.drag(scroll, const Offset(250, 0));
    await tester.pumpAndSettle();
    expect(controller.offset, lessThan(initialOffset));
    await tester.tap(find.byTooltip('Next week'));
    await tester.pumpAndSettle();
    expect(find.text('Today'), findsNothing);
    expect(tester.takeException(), isNull);
  });

  testWidgets('today border pulses briefly when animations are enabled', (tester) async {
    await tester.pumpWidget(ProviderScope(
      overrides: [sessionProvider.overrideWith(_StudentSession.new), studentApiServiceProvider.overrideWithValue(_StudentWeekApi())],
      child: const MaterialApp(home: StudentTimetableScreen()),
    ));
    await tester.pump();
    final builder = tester.widget<AnimatedBuilder>(find.descendant(
      of: find.byType(GuidedHighlight),
      matching: find.byType(AnimatedBuilder),
    ));
    final pulse = builder.animation as Animation<double>;
    final initial = pulse.value;
    await tester.pump(const Duration(milliseconds: 450));
    expect(pulse.value, greaterThan(initial));
    await tester.pumpAndSettle();
    expect(pulse.isAnimating, isFalse);
  });

  testWidgets('teacher heading is compact and leaves week controls visible', (tester) async {
    tester.view.physicalSize = const Size(320, 640);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.resetPhysicalSize);
    addTearDown(tester.view.resetDevicePixelRatio);
    await tester.pumpWidget(ProviderScope(
      overrides: [teacherApiServiceProvider.overrideWithValue(_TeacherApi(_Schedule()))],
      child: const MaterialApp(home: Scaffold(body: TeacherTimetableTab())),
    ));
    await tester.pumpAndSettle();
    expect(tester.getSize(find.byType(TimetableHeading)).height, lessThan(120));
    expect(find.byTooltip('Next week').hitTestable(), findsOneWidget);
    expect(tester.takeException(), isNull);
  });

  testWidgets('teacher overview shows the timetable without the subject drag panel', (tester) async {
    tester.view.physicalSize = const Size(360, 640);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.resetPhysicalSize);
    addTearDown(tester.view.resetDevicePixelRatio);
    await tester.pumpWidget(ProviderScope(
      overrides: [teacherApiServiceProvider.overrideWithValue(_TeacherApi(_Schedule()))],
      child: const MaterialApp(home: Scaffold(body: TeacherTimetableTab())),
    ));
    await tester.pumpAndSettle();
    expect(find.text('Registered subjects'), findsNothing);
    expect(find.byType(LongPressDraggable<String>), findsNothing);
    expect(find.byType(DragTarget<String>), findsNothing);
    expect(find.text('Edit day').hitTestable(), findsOneWidget);
    expect(tester.takeException(), isNull);
  });

  testWidgets('day editor retains registered subjects and drag-to-swap', (tester) async {
    final schedule = _Schedule()..saved = {
      'scope': 'year',
      'slots': [
        {'subject': 'Mathematics', 'start': '09:00', 'end': '10:00'},
        {'subject': 'Science', 'start': '10:00', 'end': '11:00'},
      ],
    };
    await _openEditor(tester, schedule, height: 900);
    expect(find.text('Add a registered subject'), findsOneWidget);
    expect(find.widgetWithText(ActionChip, 'Science'), findsOneWidget);
    final handles = find.byType(LongPressDraggable<int>);
    final targets = find.byType(DragTarget<int>);
    expect(handles, findsNWidgets(2));
    final gesture = await tester.startGesture(tester.getCenter(handles.first));
    await tester.pump(const Duration(milliseconds: 600));
    await gesture.moveTo(tester.getCenter(targets.last));
    await tester.pump();
    await gesture.up();
    await tester.pumpAndSettle();
    expect(tester.widget<TextField>(_timeField('Subject').first).controller!.text, 'Science');
    expect(tester.widget<TextField>(_timeField('Subject').last).controller!.text, 'Mathematics');
    await _selectScope(tester);
    await tester.tap(find.text('Save schedule'));
    await tester.pumpAndSettle();
    expect(schedule.saved!['slots'], [
      {'subject': 'Science', 'start': '09:00', 'end': '10:00'},
      {'subject': 'Mathematics', 'start': '10:00', 'end': '11:00'},
    ]);
  });

  testWidgets('compact headings and today highlight work with large text and reduced motion', (tester) async {
    tester.view.physicalSize = const Size(320, 700);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.resetPhysicalSize);
    addTearDown(tester.view.resetDevicePixelRatio);
    await tester.pumpWidget(ProviderScope(
      overrides: [sessionProvider.overrideWith(_StudentSession.new), studentApiServiceProvider.overrideWithValue(_StudentWeekApi())],
      child: MaterialApp(
        builder: (context, child) => MediaQuery(
          data: MediaQuery.of(context).copyWith(
            textScaler: const TextScaler.linear(2),
            disableAnimations: true,
            accessibleNavigation: true,
          ),
          child: child!,
        ),
        home: const StudentTimetableScreen(),
      ),
    ));
    await tester.pumpAndSettle();
    await tester.drag(find.byType(ListView), const Offset(0, -450));
    await tester.pumpAndSettle();
    expect(find.text('Today'), findsOneWidget);
    expect(tester.widget<GuidedHighlight>(find.byType(GuidedHighlight)).active, isTrue);
    expect(tester.takeException(), isNull);
  });

  testWidgets('one-hour default follows the start time and preserves a manually edited end', (tester) async {
    final schedule = _Schedule();
    await _openEditor(tester, schedule);
    await _tapVisible(tester, find.text('Science').last);
    _expectGuided(tester, _timeField('From'));
    await _pickTime(tester, 'From', 16);
    expect(tester.widget<TextField>(_timeField('To')).controller!.text, '17:00');
    await _tapVisible(tester, _timeField('To'));
    await tester.tap(find.text('Cancel').last);
    await tester.pumpAndSettle();
    await _pickTime(tester, 'From', 14);
    expect(tester.widget<TextField>(_timeField('To')).controller!.text, '15:00');
    await _pickTime(tester, 'From', 16);
    await _pickTime(tester, 'To', 16, 30);
    await _pickTime(tester, 'From', 15);
    expect(tester.widget<TextField>(_timeField('To')).controller!.text, '16:30');
    await _selectScope(tester);
    await tester.tap(find.text('Save schedule'));
    await tester.pumpAndSettle();
    expect((schedule.saved!['slots'] as List).single,
      {'subject': 'Science', 'start': '15:00', 'end': '16:30'});
  });

  testWidgets('invalid end and missing scope guide the teacher to the exact field', (tester) async {
    final schedule = _Schedule();
    await _openEditor(tester, schedule);
    await _tapVisible(tester, find.text('Science').last);
    await tester.tap(find.text('Save schedule'));
    await tester.pumpAndSettle();
    final scope = find.byType(DropdownButtonFormField<String>).last;
    _expectGuided(tester, scope);
    expect(find.text('Choose how long this change should apply.'), findsOneWidget);
    await _selectScope(tester);
    await _pickTime(tester, 'To', 8);
    await tester.tap(find.text('Save schedule'));
    await tester.pumpAndSettle();
    _expectGuided(tester, _timeField('To'));
    expect(find.text('Choose an end time after the start time.'), findsOneWidget);
    expect(schedule.saved, isNull);
    await _pickTime(tester, 'To', 10);
    await tester.tap(find.text('Save schedule'));
    await tester.pumpAndSettle();
    expect(schedule.saved, isNotNull);
  });

  testWidgets('late starts explain the same-day limit and allow a shorter class', (tester) async {
    final schedule = _Schedule();
    await _openEditor(tester, schedule);
    await _tapVisible(tester, find.text('Science').last);
    await _pickTime(tester, 'From', 23, 30);
    _expectGuided(tester, _timeField('To'));
    expect(find.textContaining('cannot end after midnight'), findsOneWidget);
    await _pickTime(tester, 'To', 23, 45);
    await _selectScope(tester);
    await tester.tap(find.text('Save schedule'));
    await tester.pumpAndSettle();
    expect((schedule.saved!['slots'] as List).single,
      {'subject': 'Science', 'start': '23:30', 'end': '23:45'});
  });

  testWidgets('missing subjects and overlapping lessons point to the relevant row', (tester) async {
    final schedule = _Schedule();
    await _openEditor(tester, schedule);
    await _tapVisible(tester, find.text('Add class or break'));
    await _selectScope(tester);
    await tester.tap(find.text('Save schedule'));
    await tester.pumpAndSettle();
    final subject = _timeField('Subject');
    _expectGuided(tester, subject);
    expect(find.text('Enter a subject or break name.'), findsOneWidget);
    await tester.enterText(subject, 'Mathematics');
    await tester.pumpAndSettle();
    await _tapVisible(tester, find.text('Science').last);
    final start = _timeField('From').last;
    await _tapVisible(tester, start);
    final picker = tester.widget<CupertinoDatePicker>(find.byType(CupertinoDatePicker));
    picker.onDateTimeChanged(DateTime(2026, 3, 2, 9, 30));
    await tester.tap(find.text('Done'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Save schedule'));
    await tester.pumpAndSettle();
    _expectGuided(tester, start);
    expect(find.textContaining('This overlaps Mathematics'), findsOneWidget);
    expect(schedule.saved, isNull);
  });

  testWidgets('validation is visible on a small screen with large text and reduced motion', (tester) async {
    final schedule = _Schedule();
    await _openEditor(tester, schedule, width: 320, scale: 2, reduceMotion: true);
    await _tapVisible(tester, find.text('Science').last);
    await _selectScope(tester);
    await _pickTime(tester, 'To', 8);
    await tester.tap(find.text('Save schedule'));
    await tester.pumpAndSettle();
    _expectGuided(tester, _timeField('To'));
    expect(find.text('Choose an end time after the start time.').hitTestable(), findsOneWidget);
    expect(tester.takeException(), isNull);
  });

  testWidgets('long Unicode subject names are guided before backend validation', (tester) async {
    final schedule = _Schedule();
    await _openEditor(tester, schedule);
    await _tapVisible(tester, find.text('Add class or break'));
    await tester.enterText(_timeField('Subject'), '😀' * 51);
    await tester.pumpAndSettle();
    await _selectScope(tester);
    await tester.tap(find.text('Save schedule'));
    await tester.pumpAndSettle();
    _expectGuided(tester, _timeField('Subject'));
    expect(find.text('Use a subject or break name of at most 100 characters.'), findsOneWidget);
    expect(schedule.saved, isNull);
  });

  testWidgets('teacher editor fits a narrow screen with larger text', (tester) async {
    tester.view.physicalSize = const Size(320, 700);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.resetPhysicalSize);
    addTearDown(tester.view.resetDevicePixelRatio);
    await tester.pumpWidget(ProviderScope(
      overrides: [teacherApiServiceProvider.overrideWithValue(_TeacherApi(_Schedule()))],
      child: MaterialApp(
        builder: (context, child) => MediaQuery(
          data: MediaQuery.of(context).copyWith(textScaler: const TextScaler.linear(1.5)),
          child: child!,
        ),
        home: const Scaffold(body: TeacherTimetableTab()),
      ),
    ));
    await tester.pumpAndSettle();
    await tester.drag(find.byType(ListView).first, const Offset(0, -900));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Edit day'));
    await tester.pumpAndSettle();
    await tester.ensureVisible(find.text('Add class or break'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Add class or break'));
    await tester.pumpAndSettle();
    expect(tester.takeException(), isNull);
  });

  testWidgets('teacher saves a class and the student sees it from school services', (tester) async {
    final schedule = _Schedule();
    await tester.pumpWidget(ProviderScope(
      overrides: [teacherApiServiceProvider.overrideWithValue(_TeacherApi(schedule))],
      child: const MaterialApp(home: Scaffold(body: TeacherTimetableTab())),
    ));
    await tester.pumpAndSettle();
    await tester.drag(find.byType(ListView).first, const Offset(0, -350));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Edit day'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Science').last);
    await tester.pumpAndSettle();
    final scope = find.byType(DropdownButtonFormField<String>).last;
    await tester.ensureVisible(scope);
    await tester.tap(scope);
    await tester.pumpAndSettle();
    await tester.tap(find.text('This weekday throughout this month').last);
    await tester.pumpAndSettle();
    await tester.tap(find.text('Save schedule'));
    await tester.pumpAndSettle();
    expect(schedule.saved, {
      'className': 'Class 8',
      'date': '2026-03-02',
      'scope': 'month',
      'version': 1,
      'slots': [{'subject': 'Science', 'start': '09:00', 'end': '10:00'}],
    });

    await tester.pumpWidget(ProviderScope(
      key: const ValueKey('student'),
      overrides: [sessionProvider.overrideWith(_StudentSession.new), studentApiServiceProvider.overrideWithValue(_StudentApi(schedule))],
      child: const MaterialApp(home: StudentServicesScreen()),
    ));
    await tester.pumpAndSettle();
    await tester.ensureVisible(find.text('Class Schedule'));
    await tester.tap(find.text('Class Schedule'));
    await tester.pumpAndSettle();
    expect(find.text('My Class Schedule'), findsOneWidget);
    expect(find.text('Science'), findsOneWidget);
    expect(find.text('09:00 – 10:00'), findsOneWidget);
  });
}
