import 'dart:convert';
import 'dart:io';

import 'package:flutter/material.dart';
import 'package:flutter/foundation.dart' show SynchronousFuture;
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:mobile/screens/student/student_attendance_screen.dart';
import 'package:mobile/screens/student/student_services_screen.dart';
import 'package:mobile/screens/student/student_leave_screen.dart';
import 'package:mobile/screens/teacher/teacher_attendance_tab.dart';
import 'package:mobile/services/api_client.dart';
import 'package:mobile/services/student_api_service.dart';
import 'package:mobile/services/teacher_api_service.dart';
import 'package:mobile/state/student_providers.dart';
import 'package:mobile/models/session.dart';
import 'package:mobile/state/session_provider.dart';
import 'package:mobile/state/teacher_providers.dart';
import 'package:mobile/widgets/guided_highlight.dart';
import 'package:mobile/widgets/leave_signature.dart';
import 'package:mobile/widgets/section_tab_button.dart';
import 'package:mobile/widgets/image_source_sheet.dart';

const _period = {'startDate': '2026-04-01', 'endDate': '2026-12-01'};
const _photoDataUrl = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==';
const _pickerChannel = MethodChannel('plugins.flutter.io/image_picker');

class _StudentSession extends SessionNotifier {
  @override
  Future<Session?> build() => SynchronousFuture(const Session(role: 'student', userId: 'fixture', token: 'fixture'));
}

class _AttendanceApi extends TeacherApiService {
  _AttendanceApi() : super(ApiClient());

  List<Map<String, Object>>? captured;

  @override
  Future<Map<String, dynamic>> getAttendance({
    String? className,
    String? date,
  }) async => {
    'classes': ['Class 8'],
    'className': 'Class 8',
    'date': '2026-06-02',
    'today': '2026-06-02',
    'period': _period,
    'saved': false,
    'students': [
      {'id': 'a', 'name': 'Alex', 'present': true, 'recorded': false},
      {'id': 'b', 'name': 'Blair', 'present': true, 'recorded': false},
    ],
  };

  @override
  Future<void> saveAttendance({
    required String className,
    required String date,
    required bool saved,
    required List<Map<String, Object>> entries,
    List<String> leaveIds = const [],
  }) async {
    captured = entries;
  }
}

class _MultipleClassesApi extends _AttendanceApi {
  @override
  Future<Map<String, dynamic>> getAttendance({String? className, String? date}) async => {
    'classes': ['Class 8', 'Class 9'],
    'className': className ?? 'Class 8',
    'date': '2026-06-02',
    'today': '2026-06-02',
    'period': _period,
    'saved': false,
    'students': [
      {'id': 'a', 'name': className == 'Class 9' ? 'Blair' : 'Alex', 'present': true, 'recorded': false},
    ],
  };
}

class _LeaveApi extends StudentApiService {
  _LeaveApi() : super(ApiClient());
  Map<String, dynamic>? captured;

  @override
  Future<Map<String, dynamic>> getLeaveRequests() async => {
    'period': {'startDate': '2020-01-01', 'endDate': '2099-12-31'},
    'requests': <Map>[],
  };

  @override
  Future<Map<String, dynamic>> submitLeaveRequest(Map<String, dynamic> body) async {
    captured = body;
    return {'success': true};
  }
}

class _LeaveHistoryApi extends _LeaveApi {
  @override
  Future<Map<String, dynamic>> getLeavePhoto(String leaveId) async => {
    'photo': {'fileName': 'paper.png', 'dataUrl': _photoDataUrl},
  };

  @override
  Future<Map<String, dynamic>> getLeaveRequests() async => {
    'period': {'startDate': '2026-06-01', 'endDate': '2026-06-02'},
    'requests': [
      {'id': 'one', 'date': '2026-06-02', 'message': 'Please excuse me', 'hasPhoto': true,
        'signature': [[{'x': 0.1, 'y': 0.2}, {'x': 0.7, 'y': 0.8}]]},
    ],
  };
}

class _PhotoLeaveApi extends _LeaveApi {
  bool failSubmission = true;

  @override
  Future<Map<String, dynamic>> submitLeaveRequest(Map<String, dynamic> body) async {
    captured = body;
    if (failSubmission) throw Exception('Please try again.');
    return {'success': true};
  }
}

class _LeaveNoticeApi extends _LeaveApi {
  _LeaveNoticeApi({this.enabled = true});

  final bool enabled;

  @override
  Future<Map<String, dynamic>> getLeaveRequests() async => {
    ...await super.getLeaveRequests(),
    'notifications': {
      'email': enabled ? 'student@example.test' : null, 'enabled': enabled,
      'message': enabled ? 'Future leave notices are sent at 9:00 AM India time on the absence date.'
          : 'No valid email address is registered for absence alerts.',
      'messagingNote': 'WhatsApp and SMS absence alerts are not enabled yet.',
    },
  };
}

class _RecordsApi extends _AttendanceApi {
  @override
  Future<Map<String, dynamic>> getTimetable({String? className, String? date}) async =>
      {'classes': <String>[], 'className': null, 'period': null, 'date': null};
}

class _NoticeDatesApi extends _AttendanceApi {
  @override
  Future<Map<String, dynamic>> getAttendance({String? className, String? date}) async => {
    'classes': ['Class 8'], 'className': 'Class 8', 'date': '2026-06-01',
    'today': '2026-06-03', 'period': _period, 'saved': true, 'leaveIds': ['old'],
    'students': [
      {'id': 'a', 'name': 'Alex', 'present': false, 'recorded': true, 'leaveRequests': [
        {'id': 'old', 'date': '2026-06-01', 'message': 'Old request',
          'signature': [[{'x': 0.1, 'y': 0.2}, {'x': 0.7, 'y': 0.8}]]},
      ]},
      {'id': 'b', 'name': 'Blair', 'present': true, 'recorded': true, 'leaveRequests': [
        {'id': 'recent', 'date': '2026-06-02', 'message': 'Recent request',
          'signature': [[{'x': 0.1, 'y': 0.2}, {'x': 0.7, 'y': 0.8}]]},
      ]},
    ],
  };
}

class _PastAttendanceApi extends _AttendanceApi {
  bool pastPresent = true;
  String? savedDate;

  @override
  Future<Map<String, dynamic>> getAttendance({String? className, String? date}) async {
    final selected = date ?? '2026-06-02';
    final past = selected == '2026-06-01';
    return {
      'classes': ['Class 8'], 'className': 'Class 8', 'date': selected,
      'today': '2026-06-02', 'period': _period, 'saved': past, 'leaveIds': <String>[],
      'students': [{'id': 'a', 'name': 'Alex', 'present': past ? pastPresent : true, 'recorded': past}],
    };
  }

  @override
  Future<void> saveAttendance({
    required String className, required String date, required bool saved,
    required List<Map<String, Object>> entries, List<String> leaveIds = const [],
  }) async {
    savedDate = date;
    pastPresent = entries.single['present'] as bool;
  }
}

class _LeaveAttendanceApi extends _AttendanceApi {
  bool failPhoto = true;
  String? openedPhoto;

  @override
  Future<Map<String, dynamic>> getLeavePhoto(String leaveId) async {
    openedPhoto = leaveId;
    if (failPhoto) throw Exception('Unavailable');
    return {'photo': {'fileName': 'paper.png', 'dataUrl': _photoDataUrl}};
  }

  @override
  Future<Map<String, dynamic>> getAttendance({String? className, String? date}) async => {
    'classes': ['Class 8'], 'className': 'Class 8', 'date': '2026-06-02',
    'today': '2026-06-02', 'period': _period, 'saved': false, 'leaveIds': ['leave-1'],
    'students': [
      {'id': 'a', 'name': 'Alex', 'present': false, 'recorded': false, 'leaveRequests': [
        {'id': 'leave-1', 'date': '2026-06-02', 'message': 'Please excuse my absence', 'hasPhoto': true,
          'signature': [[{'x': 0.1, 'y': 0.2}, {'x': 0.7, 'y': 0.8}]]},
      ]},
    ],
  };
}

void main() {
  for (final (label, source) in [('Take Photo', 0), ('Choose from Gallery', 1)]) {
    testWidgets('single-photo picker routes $label without changing multi-image gallery picks', (tester) async {
      MethodCall? captured;
      final messenger = TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger;
      messenger.setMockMethodCallHandler(_pickerChannel, (call) async { captured = call; return null; });
      addTearDown(() => messenger.setMockMethodCallHandler(_pickerChannel, null));
      await tester.pumpWidget(MaterialApp(home: Builder(builder: (context) => Scaffold(
        body: TextButton(onPressed: () async { await pickImagesWithSourceChoice(context, limit: 1); }, child: const Text('Add photo')),
      ))));
      await tester.tap(find.text('Add photo'));
      await tester.pumpAndSettle();
      expect(find.text('Take Photo'), findsOneWidget);
      expect(find.text('Choose from Gallery'), findsOneWidget);
      await tester.tap(find.text(label));
      await tester.pumpAndSettle();
      expect(captured?.method, 'pickImage');
      expect(captured?.arguments['source'], source);
      expect(captured?.arguments['maxWidth'], 2048);
      expect(captured?.arguments['maxHeight'], 2048);
      captured = null;
      await tester.pumpWidget(MaterialApp(home: Builder(builder: (context) => Scaffold(
        body: TextButton(onPressed: () async { await pickImagesWithSourceChoice(context); }, child: const Text('Homework photo')),
      ))));
      await tester.tap(find.text('Homework photo'));
      await tester.pumpAndSettle();
      await tester.tap(find.text('Choose from Gallery'));
      await tester.pumpAndSettle();
      expect(captured?.method, 'pickMultiImage');
      expect(captured?.arguments['limit'], 6);
    });
  }

  testWidgets('photo-only leave keeps its attachment on failure and sends it with the parent signature', (tester) async {
    final api = _PhotoLeaveApi();
    late Directory directory;
    final file = (await tester.runAsync(() async {
      directory = await Directory.systemTemp.createTemp('academix-leave-photo-test-');
      return File('${directory.path}/paper.png').writeAsBytes(base64Decode(_photoDataUrl.split(',').last));
    }))!;
    addTearDown(() => directory.delete(recursive: true));
    final messenger = TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger;
    messenger.setMockMethodCallHandler(_pickerChannel, (call) async => file.path);
    addTearDown(() => messenger.setMockMethodCallHandler(_pickerChannel, null));
    await tester.pumpWidget(ProviderScope(
      overrides: [sessionProvider.overrideWith(_StudentSession.new), studentApiServiceProvider.overrideWithValue(api)],
      child: const MaterialApp(home: StudentLeaveScreen()),
    ));
    await tester.pumpAndSettle();
    await tester.tap(find.widgetWithText(FilledButton, 'Request an absence'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Choose absence date'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('OK'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Add handwritten request photo'));
    await tester.pumpAndSettle();
    await tester.runAsync(() async {
      await tester.tap(find.text('Choose from Gallery'));
      await tester.pumpAndSettle();
      for (var attempt = 0; attempt < 100 && find.text('Remove request photo').evaluate().isEmpty; attempt++) {
        await Future<void>.delayed(const Duration(milliseconds: 10));
        await tester.pump();
      }
    });
    await tester.pumpAndSettle();
    expect(find.text('Remove request photo'), findsOneWidget);
    messenger.setMockMethodCallHandler(_pickerChannel, (call) async {
      throw PlatformException(code: 'camera_access_denied');
    });
    await tester.ensureVisible(find.text('Replace request photo'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Replace request photo'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Take Photo'));
    await tester.pumpAndSettle();
    await tester.drag(find.byType(ListView).first, const Offset(0, 1500));
    await tester.pumpAndSettle();
    expect(find.text('Could not open the camera or photos. Check photo permissions and try again.'), findsOneWidget);
    expect(find.text('Remove request photo'), findsOneWidget);
    await tester.ensureVisible(find.text('Send request'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Send request'));
    await tester.pumpAndSettle();
    await tester.drag(find.byType(ListView).first, const Offset(0, 1500));
    await tester.pumpAndSettle();
    expect(find.textContaining('ask a parent to sign'), findsOneWidget);
    expect(api.captured, isNull);
    await tester.ensureVisible(find.text('✎ Tap to sign'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('✎ Tap to sign'));
    await tester.pumpAndSettle();
    final pad = find.descendant(of: find.byType(AlertDialog), matching: find.byType(LeaveSignature));
    await tester.drag(pad, const Offset(40, 20));
    await tester.tap(find.text('Done'));
    await tester.pumpAndSettle();
    await tester.ensureVisible(find.text('Send request'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Send request'));
    await tester.pumpAndSettle();
    await tester.drag(find.byType(ListView).first, const Offset(0, 1500));
    await tester.pumpAndSettle();
    expect(api.captured?['photo'], {'fileName': 'paper.png', 'dataUrl': _photoDataUrl});
    expect(api.captured?['message'], '');
    expect((api.captured?['signature'] as List).first.length, greaterThan(1));
    expect(find.text('Please try again.'), findsOneWidget);
    expect(find.text('Remove request photo'), findsOneWidget);
    api.failSubmission = false;
    await tester.ensureVisible(find.text('Send request'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Send request'));
    await tester.pumpAndSettle();
    expect(find.text('Leave request sent to your teacher.'), findsOneWidget);
    expect(find.text('Remove request photo'), findsNothing);
  });

  testWidgets('class records opens attendance first and preserves its state when switching tabs', (tester) async {
    await tester.pumpWidget(ProviderScope(
      overrides: [
        teacherApiServiceProvider.overrideWithValue(_RecordsApi()),
        teacherProfileProvider.overrideWith((ref) async => {}),
        teacherClassOptionsProvider.overrideWith((ref) async => []),
      ],
      child: const MaterialApp(home: Scaffold(body: TeacherClassRecordsTab())),
    ));
    await tester.pumpAndSettle();
    final tabs = tester.widgetList<SectionTabButton>(find.byType(SectionTabButton)).toList();
    expect(tabs.map((tab) => tab.label), ['Attendance', 'Timetable', 'Report Cards']);
    expect(tabs.first.selected, isTrue);
    final checkbox = find.byWidgetPredicate((widget) => widget is Checkbox && widget.semanticLabel == 'Present: Alex');
    await tester.tap(checkbox);
    await tester.tap(find.text('Timetable'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Report Cards'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Attendance'));
    await tester.pumpAndSettle();
    expect(tester.widget<Checkbox>(checkbox).value, isFalse);
  });

  testWidgets('student request details are collapsed until the date is opened', (tester) async {
    await tester.pumpWidget(ProviderScope(
      overrides: [sessionProvider.overrideWith(_StudentSession.new), studentApiServiceProvider.overrideWithValue(_LeaveHistoryApi())],
      child: const MaterialApp(home: StudentLeaveScreen()),
    ));
    await tester.pumpAndSettle();
    expect(find.text('Please excuse me'), findsNothing);
    await tester.tap(find.text('Jun 2, 2026'));
    await tester.pumpAndSettle();
    expect(find.text('Please excuse me'), findsOneWidget);
    expect(tester.widget<LeaveSignature>(find.byType(LeaveSignature)).height, 45);
    await tester.tap(find.text('View request photo'));
    await tester.pumpAndSettle();
    expect(find.byType(InteractiveViewer), findsOneWidget);
    expect(find.bySemanticsLabel('Handwritten leave request'), findsOneWidget);
    await tester.tap(find.byTooltip('Close photo'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Jun 2, 2026'));
    await tester.pumpAndSettle();
    expect(find.text('Please excuse me'), findsNothing);
  });

  testWidgets('student selects a date, draws a signature and sends a leave request', (tester) async {
    final api = _LeaveApi();
    await tester.pumpWidget(ProviderScope(
      overrides: [sessionProvider.overrideWith(_StudentSession.new), studentApiServiceProvider.overrideWithValue(api)],
      child: const MaterialApp(home: StudentLeaveScreen()),
    ));
    await tester.pumpAndSettle();
    await tester.tap(find.widgetWithText(FilledButton, 'Request an absence'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Choose absence date'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('OK'));
    await tester.pumpAndSettle();
    await tester.enterText(find.byType(TextField), 'Please excuse my absence');
    await tester.ensureVisible(find.text('✎ Tap to sign'));
    await tester.tap(find.text('✎ Tap to sign'));
    await tester.pumpAndSettle();
    final pad = find.descendant(of: find.byType(AlertDialog), matching: find.byType(LeaveSignature));
    await tester.drag(pad, const Offset(40, 20));
    await tester.tap(find.text('Done'));
    await tester.pumpAndSettle();
    await tester.ensureVisible(find.text('Send request'));
    await tester.tap(find.text('Send request'));
    await tester.pumpAndSettle();
    expect(api.captured?['date'], isNotNull);
    expect(api.captured?['message'], 'Please excuse my absence');
    expect((api.captured?['signature'] as List).first.length, greaterThan(1));
    expect(find.text('Leave request sent to your teacher.'), findsOneWidget);
  });

  testWidgets('student can expand the leave message without losing the draft and email guidance stays hidden', (tester) async {
    tester.view.physicalSize = const Size(320, 700);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.resetPhysicalSize);
    addTearDown(tester.view.resetDevicePixelRatio);
    await tester.pumpWidget(ProviderScope(
      overrides: [sessionProvider.overrideWith(_StudentSession.new), studentApiServiceProvider.overrideWithValue(_LeaveNoticeApi())],
      child: MaterialApp(
        theme: ThemeData.dark(),
        builder: (context, child) => MediaQuery(
          data: MediaQuery.of(context).copyWith(textScaler: const TextScaler.linear(1.5)),
          child: child!,
        ),
        home: const StudentLeaveScreen(),
      ),
    ));
    await tester.pumpAndSettle();
    expect(find.text('Absence email alerts'), findsNothing);
    expect(find.text('student@example.test'), findsNothing);
    expect(find.textContaining('9:00 AM India time'), findsNothing);
    expect(find.text('WhatsApp and SMS absence alerts are not enabled yet.'), findsNothing);
    await tester.ensureVisible(find.widgetWithText(FilledButton, 'Request an absence'));
    await tester.pumpAndSettle();
    await tester.tap(find.widgetWithText(FilledButton, 'Request an absence'));
    await tester.pumpAndSettle();
    await tester.ensureVisible(find.byType(TextField));
    await tester.pumpAndSettle();
    await tester.enterText(find.byType(TextField), 'Please excuse my absence.\nThank you.');
    await tester.ensureVisible(find.text('Expand message'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Expand message'));
    await tester.pumpAndSettle();
    expect(tester.widget<TextField>(find.byType(TextField)).minLines, 8);
    expect(tester.widget<TextField>(find.byType(TextField)).controller!.text, 'Please excuse my absence.\nThank you.');
    await tester.ensureVisible(find.text('Collapse message'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Collapse message'));
    await tester.pumpAndSettle();
    expect(tester.widget<TextField>(find.byType(TextField)).minLines, 3);
    expect(tester.widget<TextField>(find.byType(TextField)).controller!.text, 'Please excuse my absence.\nThank you.');
    expect(tester.takeException(), isNull);
  });

  testWidgets('missing email and unavailable messaging details stay hidden without blocking leave requests', (tester) async {
    await tester.pumpWidget(ProviderScope(
      overrides: [sessionProvider.overrideWith(_StudentSession.new), studentApiServiceProvider.overrideWithValue(_LeaveNoticeApi(enabled: false))],
      child: const MaterialApp(home: StudentLeaveScreen()),
    ));
    await tester.pumpAndSettle();
    expect(find.text('Absence email alerts'), findsNothing);
    expect(find.text('No valid email address is registered for absence alerts.'), findsNothing);
    expect(find.text('WhatsApp and SMS absence alerts are not enabled yet.'), findsNothing);
    expect(tester.widget<FilledButton>(find.widgetWithText(FilledButton, 'Request an absence')).onPressed, isNotNull);
  });

  testWidgets('student cannot submit a second request for the same date', (tester) async {
    final api = _LeaveHistoryApi();
    await tester.pumpWidget(ProviderScope(
      overrides: [sessionProvider.overrideWith(_StudentSession.new), studentApiServiceProvider.overrideWithValue(api)],
      child: const MaterialApp(home: StudentLeaveScreen()),
    ));
    await tester.pumpAndSettle();
    await tester.tap(find.widgetWithText(FilledButton, 'Request an absence'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Choose absence date'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('OK'));
    await tester.pumpAndSettle();
    expect(find.text('You have already requested leave for this date. Choose another date.'), findsOneWidget);
    final button = find.widgetWithText(FilledButton, 'Send request');
    expect(tester.widget<FilledButton>(button).onPressed, isNull);
    expect(api.captured, isNull);
    await tester.tap(find.widgetWithText(OutlinedButton, 'Jun 2, 2026'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('1'));
    await tester.tap(find.text('OK'));
    await tester.pumpAndSettle();
    expect(find.text('You have already requested leave for this date. Choose another date.'), findsNothing);
    expect(tester.widget<FilledButton>(button).onPressed, isNotNull);
  });

  testWidgets('expired notification disappears while the previous day remains visible', (tester) async {
    await tester.pumpWidget(ProviderScope(
      overrides: [teacherApiServiceProvider.overrideWithValue(_NoticeDatesApi())],
      child: const MaterialApp(home: Scaffold(body: TeacherAttendanceTab())),
    ));
    await tester.pumpAndSettle();
    expect(find.byTooltip('View leave requests for Alex'), findsNothing);
    expect(find.byTooltip('View leave requests for Blair'), findsOneWidget);
    await tester.tap(find.text('Alex'));
    await tester.pumpAndSettle();
    expect(find.text('Old request'), findsOneWidget);
  });

  testWidgets('teacher can open a leave notice and review the absent mark', (tester) async {
    final api = _LeaveAttendanceApi();
    await tester.pumpWidget(ProviderScope(
      overrides: [teacherApiServiceProvider.overrideWithValue(api)],
      child: const MaterialApp(home: Scaffold(body: TeacherAttendanceTab())),
    ));
    await tester.pumpAndSettle();
    final checkbox = find.byWidgetPredicate((widget) => widget is Checkbox && widget.semanticLabel == 'Present: Alex');
    expect(tester.widget<Checkbox>(checkbox).value, isFalse);
    await tester.tap(find.text('Alex'));
    await tester.pumpAndSettle();
    expect(find.text('Please excuse my absence'), findsOneWidget);
    expect(find.text('Drawn signature · not independently verified'), findsOneWidget);
    expect(find.byType(LeaveSignature), findsOneWidget);
    expect(tester.widget<LeaveSignature>(find.byType(LeaveSignature)).height, 45);
    await tester.ensureVisible(find.text('View request photo'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('View request photo'));
    await tester.pumpAndSettle();
    expect(find.text('Could not open the request photo. Please try again.'), findsOneWidget);
    api.failPhoto = false;
    await tester.tap(find.text('View request photo'));
    await tester.pumpAndSettle();
    expect(api.openedPhoto, 'leave-1');
    expect(find.byType(InteractiveViewer), findsOneWidget);
    expect(find.bySemanticsLabel('Handwritten leave request'), findsOneWidget);
    await tester.tap(find.byTooltip('Close photo'));
    await tester.pumpAndSettle();
    expect(tester.widget<Checkbox>(checkbox).value, isFalse);
  });

  testWidgets('teacher can select a past day and save a correction', (tester) async {
    final api = _PastAttendanceApi();
    await tester.pumpWidget(ProviderScope(
      overrides: [teacherApiServiceProvider.overrideWithValue(api)],
      child: const MaterialApp(home: Scaffold(body: TeacherAttendanceTab())),
    ));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Jun 2, 2026'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('1'));
    await tester.tap(find.text('OK'));
    await tester.pumpAndSettle();
    expect(find.text('Jun 1, 2026'), findsOneWidget);
    final checkbox = find.byWidgetPredicate((widget) => widget is Checkbox && widget.semanticLabel == 'Present: Alex');
    await tester.tap(checkbox);
    await tester.pumpAndSettle();
    await tester.ensureVisible(find.text('Save corrections'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Save corrections'));
    await tester.pumpAndSettle();
    expect(api.savedDate, '2026-06-01');
    expect(api.pastPresent, isFalse);
    expect(find.text('Attendance saved.'), findsOneWidget);
  });

  testWidgets('signature dialog fits a small dark screen with larger text', (tester) async {
    tester.view.physicalSize = const Size(320, 700);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.resetPhysicalSize);
    addTearDown(tester.view.resetDevicePixelRatio);
    await tester.pumpWidget(ProviderScope(
      overrides: [sessionProvider.overrideWith(_StudentSession.new), studentApiServiceProvider.overrideWithValue(_LeaveApi())],
      child: MaterialApp(
        theme: ThemeData.dark(),
        builder: (context, child) => MediaQuery(
          data: MediaQuery.of(context).copyWith(textScaler: const TextScaler.linear(1.5)),
          child: child!,
        ),
        home: const StudentLeaveScreen(),
      ),
    ));
    await tester.pumpAndSettle();
    await tester.tap(find.widgetWithText(FilledButton, 'Request an absence'));
    await tester.pumpAndSettle();
    await tester.ensureVisible(find.text('✎ Tap to sign'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('✎ Tap to sign'));
    await tester.pumpAndSettle();
    expect(find.text('Parent signature'), findsOneWidget);
    expect(tester.takeException(), isNull);
  });

  testWidgets('multiple attendance classes require an explicit choice', (tester) async {
    final api = _MultipleClassesApi();
    await tester.pumpWidget(ProviderScope(
      overrides: [teacherApiServiceProvider.overrideWithValue(api)],
      child: const MaterialApp(home: Scaffold(body: TeacherAttendanceTab())),
    ));
    await tester.pumpAndSettle();
    expect(find.text('Select a class to view its register.'), findsOneWidget);
    expect(find.text('Alex'), findsNothing);
    await tester.tap(find.byType(DropdownButtonFormField<String>));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Class 9').last);
    await tester.pumpAndSettle();
    expect(find.text('Blair'), findsOneWidget);
  });

  testWidgets('teacher can clear all, recheck all and correct one student', (
    tester,
  ) async {
    final api = _AttendanceApi();
    await tester.pumpWidget(
      ProviderScope(
        overrides: [teacherApiServiceProvider.overrideWithValue(api)],
        child: const MaterialApp(home: Scaffold(body: TeacherAttendanceTab())),
      ),
    );
    await tester.pumpAndSettle();
    expect(tester.widget<GuidedHighlight>(find.ancestor(of: find.text('Save attendance'), matching: find.byType(GuidedHighlight))).active, isTrue);
    final all = find.text('Select all present');
    expect(find.text('2 present · 0 absent'), findsOneWidget);
    await tester.tap(all);
    await tester.pumpAndSettle();
    expect(find.text('0 present · 2 absent'), findsOneWidget);
    await tester.tap(all);
    await tester.pumpAndSettle();
    await tester.tap(find.text('Blair'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Mark absent'));
    await tester.pumpAndSettle();
    final save = find.text('Save attendance');
    await tester.ensureVisible(save);
    await tester.pumpAndSettle();
    await tester.tap(save);
    await tester.pumpAndSettle();
    expect(api.captured, [
      {'studentId': 'a', 'present': true},
      {'studentId': 'b', 'present': false},
    ]);
    expect(find.text('Attendance saved.'), findsOneWidget);
    expect(tester.widget<GuidedHighlight>(find.ancestor(of: find.text('Save corrections'), matching: find.byType(GuidedHighlight))).active, isFalse);
  });

  testWidgets('the student Attendance icon opens the saved percentage', (
    tester,
  ) async {
    await tester.pumpWidget(
      ProviderScope(
        overrides: [
          studentAttendanceProvider.overrideWith(
            (ref) async => {
              'period': _period,
              'percentage': 0,
              'recordedDays': 1,
              'presentDays': 0,
              'absentDays': 1,
              'records': [
                {'date': '2026-06-02', 'present': false},
              ],
            },
          ),
        ],
        child: const MaterialApp(home: StudentServicesScreen()),
      ),
    );
    await tester.pump();
    await tester.tap(find.text('Attendance'));
    await tester.pump(const Duration(milliseconds: 350));
    await tester.pump();
    expect(find.text('My attendance'), findsOneWidget);
    expect(find.text('0%'), findsOneWidget);
    expect(find.text('Only saved roll-call days count.'), findsOneWidget);
  });

  testWidgets('student calendar shows saved marks and navigates months', (tester) async {
    final semantics = tester.ensureSemantics();
    await tester.pumpWidget(ProviderScope(
      overrides: [
        studentAttendanceProvider.overrideWith((ref) async => {
          'period': _period,
          'percentage': 50,
          'recordedDays': 2,
          'presentDays': 1,
          'absentDays': 1,
          'records': [
            {'date': '2026-06-02', 'present': false},
            {'date': '2026-06-01', 'present': true},
          ],
        }),
      ],
      child: const MaterialApp(home: StudentAttendanceScreen()),
    ));
    await tester.pumpAndSettle();
    await tester.ensureVisible(find.text('Attendance history'));
    await tester.pumpAndSettle();
    expect(find.text('June 2026'), findsOneWidget);
    expect(find.bySemanticsLabel('Jun 1, 2026: Present'), findsOneWidget);
    expect(find.bySemanticsLabel('Jun 2, 2026: Absent'), findsOneWidget);
    expect(find.bySemanticsLabel('Jun 3, 2026: Not recorded'), findsOneWidget);
    await tester.tap(find.byTooltip('Previous attendance month'));
    await tester.pumpAndSettle();
    expect(find.text('May 2026'), findsOneWidget);
    await tester.tap(find.byTooltip('Previous attendance month'));
    await tester.pumpAndSettle();
    expect(find.text('April 2026'), findsOneWidget);
    final previous = find.ancestor(of: find.byTooltip('Previous attendance month'), matching: find.byType(IconButton));
    expect(tester.widget<IconButton>(previous).onPressed, isNull);
    await tester.tap(find.byTooltip('Next attendance month'));
    await tester.pumpAndSettle();
    expect(find.text('May 2026'), findsOneWidget);
    semantics.dispose();
  });

  testWidgets('attendance calendar fits small screens with large text in dark mode', (tester) async {
    tester.view.physicalSize = const Size(320, 700);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.resetPhysicalSize);
    addTearDown(tester.view.resetDevicePixelRatio);
    await tester.pumpWidget(ProviderScope(
      overrides: [
        studentAttendanceProvider.overrideWith((ref) async => {
          'period': _period,
          'percentage': null,
          'recordedDays': 0,
          'presentDays': 0,
          'absentDays': 0,
          'records': <Map>[],
        }),
      ],
      child: MaterialApp(
        theme: ThemeData.dark(),
        builder: (context, child) => MediaQuery(
          data: MediaQuery.of(context).copyWith(textScaler: const TextScaler.linear(2)),
          child: child!,
        ),
        home: const StudentAttendanceScreen(),
      ),
    ));
    await tester.pumpAndSettle();
    await tester.drag(find.byType(ListView), const Offset(0, -600));
    await tester.pumpAndSettle();
    expect(find.text('Attendance history'), findsOneWidget);
    expect(find.text('Not recorded'), findsOneWidget);
    expect(tester.takeException(), isNull);
  });
}
