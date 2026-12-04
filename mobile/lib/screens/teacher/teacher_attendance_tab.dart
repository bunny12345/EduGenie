import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:intl/intl.dart';

import '../../state/teacher_providers.dart';
import '../../widgets/section_card.dart';
import '../../widgets/section_tab_button.dart';
import '../../widgets/guided_highlight.dart';
import '../../widgets/leave_signature.dart';
import '../../widgets/leave_photo_button.dart';
import 'teacher_report_cards_tab.dart';
import 'teacher_timetable_tab.dart';

class TeacherClassRecordsTab extends StatefulWidget {
  final bool isActive;
  const TeacherClassRecordsTab({super.key, this.isActive = true});

  @override
  State<TeacherClassRecordsTab> createState() => _TeacherClassRecordsTabState();
}

class _TeacherClassRecordsTabState extends State<TeacherClassRecordsTab> {
  int _section = 0;
  bool _openedTimetable = false;
  bool _openedReportCards = false;

  @override
  Widget build(BuildContext context) => Column(
    children: [
      Padding(
        padding: const EdgeInsets.all(12),
        child: Row(
          children: [
            for (final (index, label, icon) in [
              (0, 'Attendance', Icons.fact_check_outlined),
              (1, 'Timetable', Icons.calendar_month_outlined),
              (2, 'Report Cards', Icons.badge_outlined),
            ])
              Expanded(
                child: Padding(
                  padding: const EdgeInsets.symmetric(horizontal: 3),
                  child: SectionTabButton(
                    label: label,
                    icon: icon,
                    selected: _section == index,
                    compact: true,
                    onPressed: () => setState(() {
                      _section = index;
                      if (index == 1) _openedTimetable = true;
                      if (index == 2) _openedReportCards = true;
                    }),
                  ),
                ),
              ),
          ],
        ),
      ),
      Expanded(
        child: IndexedStack(
          index: _section,
          children: [
            TeacherAttendanceTab(isActive: widget.isActive && _section == 0),
            if (_openedTimetable)
              TeacherTimetableTab(isActive: widget.isActive && _section == 1)
            else
              const SizedBox.shrink(),
            if (_openedReportCards)
              TeacherReportCardsTab(isActive: widget.isActive && _section == 2)
            else
              const SizedBox.shrink(),
          ],
        ),
      ),
    ],
  );
}

class TeacherAttendanceTab extends ConsumerStatefulWidget {
  final bool isActive;
  const TeacherAttendanceTab({super.key, this.isActive = true});

  @override
  ConsumerState<TeacherAttendanceTab> createState() =>
      _TeacherAttendanceTabState();
}

class _TeacherAttendanceTabState extends ConsumerState<TeacherAttendanceTab> with WidgetsBindingObserver {
  Map<String, dynamic>? _register;
  Map<String, bool> _marks = {};
  String? _className;
  String? _date;
  String? _error;
  String? _notice;
  bool _saving = false;
  bool _loading = true;
  String? _expandedStudent;
  String? _notificationToday;
  Timer? _midnightTimer;

  List<Map> get _students =>
      (_register?['students'] as List? ?? []).cast<Map>();
  List<Map<String, Object>> get _entries => [
    for (final row in _students)
      if (row['recorded'] != true || row['present'] != _marks[row['id']])
        {'studentId': row['id'] as String, 'present': _marks[row['id']]!},
  ];

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    _load();
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    _midnightTimer?.cancel();
    super.dispose();
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (state == AppLifecycleState.resumed && _notificationToday != null) _advanceNotificationDate();
  }

  void _advanceNotificationDate() {
    final now = DateTime.now().toUtc().add(const Duration(hours: 5, minutes: 30));
    final today = now.toIso8601String().substring(0, 10);
    if (mounted && _notificationToday != today) setState(() => _notificationToday = today);
    _scheduleMidnight(now);
  }

  void _scheduleMidnight(DateTime now) {
    _midnightTimer?.cancel();
    final tomorrow = DateTime.utc(now.year, now.month, now.day + 1);
    _midnightTimer = Timer(tomorrow.difference(now), _advanceNotificationDate);
  }

  Future<void> _load({String? className, String? date}) async {
    setState(() {
      _loading = true;
      _error = _notice = null;
      _className = className;
      _date = date;
      _expandedStudent = null;
    });
    try {
      final result = await ref
          .read(teacherApiServiceProvider)
          .getAttendance(className: className, date: date);
      if (!mounted) return;
      setState(() {
        final classes = (result['classes'] as List? ?? []);
        final needsClass = className == null && classes.length > 1;
        _register = needsClass
            ? {...result, 'className': null, 'students': <Map>[]}
            : result;
        _className = needsClass ? null : result['className'] as String?;
        _date = result['date'] as String?;
        _notificationToday = result['today'] as String?;
        _marks = {
          for (final row in _students)
            row['id'] as String: row['present'] as bool,
        };
      });
      _scheduleMidnight(DateTime.now().toUtc().add(const Duration(hours: 5, minutes: 30)));
    } catch (error) {
      if (!mounted) return;
      setState(() {
        _register = null;
        _error = error.toString().replaceFirst('Exception: ', '');
      });
    } finally {
      if (mounted) setState(() => _loading = false);
    }
  }

  Future<void> _change({String? className, String? date}) async {
    if (_students.any((row) => row['present'] != _marks[row['id']])) {
      final discard = await showDialog<bool>(
        context: context,
        builder: (context) => AlertDialog(
          title: const Text('Discard unsaved attendance?'),
          actions: [
            TextButton(
              onPressed: () => Navigator.pop(context, false),
              child: const Text('Keep editing'),
            ),
            TextButton(
              onPressed: () => Navigator.pop(context, true),
              child: const Text('Discard'),
            ),
          ],
        ),
      );
      if (discard != true || !mounted) return;
    }
    await _load(className: className, date: date);
  }

  Future<void> _pickDate(Map period, String today) async {
    final end = period['endDate'] as String;
    final selected = await showDatePicker(
      context: context,
      initialDate: DateTime.parse(_date!),
      firstDate: DateTime.parse(period['startDate'] as String),
      lastDate: DateTime.parse(end.compareTo(today) < 0 ? end : today),
    );
    if (selected != null && mounted) {
      await _change(
        className: _className,
        date: selected.toIso8601String().substring(0, 10),
      );
    }
  }

  Future<void> _edit(Map student) async {
    final present = await showDialog<bool>(
      context: context,
      builder: (context) => AlertDialog(
        title: Text('Edit attendance · ${student['name']}'),
        content: Text(_displayDate(_date!)),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(context),
            child: const Text('Cancel'),
          ),
          TextButton(
            onPressed: () => Navigator.pop(context, false),
            child: const Text('Mark absent'),
          ),
          FilledButton(
            onPressed: () => Navigator.pop(context, true),
            child: const Text('Mark present'),
          ),
        ],
      ),
    );
    if (present != null && mounted) {
      setState(() => _marks[student['id'] as String] = present);
    }
  }

  Future<void> _save() async {
    setState(() {
      _saving = true;
      _error = _notice = null;
    });
    try {
      await ref
          .read(teacherApiServiceProvider)
          .saveAttendance(
            className: _className!,
            date: _date!,
            saved: _register!['saved'] as bool,
            entries: _entries,
            leaveIds: (_register!['leaveIds'] as List? ?? []).cast<String>(),
          );
      if (!mounted) return;
      setState(() {
        _register = {
          ..._register!,
          'saved': true,
          'students': [
            for (final row in _students)
              {...row, 'recorded': true, 'present': _marks[row['id']]},
          ],
        };
        _notice = 'Attendance saved.';
      });
    } catch (error) {
      if (mounted) {
        setState(
          () => _error = error.toString().replaceFirst('Exception: ', ''),
        );
      }
    } finally {
      if (mounted) setState(() => _saving = false);
    }
  }

  String _displayDate(String value) =>
      DateFormat.yMMMd().format(DateTime.parse(value));

  @override
  Widget build(BuildContext context) {
    final register = _register;
    final period = register?['period'] as Map?;
    final classes = (register?['classes'] as List? ?? []).cast<String>();
    final present = _marks.values.where((value) => value).length;
    final noticeCutoff = _notificationToday == null ? null :
        DateTime.parse('${_notificationToday!}T00:00:00Z').subtract(const Duration(days: 1)).toIso8601String().substring(0, 10);
    final all = present == _students.length;
    final mixed = present > 0 && !all;
    final needsSave = register != null &&
        (register['saved'] != true || _students.any((row) => row['present'] != _marks[row['id']]));
    return ListView(
      padding: const EdgeInsets.fromLTRB(16, 0, 16, 24),
      children: [
        SectionCard(
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Text(
                'Class attendance',
                style: Theme.of(context).textTheme.titleLarge,
              ),
              const Text(
                'Students start marked present unless they have requested leave. Review and save attendance.',
              ),
              if (period != null) ...[
                const SizedBox(height: 8),
                Text(
                  'School period: ${_displayDate(period['startDate'])} – ${_displayDate(period['endDate'])}',
                ),
              ],
            ],
          ),
        ),
        if (_error != null) ...[
          ErrorInline(message: _error!),
          TextButton(
            onPressed: _loading || _saving
                ? null
                : () => _change(className: _className, date: _date),
            child: const Text('Refresh register'),
          ),
        ],
        if (_loading) ...[
          const SizedBox(height: 12),
          const SkeletonBox(height: 140),
        ] else if (register != null) ...[
          const SizedBox(height: 12),
          SectionCard(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                DropdownButtonFormField<String>(
                  key: ValueKey(_className),
                  initialValue: _className,
                  isExpanded: true,
                  decoration: const InputDecoration(labelText: 'Class'),
                  hint: Text(classes.isEmpty ? 'No assigned classes' : 'Select a class'),
                  items: [
                    for (final name in classes)
                      DropdownMenuItem(value: name, child: Text(name)),
                  ],
                  onChanged: _saving
                      ? null
                      : (value) => _change(className: value, date: _date),
                ),
                if (_date != null && period != null)
                  OutlinedButton.icon(
                    onPressed: _saving
                        ? null
                        : () => _pickDate(period, register['today'] as String),
                    icon: const Icon(Icons.event_outlined),
                    label: Text(_displayDate(_date!)),
                  ),
                if (_date != null && period != null)
                  Text('Choose today or a past date within the school period to review or edit attendance.',
                    style: Theme.of(context).textTheme.bodySmall),
                if (period == null)
                  const Text(
                    'Ask your school admin to set the Progress Graph dates first.',
                  )
                else if (_date == null)
                  const Text(
                    'The school attendance period has not started yet.',
                  )
                else if (_className == null && classes.isNotEmpty)
                  const Text('Select a class to view its register.')
                else if (_students.isEmpty)
                  const Text('No students in this class register.'),
              ],
            ),
          ),
          if (_students.isNotEmpty) ...[
            const SizedBox(height: 10),
            if (_date != null) SectionCard(
              child: Material(
                type: MaterialType.transparency,
                child: CheckboxListTile(
                  title: const Text('Select all present'),
                  subtitle: Text(
                    '$present present · ${_students.length - present} absent',
                  ),
                  tristate: true,
                  value: mixed ? null : all,
                  onChanged: _saving
                      ? null
                      : (_) => setState(() {
                          _marks = {
                            for (final row in _students)
                              row['id'] as String: !all,
                          };
                        }),
                ),
              ),
            ),
            for (final row in _students)
              Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
                ListTile(
                  title: Text(row['name'] as String),
                  subtitle: _date == null ? null : Text(_marks[row['id']]! ? 'Present' : 'Absent'),
                  onTap: _saving ? null : (row['leaveRequests'] as List? ?? []).isEmpty
                      ? () => _edit(row)
                      : () => setState(() => _expandedStudent = _expandedStudent == row['id'] ? null : row['id'] as String),
                  trailing: Row(mainAxisSize: MainAxisSize.min, children: [
                    if ((row['leaveRequests'] as List? ?? []).any((request) =>
                        noticeCutoff != null && request is Map && (request['date'] as String).compareTo(noticeCutoff) >= 0))
                      IconButton(
                        tooltip: 'View leave requests for ${row['name']}',
                        icon: const Icon(Icons.mark_email_unread_outlined, color: Color(0xFF8A71E0)),
                        onPressed: _saving ? null : () => setState(() => _expandedStudent = _expandedStudent == row['id'] ? null : row['id'] as String),
                      ),
                    if (_date != null) Checkbox(
                      semanticLabel: 'Present: ${row['name']}',
                      value: _marks[row['id']],
                      onChanged: _saving
                          ? null
                          : (checked) => setState(
                              () => _marks[row['id'] as String] = checked!,
                            ),
                    ),
                  ]),
                ),
                if (_expandedStudent == row['id'])
                  Padding(
                    padding: const EdgeInsets.symmetric(horizontal: 8),
                    child: SectionCard(child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
                      for (final request in (row['leaveRequests'] as List).cast<Map>()) ...[
                        Text('${_displayDate(request['date'] as String)}${(request['date'] as String).compareTo(_notificationToday ?? register['today'] as String) > 0 ? ' · Upcoming' : ''}',
                          style: const TextStyle(fontWeight: FontWeight.w800)),
                        Text(request['message'] as String),
                        if (request['hasPhoto'] == true) LeavePhotoButton(loadPhoto: () =>
                          ref.read(teacherApiServiceProvider).getLeavePhoto(request['id'] as String)),
                        const SizedBox(height: 6),
                        Align(alignment: Alignment.centerLeft, child: SizedBox(
                          width: 150,
                          child: LeaveSignature(strokes: parseLeaveSignature(request['signature']), height: 45),
                        )),
                        const Text('Drawn signature · not independently verified', style: TextStyle(fontSize: 11)),
                        const SizedBox(height: 10),
                      ],
                      if (_date != null) TextButton(onPressed: _saving ? null : () => _edit(row), child: const Text('Edit attendance')),
                    ])),
                  ),
              ]),
            if (_date != null) GuidedHighlight(
              active: widget.isActive && needsSave && !_saving && _entries.isNotEmpty,
              child: FilledButton(
                onPressed: _saving || _entries.isEmpty ? null : _save,
                child: Text(
                  _saving
                      ? 'Saving…'
                      : register['saved'] == true
                      ? 'Save corrections'
                      : 'Save attendance',
                ),
              ),
            ),
            if (_notice != null)
              Semantics(liveRegion: true, child: Text(_notice!)),
          ],
        ],
      ],
    );
  }
}
