import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:intl/intl.dart';

import '../../state/teacher_providers.dart';
import '../../widgets/cupertino_time_picker_sheet.dart';
import '../../widgets/guided_highlight.dart';
import '../../widgets/section_card.dart';
import '../../widgets/timetable_week.dart';

class TeacherTimetableTab extends ConsumerStatefulWidget {
  final bool isActive;
  const TeacherTimetableTab({super.key, this.isActive = true});

  @override
  ConsumerState<TeacherTimetableTab> createState() => _TeacherTimetableTabState();
}

class _TeacherTimetableTabState extends ConsumerState<TeacherTimetableTab> {
  Map<String, dynamic>? _data;
  String? _className;
  String? _date;
  String? _error;
  String? _notice;
  int _request = 0;
  bool _editing = false;

  @override
  void initState() {
    super.initState();
    _load();
  }

  @override
  void didUpdateWidget(covariant TeacherTimetableTab oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (widget.isActive && !oldWidget.isActive && !_editing) {
      _load(className: _className, date: _date);
    }
  }

  Future<void> _load({String? className, String? date}) async {
    final request = ++_request;
    setState(() {
      _data = null;
      _error = null;
      _className = className;
      _date = date;
    });
    try {
      final result = await ref.read(teacherApiServiceProvider).getTimetable(className: className, date: date);
      if (!mounted || request != _request) return;
      setState(() {
        _data = result;
        _className = result['className'] as String?;
        _date = result['date'] as String?;
      });
    } catch (error) {
      if (!mounted || request != _request) return;
      setState(() => _error = error.toString().replaceFirst('Exception: ', ''));
    }
  }

  Future<void> _edit(Map<String, dynamic> day, [String? subject]) async {
    final data = _data;
    if (data == null || _editing) return;
    _editing = true;
    final saved = await showDialog<bool>(
      context: context,
      barrierDismissible: false,
      builder: (context) => _DayEditor(
        day: day,
        initialSubject: subject,
        subjects: (data['subjects'] as List).cast<String>(),
        onSave: (scope, slots, reset) => ref.read(teacherApiServiceProvider).saveTimetable({
          'className': data['className'],
          'date': day['date'],
          'scope': scope,
          'version': data['version'],
          if (reset) 'reset': true else 'slots': slots,
        }),
      ),
    );
    _editing = false;
    if (!mounted) return;
    if (saved == true) {
      setState(() => _notice = 'Timetable saved for the selected duration.');
      await _load(className: _className, date: _date);
    }
  }

  @override
  Widget build(BuildContext context) {
    final data = _data;
    final period = data?['period'] as Map?;
    final classes = (data?['classes'] as List? ?? []).cast<String>();
    return RefreshIndicator(
      onRefresh: () => _load(className: _className, date: _date),
      child: ListView(
        physics: const AlwaysScrollableScrollPhysics(),
        padding: const EdgeInsets.all(16),
        children: [
          TimetableHeading(
            title: 'Class timetable',
            subtitle: 'A flexible rhythm for every week',
            className: data?['className'] as String?,
          ),
          const SizedBox(height: 14),
          if (_notice != null) Padding(padding: const EdgeInsets.only(bottom: 8), child: Text(_notice!)),
          if (_error != null) ...[
            ErrorInline(message: _error!),
            TextButton(onPressed: () => _load(className: _className, date: _date), child: const Text('Try again')),
          ] else if (data == null)
            const SkeletonBox(height: 180)
          else ...[
            if (classes.isEmpty)
              const SectionCard(child: Text('No classes are assigned to your account.'))
            else
              DropdownButtonFormField<String>(
                initialValue: data['className'] as String?,
                decoration: const InputDecoration(labelText: 'Class'),
                items: [for (final name in classes) DropdownMenuItem(value: name, child: Text(name))],
                onChanged: (value) {
                  if (value != null) {
                    setState(() => _notice = null);
                    _load(className: value);
                  }
                },
              ),
            if (period == null)
              const Padding(
                padding: EdgeInsets.only(top: 14),
                child: SectionCard(child: Text('Ask your school admin to set the Progress Graph dates before creating a timetable.')),
              )
            else if (data['date'] != null) ...[
              const SizedBox(height: 10),
              TimetableDateControls(
                date: data['date'] as String,
                startDate: period['startDate'] as String,
                endDate: period['endDate'] as String,
                onDate: (date) {
                  setState(() => _notice = null);
                  _load(className: _className, date: date);
                },
              ),
              Align(
                alignment: Alignment.centerRight,
                child: TextButton.icon(
                  onPressed: () => _load(className: _className, date: _date),
                  icon: const Icon(Icons.refresh),
                  label: const Text('Refresh schedule'),
                ),
              ),
              const SizedBox(height: 10),
              SectionCard(child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                Text('Registered subjects', style: Theme.of(context).textTheme.titleSmall),
                const SizedBox(height: 4),
                const Text('Hold and drag a subject onto a day, or tap Edit day.'),
                const SizedBox(height: 8),
                Wrap(spacing: 6, runSpacing: 4, children: [
                  for (final subject in (data['subjects'] as List).cast<String>())
                    LongPressDraggable<String>(
                      data: subject,
                      feedback: Material(color: Colors.transparent, child: Chip(label: Text(subject))),
                      child: Chip(avatar: const Icon(Icons.drag_indicator, size: 16), label: Text(subject)),
                    ),
                  if ((data['subjects'] as List).isEmpty) const Text('No registered subjects for this class yet.'),
                ]),
              ])),
              const SizedBox(height: 14),
              TimetableWeek(
                days: (data['days'] as List).map((day) => Map<String, dynamic>.from(day as Map)).toList(),
                onEdit: (day) => _edit(day),
                onDropSubject: (day, subject) => _edit(day, subject),
              ),
              const SizedBox(height: 12),
              Text('Swipe to explore the week', style: Theme.of(context).textTheme.bodySmall),
            ],
          ],
        ],
      ),
    );
  }
}

class _SlotDraft {
  final TextEditingController subject;
  final TextEditingController start;
  final TextEditingController end;
  final subjectKey = GlobalKey();
  final startKey = GlobalKey();
  final endKey = GlobalKey();
  bool autoEnd;

  _SlotDraft({String subject = '', String start = '09:00', String end = '10:00', bool? autoEnd})
      : subject = TextEditingController(text: subject),
        start = TextEditingController(text: start),
        end = TextEditingController(text: end),
        autoEnd = autoEnd ?? (_minutes(end) != null && _minutes(start) != null && _minutes(end)! - _minutes(start)! == 60);

  void dispose() {
    subject.dispose();
    start.dispose();
    end.dispose();
  }
}

int? _minutes(String value) {
  if (!RegExp(r'^([01]\d|2[0-3]):[0-5]\d$').hasMatch(value)) return null;
  final parts = value.split(':');
  return int.parse(parts[0]) * 60 + int.parse(parts[1]);
}

enum _TimetableField { subject, start, end, scope }

class _DayEditor extends StatefulWidget {
  final Map<String, dynamic> day;
  final String? initialSubject;
  final List<String> subjects;
  final Future<void> Function(String scope, List<Map<String, String>> slots, bool reset) onSave;

  const _DayEditor({required this.day, required this.initialSubject, required this.subjects, required this.onSave});

  @override
  State<_DayEditor> createState() => _DayEditorState();
}

class _DayEditorState extends State<_DayEditor> {
  final List<_SlotDraft> _slots = [];
  String? _scope;
  String? _error;
  String? _fieldError;
  _SlotDraft? _guidedSlot;
  _TimetableField? _guidedField;
  final _scopeKey = GlobalKey();
  final _errorKey = GlobalKey();
  int _guidePulse = 0;
  bool _busy = false;
  static const _scopes = {
    'day': 'Only this date',
    'week': 'This weekday in this week',
    'month': 'This weekday throughout this month',
    'year': 'This weekday throughout the school period',
  };

  @override
  void initState() {
    super.initState();
    for (final slot in (widget.day['slots'] as List).cast<Map>()) {
      _slots.add(_SlotDraft(subject: slot['subject'] as String, start: slot['start'] as String, end: slot['end'] as String));
    }
    if (widget.initialSubject != null) {
      final slot = _addSlot(widget.initialSubject!);
      WidgetsBinding.instance.addPostFrameCallback((_) {
        if (mounted) _guide(_TimetableField.start, slot: slot);
      });
    }
  }

  _SlotDraft _addSlot([String subject = '']) {
    var last = '09:00';
    for (final slot in _slots) {
      if (slot.end.text.compareTo(last) > 0) last = slot.end.text;
    }
    final parts = last.split(':');
    final hour = parts.length == 2 ? int.tryParse(parts[0]) : null;
    final minute = parts.length == 2 ? int.tryParse(parts[1]) : null;
    if (hour == null || minute == null || hour < 0 || hour >= 23 || minute < 0 || minute >= 60) {
      _slots.add(_SlotDraft(subject: subject));
    } else {
      _slots.add(_SlotDraft(subject: subject, start: last,
        end: '${(hour + 1).toString().padLeft(2, '0')}:${minute.toString().padLeft(2, '0')}'));
    }
    return _slots.last;
  }

  void _guide(_TimetableField field, { _SlotDraft? slot, String? message }) {
    final key = switch (field) {
      _TimetableField.subject => slot!.subjectKey,
      _TimetableField.start => slot!.startKey,
      _TimetableField.end => slot!.endKey,
      _TimetableField.scope => _scopeKey,
    };
    FocusScope.of(context).unfocus();
    setState(() {
      _guidedField = field;
      _guidedSlot = slot;
      _fieldError = message;
      _error = null;
      _guidePulse++;
    });
    showGuidedTarget(key, canShow: () => mounted && _guidedField == field && _guidedSlot == slot);
  }

  bool _isGuided(_SlotDraft? slot, _TimetableField field) =>
      _guidedSlot == slot && _guidedField == field;

  void _clearGuide() {
    setState(() {
      _guidedField = null;
      _guidedSlot = null;
      _fieldError = null;
    });
  }

  bool _validateSlots() {
    if (_slots.length > 50) {
      _guide(_TimetableField.subject, slot: _slots[50],
        message: 'A day can have at most 50 entries. Remove this or another entry.');
      return false;
    }
    for (final slot in _slots) {
      if (slot.subject.text.trim().isEmpty) {
        _guide(_TimetableField.subject, slot: slot, message: 'Enter a subject or break name.');
        return false;
      }
      if (slot.subject.text.trim().length > 100) {
        _guide(_TimetableField.subject, slot: slot, message: 'Use a subject or break name of at most 100 characters.');
        return false;
      }
      if (_minutes(slot.start.text) == null) {
        _guide(_TimetableField.start, slot: slot, message: 'Choose a valid start time.');
        return false;
      }
      if (_minutes(slot.end.text) == null || slot.start.text.compareTo(slot.end.text) >= 0) {
        _guide(_TimetableField.end, slot: slot, message: 'Choose an end time after the start time.');
        return false;
      }
    }
    final sorted = [..._slots]..sort((a, b) => a.start.text.compareTo(b.start.text));
    for (var index = 1; index < sorted.length; index++) {
      if (sorted[index - 1].end.text.compareTo(sorted[index].start.text) > 0) {
        final previous = sorted[index - 1];
        _guide(_TimetableField.start, slot: sorted[index],
          message: 'This overlaps ${previous.subject.text.trim()} (${previous.start.text}–${previous.end.text}). Choose a different time.');
        return false;
      }
    }
    return true;
  }

  @override
  void dispose() {
    for (final slot in _slots) { slot.dispose(); }
    super.dispose();
  }

  Future<void> _save({bool reset = false}) async {
    if (_scope == null) {
      _guide(_TimetableField.scope, message: 'Choose how long this change should apply.');
      return;
    }
    if (!reset && !_validateSlots()) return;
    if (reset) {
      final confirmed = await showDialog<bool>(context: context, builder: (context) => AlertDialog(
        title: const Text('Remove temporary schedule?'),
        content: const Text('The next applicable schedule will be used instead.'),
        actions: [
          TextButton(onPressed: () => Navigator.pop(context, false), child: const Text('Cancel')),
          TextButton(onPressed: () => Navigator.pop(context, true), child: const Text('Remove')),
        ],
      ));
      if (confirmed != true || !mounted) return;
    }
    setState(() { _busy = true; _error = null; });
    try {
      await widget.onSave(_scope!, [
        for (final slot in _slots) {'subject': slot.subject.text, 'start': slot.start.text, 'end': slot.end.text},
      ], reset);
      if (mounted) {
        setState(() => _busy = false);
        await WidgetsBinding.instance.endOfFrame;
        if (mounted) Navigator.pop(context, true);
      }
    } catch (error) {
      if (mounted) {
        setState(() => _error = error.toString().replaceFirst('Exception: ', ''));
        showGuidedTarget(_errorKey, canShow: () => mounted);
      }
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _pickTime(_SlotDraft slot, {required bool isStart}) async {
    final controller = isStart ? slot.start : slot.end;
    final parts = controller.text.split(':');
    final hour = parts.length == 2 ? int.tryParse(parts[0]) : null;
    final minute = parts.length == 2 ? int.tryParse(parts[1]) : null;
    final initial = hour != null && minute != null && hour >= 0 && minute >= 0 && hour < 24 && minute < 60
        ? TimeOfDay(hour: hour, minute: minute)
        : const TimeOfDay(hour: 9, minute: 0);
    final picked = await showCupertinoTimePicker(context, initialTime: initial);
    if (picked != null && mounted) {
      controller.text = '${picked.hour.toString().padLeft(2, '0')}:${picked.minute.toString().padLeft(2, '0')}';
      if (!isStart) slot.autoEnd = false;
      if (isStart && slot.autoEnd) {
        final end = picked.hour * 60 + picked.minute + 60;
        if (end >= 24 * 60) {
          _guide(_TimetableField.end, slot: slot, message: 'A one-hour class cannot end after midnight. Choose an earlier start or a shorter end time.');
          return;
        }
        slot.end.text = '${(end ~/ 60).toString().padLeft(2, '0')}:${(end % 60).toString().padLeft(2, '0')}';
      }
      _clearGuide();
    }
  }

  @override
  Widget build(BuildContext context) {
    final date = DateTime.parse(widget.day['date'] as String);
    return PopScope(
      canPop: !_busy,
      child: AlertDialog(
      insetPadding: const EdgeInsets.symmetric(horizontal: 12, vertical: 16),
      titlePadding: const EdgeInsets.fromLTRB(16, 12, 16, 0),
      contentPadding: const EdgeInsets.fromLTRB(16, 12, 16, 0),
      actionsPadding: const EdgeInsets.fromLTRB(12, 0, 12, 8),
      title: Text('Edit ${DateFormat('EEEE, d MMM').format(date)}',
        style: Theme.of(context).textTheme.titleMedium),
      content: SizedBox(
        width: 520,
        child: SingleChildScrollView(child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            const Text('Hold a handle and drop it on another slot to swap subjects. Edit times directly.'),
            const SizedBox(height: 10),
            for (var index = 0; index < _slots.length; index++)
              DragTarget<int>(
                key: ObjectKey(_slots[index]),
                onWillAcceptWithDetails: (details) => !_busy && details.data != index,
                onAcceptWithDetails: (details) {
                  setState(() {
                    final other = _slots[details.data].subject.text;
                    _slots[details.data].subject.text = _slots[index].subject.text;
                    _slots[index].subject.text = other;
                    _guidedSlot = null;
                    _guidedField = null;
                    _fieldError = null;
                  });
                },
                builder: (context, _, _) => Padding(
                  padding: const EdgeInsets.only(bottom: 12),
                  child: Column(children: [
                    Row(children: [
                      LongPressDraggable<int>(
                        data: index,
                        maxSimultaneousDrags: _busy ? 0 : 1,
                        feedback: const Material(child: Icon(Icons.drag_indicator)),
                        child: const Padding(padding: EdgeInsets.all(8), child: Icon(Icons.drag_indicator)),
                      ),
                      Expanded(child: GuidedHighlight(
                        key: _slots[index].subjectKey,
                        active: _isGuided(_slots[index], _TimetableField.subject),
                        pulseVersion: _guidePulse,
                        child: TextField(controller: _slots[index].subject, maxLength: 100, enabled: !_busy,
                          onChanged: (_) { if (_isGuided(_slots[index], _TimetableField.subject)) _clearGuide(); },
                          decoration: InputDecoration(labelText: 'Subject', counterText: '', errorMaxLines: 4,
                            errorText: _isGuided(_slots[index], _TimetableField.subject) ? _fieldError : null,
                            helperText: _isGuided(_slots[index], _TimetableField.subject) && _fieldError == null ? 'Next: enter a subject' : null)),
                      )),
                      IconButton(
                        tooltip: 'Remove class',
                        onPressed: _busy ? null : () => setState(() {
                          final removed = _slots.removeAt(index);
                          if (_guidedSlot == removed) {
                            _guidedSlot = null;
                            _guidedField = null;
                            _fieldError = null;
                          }
                          WidgetsBinding.instance.addPostFrameCallback((_) => removed.dispose());
                        }),
                        icon: const Icon(Icons.delete_outline),
                      ),
                    ]),
                    Row(children: [
                      Expanded(child: GuidedHighlight(
                        key: _slots[index].startKey,
                        active: _isGuided(_slots[index], _TimetableField.start),
                        pulseVersion: _guidePulse,
                        child: TextField(controller: _slots[index].start, readOnly: true, enabled: !_busy,
                          onTap: () => _pickTime(_slots[index], isStart: true),
                          decoration: InputDecoration(labelText: 'From', suffixIcon: const Icon(Icons.access_time), errorMaxLines: 8,
                            errorText: _isGuided(_slots[index], _TimetableField.start) ? _fieldError : null,
                            helperText: _isGuided(_slots[index], _TimetableField.start) && _fieldError == null ? 'Next: review time' : null)),
                      )),
                      const SizedBox(width: 8),
                      Expanded(child: GuidedHighlight(
                        key: _slots[index].endKey,
                        active: _isGuided(_slots[index], _TimetableField.end),
                        pulseVersion: _guidePulse,
                        child: TextField(controller: _slots[index].end, readOnly: true, enabled: !_busy,
                          onTap: () => _pickTime(_slots[index], isStart: false),
                          decoration: InputDecoration(labelText: 'To', suffixIcon: const Icon(Icons.access_time), errorMaxLines: 8,
                            errorText: _isGuided(_slots[index], _TimetableField.end) ? _fieldError : null)),
                      )),
                    ]),
                  ]),
                ),
              ),
            TextButton.icon(onPressed: _busy ? null : () {
              late _SlotDraft slot;
              setState(() => slot = _addSlot());
              _guide(_TimetableField.subject, slot: slot);
            }, icon: const Icon(Icons.add), label: const Text('Add class or break')),
            if (widget.subjects.isNotEmpty) ...[
              const Text('Add a registered subject'),
              Wrap(spacing: 6, children: [
                for (final subject in widget.subjects)
                  ActionChip(label: Text(subject), onPressed: _busy ? null : () {
                    late _SlotDraft slot;
                    setState(() => slot = _addSlot(subject));
                    _guide(_TimetableField.start, slot: slot);
                  }),
              ]),
            ],
            const SizedBox(height: 12),
            GuidedHighlight(
              key: _scopeKey,
              active: _isGuided(null, _TimetableField.scope),
              pulseVersion: _guidePulse,
              child: DropdownButtonFormField<String>(
              initialValue: _scope,
              decoration: InputDecoration(labelText: 'Apply this day’s schedule for', errorMaxLines: 3,
                errorText: _isGuided(null, _TimetableField.scope) ? _fieldError : null),
              items: [for (final entry in _scopes.entries) DropdownMenuItem(value: entry.key, child: Text(entry.value, overflow: TextOverflow.ellipsis))],
              onChanged: _busy ? null : (value) => setState(() {
                _scope = value;
                _guidedField = null;
                _guidedSlot = null;
                _fieldError = null;
              }),
              isExpanded: true,
            )),
            const SizedBox(height: 8),
            const Text('You are editing the displayed day. Saving replaces the whole selected weekday for that duration. Day overrides week, week overrides month, and month overrides the school-period schedule; more specific changes stay in place.', style: TextStyle(fontSize: 12)),
            if (_error != null) Padding(key: _errorKey, padding: const EdgeInsets.only(top: 10), child: ErrorInline(message: _error!)),
            if (_scope != null && _scope != 'year')
              TextButton(onPressed: _busy ? null : () => _save(reset: true), child: const Text('Remove temporary schedule')),
          ],
        )),
      ),
      actions: [
        TextButton(onPressed: _busy ? null : () => Navigator.pop(context, false), child: const Text('Cancel')),
        FilledButton(onPressed: _busy ? null : _save, child: Text(_busy ? 'Saving…' : 'Save schedule')),
      ],
      ),
    );
  }
}
