import 'dart:async';
import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:intl/intl.dart';

import '../../state/teacher_providers.dart';
import '../../services/attachment_url.dart';
import '../../theme/app_colors.dart';
import '../../widgets/section_card.dart';
import '../../widgets/guided_highlight.dart';
import '../../widgets/section_tab_button.dart';
import '../../widgets/strict_exam_students.dart';
import '../../widgets/image_source_sheet.dart';
import '../../widgets/cupertino_time_picker_sheet.dart';
import '../student/homework/lightbox.dart';

final _defaultHomeworkGradingGuidance = [
  'Grade as a strict but fair teacher for school-age learners.',
  'Use the actual assignment and retrieved uploaded curriculum as the primary sources; identify the subject and most relevant unit from the assignment and work.',
  'Treat the assigned subject as a starting point and verify it against the question and curriculum; if they conflict, request manual teacher review.',
  'Assess whether the student understands the concept and can explain the reasoning, not just whether the final phrase matches an answer key. Accept accurate paraphrases and equivalent valid methods unless exact wording is required. Award partial credit only for correct, supported work; do not reward unsupported guesses.',
  'For mathematics, check the method, each shown step, calculations, units, and final answer; identify the first incorrect step and preserve credit for correct steps.',
  'For language tasks, prioritize meaning, comprehension, and requested evidence; assess grammar, spelling, vocabulary, and style only as appropriate to the task and learner level.',
  'For science and social studies, check factual accuracy, key concepts, use of relevant evidence, and cause/effect reasoning.',
  'For multi-part work, evaluate each question or requested point separately, cite its number when visible, and base the score on demonstrated work. Give specific, age-appropriate feedback stating what is correct, what needs fixing, and one next step. Be firm, constructive, and never give generic praise or reveal a complete model answer unless the assignment asks for it.',
  'Never invent textbook facts or expected criteria. If the uploaded material, question, or submission is missing, unreadable, or insufficient to judge reliably, request manual teacher review instead of guessing.',
].join(' ');

String _normalizeClassName(String value) => value.trim().toLowerCase().replaceAll(RegExp(r'\s+'), ' ');

bool _sameClass(dynamic value, String targetClass) => _normalizeClassName(value?.toString() ?? '') == _normalizeClassName(targetClass);

DateTime? _parseDate(dynamic value) {
  if (value == null) return null;
  return DateTime.tryParse(value.toString());
}

/// yyyy-MM-dd bucket for a homework row — mirrors `getHomeworkHistoryDate()`
/// in `TeacherDashboard.jsx` (start date, falling back to created date).
String _dateKey(Map<String, dynamic> item) {
  final d = _parseDate(item['startAt'] ?? item['start_at']) ?? _parseDate(item['createdAt'] ?? item['created_at']);
  return d == null ? '' : DateFormat('yyyy-MM-dd').format(d);
}

/// Sort key for a homework row — mirrors `getHomeworkHistoryLabel()`.
DateTime? _historyLabel(Map<String, dynamic> item) {
  return _parseDate(item['startAt'] ?? item['start_at']) ?? _parseDate(item['createdAt'] ?? item['created_at']) ?? _parseDate(item['dueAt'] ?? item['due_at']);
}

List<String> _asUrlList(dynamic value, dynamic fallbackSingle) {
  if (value is List) {
    final list = value.map((v) => v?.toString().trim() ?? '').where((v) => v.isNotEmpty).toList();
    if (list.isNotEmpty) return list;
  }
  final single = fallbackSingle?.toString().trim() ?? '';
  return single.isNotEmpty ? [single] : [];
}

/// Stable identity for one assignment *group* (all students who received the
/// same homework) — mirrors `assignmentStableKey()` in `TeacherDashboard.jsx`.
String _assignmentStableKey(Map<String, dynamic> item) {
  final groupId = item['assignmentGroupId']?.toString().trim() ?? '';
  if (groupId.isNotEmpty) return groupId;
  return [
    item['subject']?.toString() ?? '',
    item['title']?.toString() ?? '',
    item['className'] ?? item['class_name'] ?? '',
    item['startAt'] ?? item['start_at'] ?? '',
    item['dueAt'] ?? item['due_at'] ?? '',
    item['createdAt'] ?? item['created_at'] ?? '',
  ].join('|');
}

/// The backend returns one homework row per student; collapse those into one
/// card per assignment group, keeping the most recently created row as the
/// representative — mirrors web's `loadHomeworkHistory()` dedup step.
List<Map<String, dynamic>> _dedupeAssignments(List<Map<String, dynamic>> items) {
  final byKey = <String, Map<String, dynamic>>{};
  for (final item in items) {
    final key = _assignmentStableKey(item);
    byKey[key] = item;
  }
  return byKey.values.toList();
}

/// True while the assignment is still active (mirrors web's auto-vanish rule:
/// once `dueAt` passes, it drops out of "Recently assigned" and only remains
/// visible via "View History").
bool _isAssignmentActive(Map<String, dynamic> item) {
  final due = _parseDate(item['dueAt'] ?? item['due_at']);
  return due == null || due.isAfter(DateTime.now());
}

/// Mirrors `announcementScheduleLabel()` in `TeacherDashboard.jsx`.
String _announcementScheduleLabel(Map<String, dynamic> a) {
  final start = _parseDate(a['startAt'] ?? a['start_at']);
  final end = _parseDate(a['endAt'] ?? a['end_at']);
  final fmt = DateFormat('MMM d, h:mm a');
  if (start != null && end != null) return 'Visible ${fmt.format(start)} \u2192 ${fmt.format(end)}';
  if (start != null) return 'Visible from ${fmt.format(start)}';
  if (end != null) return 'Visible until ${fmt.format(end)}';
  return 'Always visible';
}

Future<DateTime?> _pickDateTime(BuildContext context, {DateTime? initial}) async {
  final date = await showDatePicker(
    context: context,
    initialDate: initial ?? DateTime.now(),
    firstDate: DateTime.now().subtract(const Duration(days: 1)),
    lastDate: DateTime.now().add(const Duration(days: 365)),
  );
  if (date == null || !context.mounted) return null;
  final time = await showCupertinoTimePicker(
    context,
    initialTime: initial != null ? TimeOfDay.fromDateTime(initial) : TimeOfDay.now(),
  );
  if (time == null) return date;
  return DateTime(date.year, date.month, date.day, time.hour, time.minute);
}

enum _TeacherHomeSection { announcements, homework, tests }

class TeacherHomeTab extends ConsumerStatefulWidget {
  const TeacherHomeTab({super.key, required this.activeClassBanner, this.isActive = true});

  final Widget activeClassBanner;
  final bool isActive;

  @override
  ConsumerState<TeacherHomeTab> createState() => _TeacherHomeTabState();
}

class _TeacherHomeTabState extends ConsumerState<TeacherHomeTab> {
  _TeacherHomeSection _section = _TeacherHomeSection.announcements;
  final _homeworkClassKey = GlobalKey();
  final _mockClassKey = GlobalKey();
  final _announcementClassKey = GlobalKey();
  int _classPulse = 0;
  int _otherClassPulse = 0;
  String? _homeworkClassError;
  bool _announcementClassError = false;
  bool _mockClassError = false;

  void _showHomeworkClass(String? error) {
    FocusScope.of(context).unfocus();
    setState(() {
      if (error != null) _homeworkClassError = error;
      _classPulse++;
    });
    WidgetsBinding.instance.addPostFrameCallback((_) {
      final target = _homeworkClassKey.currentContext;
      if (!mounted || !widget.isActive || _section != _TeacherHomeSection.homework || target == null) return;
      Scrollable.ensureVisible(target, alignment: 0.05, duration: guidedScrollDuration(target), curve: Curves.easeInOut);
    });
  }

  @override
  Widget build(BuildContext context) {
    final targetClass = ref.watch(teacherTargetClassProvider);
    ref.listen(teacherTargetClassProvider, (previous, next) {
      if (previous != next && (_homeworkClassError != null || _announcementClassError || _mockClassError)) {
        setState(() {
          _homeworkClassError = null;
          _announcementClassError = false;
          _mockClassError = false;
        });
      }
    });
    final panels = [
      _AnnouncementsPanel(
        targetClass: targetClass,
        isActive: widget.isActive && _section == _TeacherHomeSection.announcements,
        onShowClass: () {
          setState(() { _announcementClassError = true; _otherClassPulse++; });
          if (widget.isActive && _section == _TeacherHomeSection.announcements) showGuidedTarget(_announcementClassKey, canShow: () => mounted && widget.isActive && _section == _TeacherHomeSection.announcements);
        },
      ),
      _AssignHomeworkPanel(
        targetClass: targetClass,
        isActive: widget.isActive && _section == _TeacherHomeSection.homework,
        onShowClass: _showHomeworkClass,
        onClearClassError: () {
          if (_homeworkClassError != null) setState(() => _homeworkClassError = null);
        },
        classError: _homeworkClassError,
      ),
      _MockTestsPanel(
        targetClass: targetClass,
        isActive: widget.isActive && _section == _TeacherHomeSection.tests,
        onShowClass: () {
          setState(() { _mockClassError = true; _otherClassPulse++; });
          if (widget.isActive && _section == _TeacherHomeSection.tests) showGuidedTarget(_mockClassKey, canShow: () => mounted && widget.isActive && _section == _TeacherHomeSection.tests);
        },
      ),
    ];
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Padding(
          padding: const EdgeInsets.fromLTRB(12, 8, 12, 4),
          child: IntrinsicHeight(
            child: Row(
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
              for (final (section, label, icon) in const [
                (_TeacherHomeSection.announcements, 'Announcements', Icons.campaign_outlined),
                (_TeacherHomeSection.homework, 'Homework', Icons.edit_note_rounded),
                (_TeacherHomeSection.tests, 'Mock Tests', Icons.quiz_outlined),
              ]) ...[
                if (section != _TeacherHomeSection.announcements)
                  const SizedBox(width: 8),
                Expanded(
                  child: SectionTabButton(
                    label: label,
                    icon: icon,
                    compact: true,
                    selected: _section == section,
                    onPressed: () {
                      if (section == _section) return;
                      FocusScope.of(context).unfocus();
                      setState(() => _section = section);
                    },
                  ),
                ),
              ],
              ],
            ),
          ),
        ),
        Expanded(
          child: IndexedStack(
            index: _section.index,
            sizing: StackFit.expand,
            children: [
              for (final (index, panel) in panels.indexed)
                ExcludeFocus(
                  excluding: index != _section.index,
                  child: TickerMode(
                    enabled: index == _section.index,
                    child: SingleChildScrollView(
                      primary: false,
                      padding: const EdgeInsets.fromLTRB(12, 8, 12, 100),
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.stretch,
                        children: [
                          if (index == _TeacherHomeSection.homework.index)
                            GuidedHighlight(
                              key: _homeworkClassKey,
                              active: widget.isActive && _section == _TeacherHomeSection.homework && (targetClass == 'all' || _homeworkClassError != null),
                              pulseVersion: _classPulse,
                              child: Column(
                                crossAxisAlignment: CrossAxisAlignment.stretch,
                                children: [
                                  widget.activeClassBanner,
                                  if (_homeworkClassError != null)
                                    Padding(
                                      padding: const EdgeInsets.fromLTRB(4, 6, 4, 2),
                                      child: Semantics(
                                        liveRegion: true,
                                        child: Text(_homeworkClassError!, style: TextStyle(fontSize: 12, color: AppColors.readableAccent(AppColors.danger, dark: AppColors.of(context).isDark))),
                                      ),
                                    ),
                                ],
                              ),
                            )
                          else if (index == _TeacherHomeSection.tests.index)
                            GuidedHighlight(
                              key: _mockClassKey,
                              active: widget.isActive && _section == _TeacherHomeSection.tests && targetClass == 'all',
                              pulseVersion: _otherClassPulse,
                              child: Column(
                                crossAxisAlignment: CrossAxisAlignment.stretch,
                                children: [
                                  widget.activeClassBanner,
                                  if (_mockClassError)
                                    Semantics(liveRegion: true, child: Text('Select a class before creating a test.', style: TextStyle(fontSize: 12, color: AppColors.readableAccent(AppColors.danger, dark: AppColors.of(context).isDark)))),
                                ],
                              ),
                            )
                          else
                            GuidedHighlight(
                              key: _announcementClassKey,
                              active: widget.isActive && _section == _TeacherHomeSection.announcements && targetClass == 'all',
                              pulseVersion: _otherClassPulse,
                              child: Column(
                                crossAxisAlignment: CrossAxisAlignment.stretch,
                                children: [
                                  widget.activeClassBanner,
                                  if (_announcementClassError)
                                    Semantics(liveRegion: true, child: Text('Select a class before posting.', style: TextStyle(fontSize: 12, color: AppColors.readableAccent(AppColors.danger, dark: AppColors.of(context).isDark)))),
                                ],
                              ),
                            ),
                          const SizedBox(height: 10),
                          panel,
                        ],
                      ),
                    ),
                  ),
                ),
            ],
          ),
        ),
      ],
    );
  }
}

class _SectionCard extends StatelessWidget {
  final String title;
  final Widget child;

  const _SectionCard({required this.title, required this.child});

  @override
  Widget build(BuildContext context) {
    return SectionCard(
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Text(title, style: TextStyle(fontSize: 17, fontWeight: FontWeight.w800, color: AppColors.of(context).text)),
          const SizedBox(height: 10),
          child,
        ],
      ),
    );
  }
}

class _DateTimeField extends StatelessWidget {
  final String label;
  final DateTime? value;
  final ValueChanged<DateTime?> onChanged;

  const _DateTimeField({required this.label, required this.value, required this.onChanged});

  @override
  Widget build(BuildContext context) {
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Text(label, style: TextStyle(fontSize: 10, color: AppColors.of(context).muted, fontWeight: FontWeight.w700, letterSpacing: 0.4)),
        const SizedBox(height: 4),
        InkWell(
          borderRadius: BorderRadius.circular(8),
          onTap: () async {
            final picked = await _pickDateTime(context, initial: value);
            if (picked != null) onChanged(picked);
          },
          child: Container(
            padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 12),
            decoration: BoxDecoration(border: Border.all(color: AppColors.of(context).line), borderRadius: BorderRadius.circular(8)),
            child: Row(
              children: [
                Expanded(
                  child: Text(
                    value != null ? DateFormat('d MMM, h:mm a').format(value!) : 'dd/mm/yyyy, --:--',
                    style: TextStyle(fontSize: 12, color: value != null ? AppColors.of(context).text : AppColors.of(context).muted),
                    overflow: TextOverflow.ellipsis,
                  ),
                ),
                Icon(Icons.calendar_today_rounded, size: 14, color: AppColors.of(context).muted),
              ],
            ),
          ),
        ),
      ],
    );
  }
}

// ── Announcements ───────────────────────────────────────────────────────

class _AnnouncementsPanel extends ConsumerStatefulWidget {
  final String targetClass;
  final bool isActive;
  final VoidCallback onShowClass;

  const _AnnouncementsPanel({required this.targetClass, required this.isActive, required this.onShowClass});

  @override
  ConsumerState<_AnnouncementsPanel> createState() => _AnnouncementsPanelState();
}

class _AnnouncementsPanelState extends ConsumerState<_AnnouncementsPanel> {
  final _titleCtrl = TextEditingController();
  final _messageCtrl = TextEditingController();
  DateTime? _visibleFrom;
  DateTime? _visibleUntil;
  bool _posting = false;
  String? _error;
  final _titleKey = GlobalKey();
  final _messageKey = GlobalKey();
  final _scheduleKey = GlobalKey();
  final _editingTitleKey = GlobalKey();
  final _editingMessageKey = GlobalKey();
  final _editingScheduleKey = GlobalKey();
  int _guidePulse = 0;
  String? _invalidField;

  String? _editingAnnId;
  final _editingTitleCtrl = TextEditingController();
  final _editingMessageCtrl = TextEditingController();
  DateTime? _editingVisibleFrom;
  DateTime? _editingVisibleUntil;
  bool _editingSaving = false;
  String? _editingError;

  void _clearInvalidField() {
    if (_invalidField == null) return;
    _invalidField = null;
    _error = null;
    _editingError = null;
  }

  @override
  void dispose() {
    _titleCtrl.dispose();
    _messageCtrl.dispose();
    _editingTitleCtrl.dispose();
    _editingMessageCtrl.dispose();
    super.dispose();
  }

  Future<void> _submit() async {
    if (_titleCtrl.text.trim().isEmpty || _messageCtrl.text.trim().isEmpty) {
      final titleMissing = _titleCtrl.text.trim().isEmpty;
      setState(() {
        _error = 'Please enter both a title and a message.';
        _invalidField = titleMissing ? 'title' : 'message';
        _guidePulse++;
      });
      if (widget.isActive) showGuidedTarget(titleMissing ? _titleKey : _messageKey, canShow: () => mounted && widget.isActive);
      return;
    }
    if (widget.targetClass == 'all') {
      setState(() => _error = 'Please select a class at the top of the page before posting an announcement.');
      widget.onShowClass();
      return;
    }
    if (_visibleFrom != null && _visibleUntil != null && !_visibleUntil!.isAfter(_visibleFrom!)) {
      setState(() {
        _error = 'End time must be after the start time.';
        _invalidField = 'schedule';
        _guidePulse++;
      });
      if (widget.isActive) showGuidedTarget(_scheduleKey, canShow: () => mounted && widget.isActive);
      return;
    }
    setState(() {
      _posting = true;
      _error = null;
      _invalidField = null;
    });
    try {
      await ref.read(teacherApiServiceProvider).postAnnouncement(
            title: _titleCtrl.text.trim(),
            message: _messageCtrl.text.trim(),
            className: widget.targetClass,
            startAt: _visibleFrom?.toUtc().toIso8601String(),
            endAt: _visibleUntil?.toUtc().toIso8601String(),
          );
      _titleCtrl.clear();
      _messageCtrl.clear();
      setState(() {
        _visibleFrom = null;
        _visibleUntil = null;
      });
      ref.invalidate(teacherAnnouncementsProvider);
    } catch (e) {
      setState(() => _error = e.toString().replaceFirst('Exception: ', ''));
    } finally {
      if (mounted) setState(() => _posting = false);
    }
  }

  void _startEdit(Map<String, dynamic> a) {
    setState(() {
      _editingAnnId = a['id']?.toString();
      _editingTitleCtrl.text = a['title']?.toString() ?? '';
      _editingMessageCtrl.text = a['message']?.toString() ?? '';
      _editingVisibleFrom = _parseDate(a['startAt'] ?? a['start_at'])?.toLocal();
      _editingVisibleUntil = _parseDate(a['endAt'] ?? a['end_at'])?.toLocal();
      _editingError = null;
      _invalidField = null;
    });
  }

  void _cancelEdit() {
    setState(() {
      _editingAnnId = null;
      _editingTitleCtrl.clear();
      _editingMessageCtrl.clear();
      _editingVisibleFrom = null;
      _editingVisibleUntil = null;
      _editingError = null;
    });
  }

  Future<void> _saveEdit() async {
    final id = _editingAnnId;
    if (id == null) return;
    if (_editingTitleCtrl.text.trim().isEmpty || _editingMessageCtrl.text.trim().isEmpty) {
      final titleMissing = _editingTitleCtrl.text.trim().isEmpty;
      setState(() {
        _editingError = 'Please enter both a title and a message.';
        _invalidField = titleMissing ? 'edit-title' : 'edit-message';
        _guidePulse++;
      });
      if (widget.isActive) showGuidedTarget(titleMissing ? _editingTitleKey : _editingMessageKey, canShow: () => mounted && widget.isActive);
      return;
    }
    if (_editingVisibleFrom != null && _editingVisibleUntil != null && !_editingVisibleUntil!.isAfter(_editingVisibleFrom!)) {
      setState(() {
        _editingError = 'End time must be after the start time.';
        _invalidField = 'edit-schedule';
        _guidePulse++;
      });
      if (widget.isActive) showGuidedTarget(_editingScheduleKey, canShow: () => mounted && widget.isActive);
      return;
    }
    setState(() {
      _editingSaving = true;
      _editingError = null;
    });
    try {
      await ref.read(teacherApiServiceProvider).updateAnnouncement(
            id,
            title: _editingTitleCtrl.text.trim(),
            message: _editingMessageCtrl.text.trim(),
            startAt: _editingVisibleFrom?.toUtc().toIso8601String(),
            endAt: _editingVisibleUntil?.toUtc().toIso8601String(),
          );
      ref.invalidate(teacherAnnouncementsProvider);
      _cancelEdit();
    } catch (e) {
      setState(() => _editingError = e.toString().replaceFirst('Exception: ', ''));
    } finally {
      if (mounted) setState(() => _editingSaving = false);
    }
  }

  Future<void> _deleteAnnouncement(String id) async {
    final confirmed = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: const Text('Delete announcement?'),
        content: const Text('This cannot be undone.'),
        actions: [
          TextButton(onPressed: () => Navigator.pop(ctx, false), child: const Text('Cancel')),
          TextButton(onPressed: () => Navigator.pop(ctx, true), child: const Text('Delete', style: TextStyle(color: AppColors.danger))),
        ],
      ),
    );
    if (confirmed != true) return;
    try {
      await ref.read(teacherApiServiceProvider).deleteAnnouncement(id);
      if (_editingAnnId == id) _cancelEdit();
      ref.invalidate(teacherAnnouncementsProvider);
    } catch (e) {
      if (!mounted) return;
      setState(() => _error = e.toString().replaceFirst('Exception: ', ''));
    }
  }

  @override
  Widget build(BuildContext context) {
    // Unlike other panels, announcements have no useful "all classes" view —
    // show nothing until a specific class is selected.
    // Web only ever shows the 5 most recent per class — mirror that here too.
    final announcementsAsync = ref.watch(teacherAnnouncementsProvider);
    final announcements = widget.targetClass == 'all'
        ? const <Map<String, dynamic>>[]
        : (announcementsAsync.value ?? const <Map<String, dynamic>>[])
            .where((a) => _sameClass(a['className'] ?? a['class_name'], widget.targetClass))
            .take(5)
            .toList();

    return _SectionCard(
      title: 'Post an announcement',
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Text.rich(
            TextSpan(
              text: 'Broadcast an update to ',
              style: TextStyle(fontSize: 13, color: AppColors.of(context).muted),
              children: [
                TextSpan(
                  text: widget.targetClass == 'all' ? 'the selected class' : widget.targetClass,
                  style: TextStyle(fontWeight: FontWeight.w700, color: AppColors.of(context).text),
                ),
                const TextSpan(text: '.'),
              ],
            ),
          ),
          const SizedBox(height: 10),
          GuidedHighlight(
            key: _titleKey,
            active: widget.isActive && _editingAnnId == null && (_invalidField == 'title' || (widget.targetClass != 'all' && _titleCtrl.text.trim().isEmpty)),
            pulseVersion: _guidePulse,
            child: TextField(controller: _titleCtrl, onChanged: (_) => setState(_clearInvalidField), decoration: InputDecoration(hintText: 'Announcement title', errorText: _invalidField == 'title' ? 'Enter a title.' : null)),
          ),
          const SizedBox(height: 8),
          GuidedHighlight(
            key: _messageKey,
            active: widget.isActive && _editingAnnId == null && (_invalidField == 'message' || (widget.targetClass != 'all' && _titleCtrl.text.trim().isNotEmpty && _messageCtrl.text.trim().isEmpty)),
            pulseVersion: _guidePulse,
            child: TextField(controller: _messageCtrl, onChanged: (_) => setState(_clearInvalidField), maxLines: 3, decoration: InputDecoration(hintText: 'Type announcement message', errorText: _invalidField == 'message' ? 'Enter a message.' : null)),
          ),
          const SizedBox(height: 10),
          GuidedHighlight(
            key: _scheduleKey,
            active: widget.isActive && _invalidField == 'schedule',
            pulseVersion: _guidePulse,
            child: Row(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Expanded(child: _DateTimeField(label: 'VISIBLE FROM (OPTIONAL)', value: _visibleFrom, onChanged: (v) => setState(() { _visibleFrom = v; _clearInvalidField(); }))),
                const SizedBox(width: 10),
                Expanded(child: _DateTimeField(label: 'VISIBLE UNTIL (OPTIONAL)', value: _visibleUntil, onChanged: (v) => setState(() { _visibleUntil = v; _clearInvalidField(); }))),
              ],
            ),
          ),
          if (_invalidField == 'schedule')
            Text('End time must be after the start time.', style: TextStyle(fontSize: 12, color: AppColors.readableAccent(AppColors.danger, dark: AppColors.of(context).isDark))),
          const SizedBox(height: 6),
          Text('Leave blank to post immediately and keep it visible indefinitely.', style: TextStyle(fontSize: 11, color: AppColors.of(context).muted)),
          const SizedBox(height: 12),
          SizedBox(
            width: double.infinity,
            child: ElevatedButton(
              onPressed: _posting ? null : _submit,
              child: Text(_posting
                  ? 'Posting...'
                  : widget.targetClass == 'all'
                      ? 'Select a class first'
                      : 'Post to ${widget.targetClass}'),
            ),
          ),
          if (_error != null && _invalidField != 'schedule') ...[
            const SizedBox(height: 8),
            Text(_error!, style: const TextStyle(color: AppColors.danger, fontSize: 12)),
          ],
          const SizedBox(height: 14),
          if (announcementsAsync.isLoading && !announcementsAsync.hasValue) ...[
            const SkeletonBox(height: 46),
            const SkeletonBox(height: 46),
          ] else if (announcements.isEmpty)
            Text(
              widget.targetClass == 'all' ? 'Select a class to see its announcements.' : 'No announcements posted yet.',
              style: TextStyle(fontSize: 12, color: AppColors.of(context).muted),
            )
          else
            for (final a in announcements)
              _AnnouncementTile(
                announcement: a,
                onEdit: () => _startEdit(a),
                onDelete: () => _deleteAnnouncement(a['id']?.toString() ?? ''),
              ),
          if (_editingAnnId != null) ...[
            const SizedBox(height: 14),
            Container(
              padding: const EdgeInsets.all(12),
              decoration: BoxDecoration(
                color: AppColors.of(context).brandSoft,
                border: Border.all(color: AppColors.brand, width: 2),
                borderRadius: BorderRadius.circular(10),
              ),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  const Text('Edit Announcement', style: TextStyle(fontSize: 14, fontWeight: FontWeight.w800)),
                  const SizedBox(height: 10),
                  GuidedHighlight(
                    key: _editingTitleKey,
                    active: widget.isActive && _invalidField == 'edit-title',
                    pulseVersion: _guidePulse,
                    child: TextField(controller: _editingTitleCtrl, onChanged: (_) => setState(_clearInvalidField), decoration: InputDecoration(hintText: 'Announcement title', errorText: _invalidField == 'edit-title' ? 'Enter a title.' : null)),
                  ),
                  const SizedBox(height: 8),
                  GuidedHighlight(
                    key: _editingMessageKey,
                    active: widget.isActive && _invalidField == 'edit-message',
                    pulseVersion: _guidePulse,
                    child: TextField(controller: _editingMessageCtrl, onChanged: (_) => setState(_clearInvalidField), maxLines: 3, decoration: InputDecoration(hintText: 'Type announcement message', errorText: _invalidField == 'edit-message' ? 'Enter a message.' : null)),
                  ),
                  const SizedBox(height: 10),
                  GuidedHighlight(
                    key: _editingScheduleKey,
                    active: widget.isActive && _invalidField == 'edit-schedule',
                    pulseVersion: _guidePulse,
                    child: Row(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Expanded(child: _DateTimeField(label: 'VISIBLE FROM (OPTIONAL)', value: _editingVisibleFrom, onChanged: (v) => setState(() { _editingVisibleFrom = v; _clearInvalidField(); }))),
                        const SizedBox(width: 10),
                        Expanded(child: _DateTimeField(label: 'VISIBLE UNTIL (OPTIONAL)', value: _editingVisibleUntil, onChanged: (v) => setState(() { _editingVisibleUntil = v; _clearInvalidField(); }))),
                      ],
                    ),
                  ),
                  if (_invalidField == 'edit-schedule')
                    Text('End time must be after the start time.', style: TextStyle(fontSize: 12, color: AppColors.readableAccent(AppColors.danger, dark: AppColors.of(context).isDark))),
                  const SizedBox(height: 12),
                  Row(
                    children: [
                      Expanded(
                        child: OutlinedButton(
                          onPressed: _editingSaving ? null : _cancelEdit,
                          child: const Text('Cancel'),
                        ),
                      ),
                      const SizedBox(width: 10),
                      Expanded(
                        flex: 2,
                        child: ElevatedButton(
                          onPressed: _editingSaving ? null : _saveEdit,
                          child: Text(_editingSaving ? 'Saving...' : 'Save Changes'),
                        ),
                      ),
                    ],
                  ),
                  if (_editingError != null && _invalidField != 'edit-schedule') ...[
                    const SizedBox(height: 8),
                    Text(_editingError!, style: const TextStyle(fontSize: 12, color: AppColors.danger)),
                  ],
                ],
              ),
            ),
          ],
        ],
      ),
    );
  }
}

class _AnnouncementTile extends StatefulWidget {
  final Map<String, dynamic> announcement;
  final VoidCallback onEdit;
  final VoidCallback onDelete;

  const _AnnouncementTile({required this.announcement, required this.onEdit, required this.onDelete});

  @override
  State<_AnnouncementTile> createState() => _AnnouncementTileState();
}

class _AnnouncementTileState extends State<_AnnouncementTile> {
  bool _expanded = false;

  @override
  Widget build(BuildContext context) {
    final title = widget.announcement['title']?.toString() ?? '';
    final message = widget.announcement['message']?.toString() ?? '';
    return Container(
      margin: const EdgeInsets.only(top: 8),
      padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 8),
      decoration: BoxDecoration(color: AppColors.of(context).background, borderRadius: BorderRadius.circular(8)),
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Expanded(
            child: InkWell(
              onTap: () => setState(() => _expanded = !_expanded),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Row(
                    children: [
                      Icon(_expanded ? Icons.keyboard_arrow_down_rounded : Icons.chevron_right_rounded, size: 16, color: AppColors.of(context).muted),
                      Expanded(child: Text(title, style: const TextStyle(fontWeight: FontWeight.w700, fontSize: 13))),
                    ],
                  ),
                  if (_expanded) ...[
                    const SizedBox(height: 2),
                    Text(message, style: TextStyle(fontSize: 12, color: AppColors.of(context).text)),
                    const SizedBox(height: 4),
                    Text(_announcementScheduleLabel(widget.announcement), style: TextStyle(fontSize: 11, color: AppColors.of(context).muted)),
                  ],
                ],
              ),
            ),
          ),
          IconButton(
            icon: Icon(Icons.edit_outlined, color: AppColors.of(context).accent, size: 20),
            tooltip: 'Edit',
            onPressed: widget.onEdit,
          ),
          IconButton(
            icon: const Icon(Icons.delete_outline_rounded, color: AppColors.danger, size: 20),
            tooltip: 'Delete',
            onPressed: widget.onDelete,
          ),
        ],
      ),
    );
  }
}

// ── Assign Homework ──────────────────────────────────────────────────────

enum _HomeworkGuideStep { instructions, resources, schedule, assign }

class _AssignHomeworkPanel extends ConsumerStatefulWidget {
  final String targetClass;
  final bool isActive;
  final ValueChanged<String?> onShowClass;
  final VoidCallback onClearClassError;
  final String? classError;

  const _AssignHomeworkPanel({
    required this.targetClass,
    required this.isActive,
    required this.onShowClass,
    required this.onClearClassError,
    required this.classError,
  });

  @override
  ConsumerState<_AssignHomeworkPanel> createState() => _AssignHomeworkPanelState();
}

class _AssignHomeworkPanelState extends ConsumerState<_AssignHomeworkPanel> {
  final _titleCtrl = TextEditingController();
  final _noteCtrl = TextEditingController();
  final _gradingGuidanceCtrl = TextEditingController(text: _defaultHomeworkGradingGuidance);
  DateTime? _startAt;
  DateTime? _dueAt;
  final List<String> _attachmentUrls = [];
  final List<String> _lessonIds = [];
  bool _showLessonPicker = false;
  bool _uploading = false;
  bool _assigning = false;
  String? _info;
  String? _titleError;
  String? _startError;
  String? _dueError;
  int _validationPulse = 0;
  _HomeworkGuideStep _guideStep = _HomeworkGuideStep.instructions;
  final _titleKey = GlobalKey();
  final _instructionsKey = GlobalKey();
  final _resourcesKey = GlobalKey();
  final _scheduleKey = GlobalKey();
  final _startKey = GlobalKey();
  final _dueKey = GlobalKey();
  final _assignKey = GlobalKey();
  final _recentKey = GlobalKey();

  // ── Edit-homework state — mirrors web's separate `editingHw*` state
  // (`onStartEditHomework` / `onSaveHomeworkEdit` / `onCancelEditHomework` in
  // `TeacherDashboard.jsx`). Populated when the teacher taps "Edit" on an
  // item in "Recently assigned".
  String? _editingHwId;
  final _editingTitleCtrl = TextEditingController();
  final _editingHomeworkTitleKey = GlobalKey();
  bool _editingTitleError = false;
  final _editingNoteCtrl = TextEditingController();
  final _editingGradingGuidanceCtrl = TextEditingController(text: _defaultHomeworkGradingGuidance);
  DateTime? _editingStartAt;
  DateTime? _editingDueAt;
  final List<String> _editingAttachmentUrls = [];
  final List<String> _editingLessonIds = [];
  bool _editingShowLessonPicker = false;
  bool _editingUploading = false;
  bool _editingSaving = false;
  String? _editingInfo;

  // Re-checks due dates every minute so an assignment quietly drops out of
  // "Recently assigned" once it expires, without needing a manual refresh —
  // mirrors the web's `setInterval(..., 60000)` active-assignment pruning.
  Timer? _pruneTimer;

  @override
  void initState() {
    super.initState();
    _pruneTimer = Timer.periodic(const Duration(minutes: 1), (_) {
      if (mounted) setState(() {});
    });
  }

  @override
  void dispose() {
    _pruneTimer?.cancel();
    _titleCtrl.dispose();
    _noteCtrl.dispose();
    _gradingGuidanceCtrl.dispose();
    _editingTitleCtrl.dispose();
    _editingNoteCtrl.dispose();
    _editingGradingGuidanceCtrl.dispose();
    super.dispose();
  }

  Future<void> _pickImages() async {
    final picked = await pickImagesWithSourceChoice(context, limit: 6);
    if (picked.isEmpty) return;
    setState(() {
      _uploading = true;
      _info = 'Uploading ${picked.length} image${picked.length == 1 ? '' : 's'}...';
    });
    final uploaded = <String>[];
    for (final file in picked) {
      try {
        final bytes = await file.readAsBytes();
        final mimeType = file.mimeType ?? 'image/jpeg';
        final dataUrl = 'data:$mimeType;base64,${base64Encode(bytes)}';
        final url = await ref.read(teacherApiServiceProvider).uploadHomeworkImage(fileName: file.name, mimeType: mimeType, dataUrl: dataUrl);
        if (url.isNotEmpty) uploaded.add(url);
      } catch (_) {
        // best-effort — keep going with remaining images
      }
    }
    if (!mounted) return;
    setState(() {
      _uploading = false;
      _attachmentUrls.addAll(uploaded);
      _info = uploaded.length == picked.length ? 'Uploaded ${uploaded.length} image${uploaded.length == 1 ? '' : 's'}.' : 'Uploaded ${uploaded.length}/${picked.length} image(s).';
    });
  }

  Future<void> _submit() async {
    if (widget.targetClass == 'all') {
      setState(() => _info = null);
      widget.onShowClass('Please select a class before assigning homework.');
      return;
    }
    if (_titleCtrl.text.trim().isEmpty) {
      setState(() {
        _titleError = 'Please enter a homework title.';
        _info = null;
        _validationPulse++;
      });
      _showField(_titleKey);
      return;
    }
    if (_startError != null || _dueError != null) {
      setState(() => _validationPulse++);
      _showField(_startError != null ? _startKey : _dueKey);
      return;
    }
    if (_startAt != null && _dueAt != null && _dueAt!.isBefore(_startAt!)) {
      setState(() {
        _dueError = 'Due date and time cannot be before the start.';
        _info = null;
        _validationPulse++;
      });
      _showField(_dueKey);
      return;
    }
    if (_uploading) {
      setState(() => _info = 'Please wait for image upload to finish before assigning homework.');
      return;
    }
    final assignedClass = widget.targetClass;
    FocusScope.of(context).unfocus();
    setState(() {
      _assigning = true;
      _info = null;
    });
    final subject = ref.read(teacherProfileProvider).value?['subject']?.toString() ?? 'General';
    final lessons = ref.read(teacherLessonsProvider).value ?? const <Map<String, dynamic>>[];
    final lessonTitles = _lessonIds
        .map((id) => lessons.firstWhere((l) => l['id']?.toString() == id, orElse: () => const {})['title']?.toString() ?? '')
        .where((t) => t.isNotEmpty)
        .toList();
    try {
      final res = await ref.read(teacherApiServiceProvider).assignHomework(
            title: _titleCtrl.text.trim(),
            subject: subject,
            note: _noteCtrl.text.trim().isEmpty ? null : _noteCtrl.text.trim(),
            gradingGuidance: _gradingGuidanceCtrl.text.trim().isEmpty ? null : _gradingGuidanceCtrl.text.trim(),
            attachmentUrls: _attachmentUrls,
            startAt: _startAt?.toIso8601String(),
            dueAt: _dueAt?.toIso8601String(),
            className: assignedClass,
            lessonIds: _lessonIds,
            lessonTitles: lessonTitles,
          );
      if (!mounted) return;
      final created = (res['created'] as num?)?.toInt() ?? 0;
      if (created > 0) {
        widget.onClearClassError();
        _titleCtrl.clear();
        _noteCtrl.clear();
        _gradingGuidanceCtrl.text = _defaultHomeworkGradingGuidance;
        setState(() {
          _attachmentUrls.clear();
          _lessonIds.clear();
          _startAt = null;
          _dueAt = null;
          _titleError = null;
          _startError = null;
          _dueError = null;
          _guideStep = _HomeworkGuideStep.instructions;
          _info = '✅ Assigned to $assignedClass | Students: $created';
        });
        ref.invalidate(teacherHomeworkProvider);
        _showRecentAfterRefresh(assignedClass);
      } else {
        _showAssignmentError(res['error']?.toString() ?? 'No assignments created.');
      }
    } catch (e) {
      if (mounted) _showAssignmentError(e.toString().replaceFirst('Exception: ', ''));
    } finally {
      if (mounted) setState(() => _assigning = false);
    }
  }

  void _showField(GlobalKey key) {
    FocusScope.of(context).unfocus();
    WidgetsBinding.instance.addPostFrameCallback((_) {
      final target = key.currentContext;
      if (!mounted || !widget.isActive || target == null) return;
      Scrollable.ensureVisible(target, alignment: 0.2, duration: guidedScrollDuration(target), curve: Curves.easeInOut);
    });
  }

  void _showAssignmentError(String error) {
    if (error.startsWith('You do not teach ') || error.startsWith('No students found in class ') || error == 'Provide either className or studentIds') {
      setState(() => _info = null);
      widget.onShowClass(error);
    } else if (error == 'startAt cannot be in a past day' || error == 'Invalid startAt date') {
      setState(() {
        _startError = error == 'Invalid startAt date' ? 'Choose a valid start date.' : 'Start date cannot be in a past day.';
        _info = null;
        _validationPulse++;
      });
      _showField(_startKey);
    } else if (error == 'dueAt cannot be in a past day' || error == 'Invalid dueAt date' || error == 'dueAt must be after startAt') {
      setState(() {
        _dueError = error == 'Invalid dueAt date'
            ? 'Choose a valid due date.'
            : error == 'dueAt cannot be in a past day'
                ? 'Due date cannot be in a past day.'
                : 'Due date and time cannot be before the start.';
        _info = null;
        _validationPulse++;
      });
      _showField(_dueKey);
    } else {
      setState(() => _info = error);
    }
  }

  Future<void> _showRecentAfterRefresh(String assignedClass) async {
    try {
      await ref.read(teacherHomeworkProvider.future);
    } catch (error) {
      if (!mounted) return;
      debugPrint('Homework refresh after assignment failed: $error');
    }
    if (!mounted) return;
    WidgetsBinding.instance.addPostFrameCallback((_) {
      final recentContext = _recentKey.currentContext;
      if (!mounted || !widget.isActive || widget.targetClass != assignedClass || recentContext == null) return;
      Scrollable.ensureVisible(
        recentContext,
        alignment: 0.05,
        duration: guidedScrollDuration(recentContext, duration: const Duration(milliseconds: 400)),
        curve: Curves.easeInOut,
      );
    });
  }

  /// Populates the edit form from a "Recently assigned" row — mirrors
  /// `onStartEditHomework(homework)` in `TeacherDashboard.jsx`.
  void _startEdit(Map<String, dynamic> hw) {
    final savedGuidance = hw['gradingGuidance']?.toString().trim() ?? '';
    setState(() {
      _editingHwId = hw['id']?.toString();
      _editingTitleCtrl.text = hw['title']?.toString() ?? '';
      _editingNoteCtrl.text = hw['note']?.toString() ?? '';
      _editingGradingGuidanceCtrl.text =
          savedGuidance.isEmpty ? _defaultHomeworkGradingGuidance : savedGuidance;
      _editingStartAt = _parseDate(hw['startAt'] ?? hw['start_at']);
      _editingDueAt = _parseDate(hw['dueAt'] ?? hw['due_at']);
      _editingAttachmentUrls
        ..clear()
        ..addAll(_asUrlList(hw['attachmentUrls'] ?? hw['attachment_urls'], hw['attachmentUrl'] ?? hw['attachment_url']));
      _editingLessonIds
        ..clear()
        ..addAll(((hw['lessonIds'] ?? hw['lesson_ids']) as List?)?.map((v) => v.toString()) ?? const <String>[]);
      _editingShowLessonPicker = false;
      _editingInfo = null;
      _editingTitleError = false;
    });
  }

  /// Mirrors `onCancelEditHomework()`.
  void _cancelEdit() {
    setState(() {
      _editingHwId = null;
      _editingTitleCtrl.clear();
      _editingNoteCtrl.clear();
      _editingGradingGuidanceCtrl.text = _defaultHomeworkGradingGuidance;
      _editingStartAt = null;
      _editingDueAt = null;
      _editingAttachmentUrls.clear();
      _editingLessonIds.clear();
      _editingShowLessonPicker = false;
      _editingInfo = null;
    });
  }

  /// Mirrors `onEditHomeworkFilesSelected(files)` — uploads new images and
  /// appends them to the editable attachment list.
  Future<void> _pickEditImages() async {
    final picked = await pickImagesWithSourceChoice(context, limit: 6);
    if (picked.isEmpty) return;
    setState(() {
      _editingUploading = true;
      _editingInfo = 'Uploading ${picked.length} image${picked.length == 1 ? '' : 's'}...';
    });
    final uploaded = <String>[];
    for (final file in picked) {
      try {
        final bytes = await file.readAsBytes();
        final mimeType = file.mimeType ?? 'image/jpeg';
        final dataUrl = 'data:$mimeType;base64,${base64Encode(bytes)}';
        final url = await ref.read(teacherApiServiceProvider).uploadHomeworkImage(fileName: file.name, mimeType: mimeType, dataUrl: dataUrl);
        if (url.isNotEmpty) uploaded.add(url);
      } catch (_) {
        // best-effort — keep going with remaining images
      }
    }
    if (!mounted) return;
    setState(() {
      _editingUploading = false;
      _editingAttachmentUrls.addAll(uploaded);
      _editingInfo = uploaded.length == picked.length ? 'Uploaded ${uploaded.length} image${uploaded.length == 1 ? '' : 's'}.' : 'Uploaded ${uploaded.length}/${picked.length} image(s).';
    });
  }

  /// Mirrors `onSaveHomeworkEdit(e)` — calls `updateTeacherHomework` and shows
  /// "✅ Homework updated and resent to all students." on success.
  Future<void> _saveEdit() async {
    final id = _editingHwId;
    if (id == null) return;
    if (_editingTitleCtrl.text.trim().isEmpty) {
      setState(() {
        _editingTitleError = true;
        _validationPulse++;
      });
      _showField(_editingHomeworkTitleKey);
      return;
    }
    if (_editingUploading) {
      setState(() => _editingInfo = 'Please wait for image upload to finish before saving.');
      return;
    }
    setState(() {
      _editingSaving = true;
      _editingInfo = null;
    });
    final subject = ref.read(teacherProfileProvider).value?['subject']?.toString() ?? 'General';
    final lessons = ref.read(teacherLessonsProvider).value ?? const <Map<String, dynamic>>[];
    final lessonTitles = _editingLessonIds
        .map((lid) => lessons.firstWhere((l) => l['id']?.toString() == lid, orElse: () => const {})['title']?.toString() ?? '')
        .where((t) => t.isNotEmpty)
        .toList();
    try {
      await ref.read(teacherApiServiceProvider).updateHomework(
            id,
            title: _editingTitleCtrl.text.trim(),
            subject: subject,
            note: _editingNoteCtrl.text.trim().isEmpty ? null : _editingNoteCtrl.text.trim(),
            gradingGuidance: _editingGradingGuidanceCtrl.text.trim().isEmpty ? null : _editingGradingGuidanceCtrl.text.trim(),
            attachmentUrls: _editingAttachmentUrls,
            startAt: _editingStartAt?.toIso8601String(),
            dueAt: _editingDueAt?.toIso8601String(),
            className: widget.targetClass == 'all' ? null : widget.targetClass,
            lessonIds: _editingLessonIds,
            lessonTitles: lessonTitles,
          );
      ref.invalidate(teacherHomeworkProvider);
      _cancelEdit();
      setState(() => _info = '✅ Homework updated and resent to all students.');
    } catch (e) {
      setState(() => _editingInfo = e.toString().replaceFirst('Exception: ', ''));
    } finally {
      if (mounted) setState(() => _editingSaving = false);
    }
  }

  /// Deletes a whole assignment group (backend removes every student's copy).
  /// The website has no delete option for homework — this is a mobile-only
  /// addition on top of the backend's new `DELETE /teacher/homework/:id`.
  Future<void> _deleteHomework(String id) async {
    final confirmed = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: const Text('Delete homework?'),
        content: const Text('This removes it for every student it was assigned to. This cannot be undone.'),
        actions: [
          TextButton(onPressed: () => Navigator.pop(ctx, false), child: const Text('Cancel')),
          TextButton(onPressed: () => Navigator.pop(ctx, true), child: const Text('Delete', style: TextStyle(color: AppColors.danger))),
        ],
      ),
    );
    if (confirmed != true) return;
    try {
      await ref.read(teacherApiServiceProvider).deleteHomework(id);
      if (_editingHwId == id) _cancelEdit();
      ref.invalidate(teacherHomeworkProvider);
    } catch (e) {
      if (!mounted) return;
      setState(() => _info = e.toString().replaceFirst('Exception: ', ''));
    }
  }

  @override
  Widget build(BuildContext context) {
    final subject = ref.watch(teacherProfileProvider).value?['subject']?.toString() ?? '';
    final lessons = ref.watch(teacherLessonsProvider).value ?? const <Map<String, dynamic>>[];
    final homeworkAsync = ref.watch(teacherHomeworkProvider);
    // Backend returns one row per student; collapse to one card per assignment
    // group, same as web's `loadHomeworkHistory()` — this feeds both "View
    // History" (full list) and "Recently assigned" (active-only, below).
    final classScoped = _dedupeAssignments(
      (homeworkAsync.value ?? const <Map<String, dynamic>>[])
          .where((h) => widget.targetClass == 'all' || _sameClass(h['className'] ?? h['class_name'], widget.targetClass))
          .toList(),
    );
    // "Recently assigned" only shows still-active assignments (due date not yet
    // passed, or no due date), newest first — mirrors web's `activeAssignments`.
    final recent = classScoped.where(_isAssignmentActive).toList()
      ..sort((a, b) {
        final aCreated = _parseDate(a['createdAt'] ?? a['created_at']) ?? DateTime(0);
        final bCreated = _parseDate(b['createdAt'] ?? b['created_at']) ?? DateTime(0);
        return bCreated.compareTo(aCreated);
      });
    final recentTop2 = recent.take(2).toList();
    final needsClass = widget.targetClass == 'all' || widget.classError != null;
    final needsTitle = _titleCtrl.text.trim().isEmpty;
    final nextStep = needsClass
        ? (widget.targetClass == 'all' ? 'Select a class' : 'Review the selected class')
        : needsTitle
            ? 'Enter a homework title'
            : _startError != null
                ? 'Correct the start date'
                : _dueError != null
                    ? 'Correct the due date'
                    : switch (_guideStep) {
                        _HomeworkGuideStep.instructions => 'Add instructions (optional)',
                        _HomeworkGuideStep.resources => 'Review resources and marking (optional)',
                        _HomeworkGuideStep.schedule => 'Set a schedule (optional)',
                        _HomeworkGuideStep.assign => 'Review and assign',
                      };
    final canSkip = !needsClass && !needsTitle && _startError == null && _dueError == null && _guideStep != _HomeworkGuideStep.assign;
    void showNextStep() {
      if (needsClass) {
        widget.onShowClass(null);
      } else if (needsTitle) {
        _showField(_titleKey);
      } else if (_startError != null) {
        _showField(_startKey);
      } else if (_dueError != null) {
        _showField(_dueKey);
      } else {
        _showField(switch (_guideStep) {
          _HomeworkGuideStep.instructions => _instructionsKey,
          _HomeworkGuideStep.resources => _resourcesKey,
          _HomeworkGuideStep.schedule => _scheduleKey,
          _HomeworkGuideStep.assign => _assignKey,
        });
      }
    }

    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        _SectionCard(
          title: 'Assign Homework',
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              Text.rich(
                TextSpan(
                  text: 'Create a task for ',
                  style: TextStyle(fontSize: 13, color: AppColors.of(context).muted),
                  children: [
                    TextSpan(
                      text: widget.targetClass == 'all' ? 'your selected class' : widget.targetClass,
                      style: TextStyle(fontWeight: FontWeight.w700, color: AppColors.of(context).text),
                    ),
                    const TextSpan(text: '.'),
                  ],
                ),
              ),
              Wrap(
                spacing: 4,
                children: [
                  TextButton.icon(
                    onPressed: () {
                      final recentContext = _recentKey.currentContext;
                      if (recentContext != null) {
                        Scrollable.ensureVisible(recentContext, alignment: 0.05, duration: guidedScrollDuration(recentContext, duration: const Duration(milliseconds: 400)), curve: Curves.easeInOut);
                      }
                    },
                    icon: const Icon(Icons.assignment_outlined, size: 16),
                    label: const Text('Recent', style: TextStyle(fontSize: 12)),
                    style: TextButton.styleFrom(padding: const EdgeInsets.symmetric(horizontal: 6)),
                  ),
                  TextButton.icon(
                    onPressed: () => ref.invalidate(teacherHomeworkProvider),
                    icon: const Icon(Icons.refresh_rounded, size: 16),
                    label: const Text('Refresh', style: TextStyle(fontSize: 12)),
                    style: TextButton.styleFrom(padding: const EdgeInsets.symmetric(horizontal: 6)),
                  ),
                  TextButton.icon(
                    onPressed: () => showModalBottomSheet(
                      context: context,
                      isScrollControlled: true,
                      backgroundColor: Colors.transparent,
                      builder: (_) => _HistoryCalendarSheet(history: classScoped),
                    ),
                    icon: const Icon(Icons.event_note_rounded, size: 16),
                    label: const Text('View History', style: TextStyle(fontSize: 12)),
                    style: TextButton.styleFrom(padding: const EdgeInsets.symmetric(horizontal: 6)),
                  ),
                ],
              ),
              Container(
                padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 8),
                decoration: BoxDecoration(
                  color: AppColors.of(context).brandSoft,
                  borderRadius: BorderRadius.circular(10),
                ),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text('Next: $nextStep', style: TextStyle(fontSize: 12, fontWeight: FontWeight.w700, color: AppColors.of(context).text)),
                    Wrap(
                      spacing: 8,
                      children: [
                        TextButton(onPressed: showNextStep, child: const Text('Show me')),
                        if (canSkip)
                          TextButton(
                            onPressed: () => setState(() {
                              _guideStep = _HomeworkGuideStep.values[_guideStep.index + 1];
                            }),
                            child: const Text('Skip optional step'),
                          ),
                      ],
                    ),
                  ],
                ),
              ),
              const SizedBox(height: 14),
              const _FormStep(number: '1', title: 'Homework details', subtitle: 'What should students do?'),
              const SizedBox(height: 10),
              GuidedHighlight(
                key: _titleKey,
                active: widget.isActive && !needsClass && needsTitle,
                pulseVersion: _validationPulse,
                child: TextField(
                  controller: _titleCtrl,
                  onChanged: (_) => setState(() {
                    _titleError = null;
                  }),
                  decoration: InputDecoration(
                    labelText: 'Homework title',
                    hintText: 'Homework title (e.g. Unit 5 – Photosynthesis)',
                    errorText: _titleError,
                  ),
                ),
              ),
              const SizedBox(height: 10),
              InputDecorator(
                decoration: InputDecoration(
                  labelText: 'Subject',
                  filled: true,
                  fillColor: AppColors.of(context).background,
                ),
                child: Text(subject.isEmpty ? 'Not set' : subject),
              ),
              const SizedBox(height: 10),
              GuidedHighlight(
                key: _instructionsKey,
                active: widget.isActive && !needsClass && !needsTitle && _startError == null && _dueError == null && _guideStep == _HomeworkGuideStep.instructions,
                child: TextField(
                  controller: _noteCtrl,
                  maxLines: 4,
                  onChanged: (value) {
                    if (value.trim().isNotEmpty && _guideStep == _HomeworkGuideStep.instructions) {
                      setState(() => _guideStep = _HomeworkGuideStep.resources);
                    }
                  },
                  decoration: const InputDecoration(
                    labelText: 'Instructions / question for students',
                    hintText: 'Describe the task or paste the question',
                    helperText: 'Optional. Students can see these instructions.',
                    alignLabelWithHint: true,
                  ),
                ),
              ),
              const SizedBox(height: 18),
              GuidedHighlight(
                key: _resourcesKey,
                active: widget.isActive && !needsClass && !needsTitle && _startError == null && _dueError == null && _guideStep == _HomeworkGuideStep.resources,
                child: const _FormStep(number: '2', title: 'Resources & marking', subtitle: 'Optional: link units, add images or customize AI guidance.'),
              ),
              const SizedBox(height: 10),
              _LessonPicker(
                lessons: lessons,
                selectedIds: _lessonIds,
                expanded: _showLessonPicker,
                classSelected: widget.targetClass != 'all',
                targetClass: widget.targetClass,
                onToggle: () => setState(() {
                  _showLessonPicker = !_showLessonPicker;
                  if (_guideStep == _HomeworkGuideStep.resources) _guideStep = _HomeworkGuideStep.schedule;
                }),
                onChanged: (ids) => setState(() {
                  _lessonIds
                    ..clear()
                    ..addAll(ids);
                }),
              ),
              const SizedBox(height: 10),
              ExpansionTile(
                initiallyExpanded: false,
                onExpansionChanged: (expanded) {
                  if (expanded && _guideStep == _HomeworkGuideStep.resources) {
                    setState(() => _guideStep = _HomeworkGuideStep.schedule);
                  }
                },
                tilePadding: const EdgeInsets.symmetric(horizontal: 12),
                childrenPadding: const EdgeInsets.fromLTRB(12, 0, 12, 12),
                backgroundColor: AppColors.of(context).card,
                collapsedBackgroundColor: AppColors.of(context).card,
                shape: RoundedRectangleBorder(
                  side: BorderSide(color: AppColors.of(context).line),
                  borderRadius: BorderRadius.circular(12),
                ),
                collapsedShape: RoundedRectangleBorder(
                  side: BorderSide(color: AppColors.of(context).line),
                  borderRadius: BorderRadius.circular(12),
                ),
                title: Text(
                  'AI marking guidance',
                  style: TextStyle(
                    fontSize: 13,
                    fontWeight: FontWeight.w700,
                    color: AppColors.of(context).text,
                  ),
                ),
                subtitle: Text(
                  'Teacher-only · default rubric always applies',
                  style: TextStyle(fontSize: 11, color: AppColors.of(context).muted),
                ),
                children: [
                  Align(
                    alignment: Alignment.centerLeft,
                    child: Padding(
                      padding: const EdgeInsets.only(bottom: 8),
                      child: Text(
                        'Customize with textbook points, expected answers, or partial-credit rules. Students never see this.',
                        style: TextStyle(
                          fontSize: 11,
                          height: 1.4,
                          color: AppColors.of(context).muted,
                        ),
                      ),
                    ),
                  ),
                  TextField(
                    controller: _gradingGuidanceCtrl,
                    maxLines: 3,
                    maxLength: 4000,
                    decoration: const InputDecoration(
                      labelText: 'Private marking guidance',
                      hintText: 'Add unit-specific key points, expected answers, or partial-credit rules',
                      alignLabelWithHint: true,
                    ),
                  ),
                ],
              ),
              const SizedBox(height: 10),
              OutlinedButton.icon(
                onPressed: _uploading ? null : () {
                  if (_guideStep == _HomeworkGuideStep.resources) setState(() => _guideStep = _HomeworkGuideStep.schedule);
                  _pickImages();
                },
                icon: const Icon(Icons.attach_file_rounded, size: 18),
                label: Text(_uploading ? 'Uploading...' : 'Add images'),
              ),
              if (_attachmentUrls.isNotEmpty) ...[
                const SizedBox(height: 8),
                Wrap(
                  spacing: 8,
                  runSpacing: 8,
                  children: [
                    for (final url in _attachmentUrls)
                      Stack(
                        clipBehavior: Clip.none,
                        children: [
                          ClipRRect(
                            borderRadius: BorderRadius.circular(6),
                            child: Image.network(
                              url,
                              width: 56,
                              height: 56,
                              fit: BoxFit.cover,
                              errorBuilder: (_, _, _) => Container(width: 56, height: 56, color: AppColors.of(context).background),
                            ),
                          ),
                          Positioned(
                            top: -6,
                            right: -6,
                            child: GestureDetector(
                              onTap: () => setState(() => _attachmentUrls.remove(url)),
                              child: Container(
                                width: 18,
                                height: 18,
                                decoration: const BoxDecoration(color: AppColors.danger, shape: BoxShape.circle),
                                alignment: Alignment.center,
                                child: const Icon(Icons.close_rounded, size: 12, color: Colors.white),
                              ),
                            ),
                          ),
                        ],
                      ),
                  ],
                ),
              ],
              const SizedBox(height: 18),
              GuidedHighlight(
                key: _scheduleKey,
                active: widget.isActive && !needsClass && !needsTitle && _startError == null && _dueError == null && _guideStep == _HomeworkGuideStep.schedule,
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.stretch,
                  children: [
                    const _FormStep(number: '3', title: 'Schedule', subtitle: 'Optional: choose when the task starts and is due.'),
                    const SizedBox(height: 10),
                    Row(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Expanded(
                          child: GuidedHighlight(
                            key: _startKey,
                            active: widget.isActive && !needsClass && !needsTitle && _startError != null,
                            pulseVersion: _validationPulse,
                            child: _DateTimeField(
                              label: 'START DATE & TIME',
                              value: _startAt,
                              onChanged: (v) => setState(() {
                                _startAt = v;
                                _startError = null;
                                _dueError = null;
                                _guideStep = _HomeworkGuideStep.assign;
                              }),
                            ),
                          ),
                        ),
                        const SizedBox(width: 10),
                        Expanded(
                          child: GuidedHighlight(
                            key: _dueKey,
                            active: widget.isActive && !needsClass && !needsTitle && _startError == null && _dueError != null,
                            pulseVersion: _validationPulse,
                            child: _DateTimeField(
                              label: 'END / DUE DATE & TIME',
                              value: _dueAt,
                              onChanged: (v) => setState(() {
                                _dueAt = v;
                                _dueError = null;
                                _guideStep = _HomeworkGuideStep.assign;
                              }),
                            ),
                          ),
                        ),
                      ],
                    ),
                    const SizedBox(height: 6),
                    Text(
                      'Leave both dates blank to start when assigned and set the due time 24 hours later.',
                      style: TextStyle(fontSize: 12, color: AppColors.of(context).muted),
                    ),
                    if (_startError != null || _dueError != null)
                      Padding(
                        padding: const EdgeInsets.only(top: 6),
                        child: Semantics(
                          liveRegion: true,
                          child: Text(_startError ?? _dueError!, style: TextStyle(fontSize: 12, color: AppColors.readableAccent(AppColors.danger, dark: AppColors.of(context).isDark))),
                        ),
                      ),
                  ],
                ),
              ),
              const SizedBox(height: 12),
              GuidedHighlight(
                key: _assignKey,
                active: widget.isActive && !needsClass && !needsTitle && _startError == null && _dueError == null && _guideStep == _HomeworkGuideStep.assign && !_assigning,
                child: SizedBox(
                  width: double.infinity,
                  child: ElevatedButton(
                    onPressed: (_assigning || _uploading) ? null : _submit,
                    child: Text(_assigning
                        ? 'Assigning...'
                        : _uploading
                            ? 'Uploading image...'
                            : widget.targetClass == 'all'
                                ? 'Select a class first'
                                : '✅ Assign to ${widget.targetClass}'),
                  ),
                ),
              ),
              if (_info != null && !_info!.startsWith('✅')) ...[
                const SizedBox(height: 8),
                Text(_info!, style: TextStyle(fontSize: 12, color: AppColors.readableAccent(AppColors.danger, dark: AppColors.of(context).isDark))),
              ],
            ],
          ),
        ),
        KeyedSubtree(
          key: _recentKey,
          child: _SectionCard(
            title: 'Recently assigned',
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                if (_info != null && _info!.startsWith('✅')) ...[
                  Text(_info!, style: TextStyle(fontSize: 12, fontWeight: FontWeight.w600, color: AppColors.readableAccent(AppColors.ok, dark: AppColors.of(context).isDark))),
                  const SizedBox(height: 6),
                ],
                Text('Active homework for ${widget.targetClass == 'all' ? 'all classes' : widget.targetClass}. View History includes past assignments.', style: TextStyle(fontSize: 12, color: AppColors.of(context).muted)),
                if (homeworkAsync.hasError) ...[
                  const SizedBox(height: 8),
                  ErrorInline(message: 'Could not load homework: ${homeworkAsync.error.toString().replaceFirst('Exception: ', '')}'),
                  Align(
                    alignment: Alignment.centerLeft,
                    child: TextButton.icon(
                      onPressed: () => ref.invalidate(teacherHomeworkProvider),
                      icon: const Icon(Icons.refresh_rounded, size: 16),
                      label: const Text('Retry'),
                    ),
                  ),
                ],
                if (recentTop2.isNotEmpty) ...[
                  for (final h in recentTop2)
                    _HomeworkTile(
                      homework: h,
                      onEdit: () => _startEdit(h),
                      onDelete: () => _deleteHomework(h['id']?.toString() ?? ''),
                    ),
                ] else if (homeworkAsync.isLoading && !homeworkAsync.hasValue) ...[
                  const SizedBox(height: 8),
                  const SkeletonBox(height: 56),
                ] else if (!homeworkAsync.hasError) ...[
                  const SizedBox(height: 8),
                  Text('No active homework yet.', style: TextStyle(fontSize: 12, color: AppColors.of(context).muted)),
                ],
                if (_editingHwId != null) ...[
                  const SizedBox(height: 14),
                  Container(
                    padding: const EdgeInsets.all(12),
                    decoration: BoxDecoration(
                      color: AppColors.of(context).brandSoft,
                      border: Border.all(color: AppColors.brand, width: 2),
                      borderRadius: BorderRadius.circular(10),
                    ),
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.stretch,
                      children: [
                        const Text('Edit Homework', style: TextStyle(fontSize: 14, fontWeight: FontWeight.w800)),
                        const SizedBox(height: 10),
                        GuidedHighlight(
                          key: _editingHomeworkTitleKey,
                          active: widget.isActive && _editingTitleError,
                          pulseVersion: _validationPulse,
                          child: TextField(
                            controller: _editingTitleCtrl,
                            onChanged: (_) => setState(() => _editingTitleError = false),
                            decoration: InputDecoration(hintText: 'Homework title', errorText: _editingTitleError ? 'Enter a homework title.' : null),
                          ),
                        ),
                        const SizedBox(height: 8),
                        IgnorePointer(
                          child: TextField(
                            controller: TextEditingController(text: subject),
                            decoration: InputDecoration(hintText: 'Subject', filled: true, fillColor: AppColors.of(context).card),
                          ),
                        ),
                        const SizedBox(height: 8),
                        _LessonPicker(
                          lessons: lessons,
                          selectedIds: _editingLessonIds,
                          expanded: _editingShowLessonPicker,
                          classSelected: widget.targetClass != 'all',
                          targetClass: widget.targetClass,
                          onToggle: () => setState(() => _editingShowLessonPicker = !_editingShowLessonPicker),
                          onChanged: (ids) => setState(() {
                            _editingLessonIds
                              ..clear()
                              ..addAll(ids);
                          }),
                        ),
                        const SizedBox(height: 8),
                        TextField(
                          controller: _editingNoteCtrl,
                          maxLines: 4,
                          decoration: const InputDecoration(
                            labelText: 'Instructions / question for students',
                            hintText: 'Describe the task or paste the question',
                            helperText: 'Students can see these instructions.',
                            alignLabelWithHint: true,
                          ),
                        ),
                        const SizedBox(height: 8),
                        ExpansionTile(
                          initiallyExpanded: false,
                          tilePadding: const EdgeInsets.symmetric(horizontal: 12),
                          childrenPadding: const EdgeInsets.fromLTRB(12, 0, 12, 12),
                          backgroundColor: AppColors.of(context).card,
                          collapsedBackgroundColor: AppColors.of(context).card,
                          shape: RoundedRectangleBorder(
                            side: BorderSide(color: AppColors.of(context).line),
                            borderRadius: BorderRadius.circular(12),
                          ),
                          collapsedShape: RoundedRectangleBorder(
                            side: BorderSide(color: AppColors.of(context).line),
                            borderRadius: BorderRadius.circular(12),
                          ),
                          title: Text(
                            'AI marking guidance',
                            style: TextStyle(
                              fontSize: 13,
                              fontWeight: FontWeight.w700,
                              color: AppColors.of(context).text,
                            ),
                          ),
                          subtitle: Text(
                            'Teacher-only · default rubric always applies',
                            style: TextStyle(
                              fontSize: 11,
                              color: AppColors.of(context).muted,
                            ),
                          ),
                          children: [
                            Align(
                              alignment: Alignment.centerLeft,
                              child: Padding(
                                padding: const EdgeInsets.only(bottom: 8),
                                child: Text(
                                  'Customize with textbook points, expected answers, or partial-credit rules. Students never see this.',
                                  style: TextStyle(
                                    fontSize: 11,
                                    height: 1.4,
                                    color: AppColors.of(context).muted,
                                  ),
                                ),
                              ),
                            ),
                            TextField(
                              controller: _editingGradingGuidanceCtrl,
                              maxLines: 3,
                              maxLength: 4000,
                              decoration: const InputDecoration(
                                labelText: 'Private marking guidance',
                                hintText: 'Add unit-specific key points, expected answers, or partial-credit rules',
                                alignLabelWithHint: true,
                              ),
                            ),
                          ],
                        ),
                        const SizedBox(height: 10),
                        OutlinedButton.icon(
                          onPressed: _editingUploading ? null : _pickEditImages,
                          icon: const Icon(Icons.attach_file_rounded, size: 18),
                          label: Text(_editingUploading ? 'Uploading...' : 'Add / Replace Images'),
                        ),
                        if (_editingAttachmentUrls.isNotEmpty) ...[
                          const SizedBox(height: 8),
                          Wrap(
                            spacing: 8,
                            runSpacing: 8,
                            children: [
                              for (final url in _editingAttachmentUrls)
                                Stack(
                                  clipBehavior: Clip.none,
                                  children: [
                                    ClipRRect(
                                      borderRadius: BorderRadius.circular(6),
                                      child: Image.network(
                                        url,
                                        width: 56,
                                        height: 56,
                                        fit: BoxFit.cover,
                                        errorBuilder: (_, _, _) => Container(width: 56, height: 56, color: AppColors.of(context).background),
                                      ),
                                    ),
                                    Positioned(
                                      top: -6,
                                      right: -6,
                                      child: GestureDetector(
                                        onTap: () => setState(() => _editingAttachmentUrls.remove(url)),
                                        child: Container(
                                          width: 18,
                                          height: 18,
                                          decoration: const BoxDecoration(color: AppColors.danger, shape: BoxShape.circle),
                                          alignment: Alignment.center,
                                          child: const Icon(Icons.close_rounded, size: 12, color: Colors.white),
                                        ),
                                      ),
                                    ),
                                  ],
                                ),
                            ],
                          ),
                        ],
                        const SizedBox(height: 10),
                        Row(
                          crossAxisAlignment: CrossAxisAlignment.start,
                          children: [
                            Expanded(child: _DateTimeField(label: 'START DATE & TIME', value: _editingStartAt, onChanged: (v) => setState(() => _editingStartAt = v))),
                            const SizedBox(width: 10),
                            Expanded(child: _DateTimeField(label: 'END / DUE DATE & TIME', value: _editingDueAt, onChanged: (v) => setState(() => _editingDueAt = v))),
                          ],
                        ),
                        const SizedBox(height: 12),
                        Row(
                          children: [
                            Expanded(
                              child: OutlinedButton(
                                onPressed: (_editingSaving || _editingUploading) ? null : _cancelEdit,
                                child: const Text('Cancel'),
                              ),
                            ),
                            const SizedBox(width: 10),
                            Expanded(
                              flex: 2,
                              child: ElevatedButton(
                                onPressed: (_editingSaving || _editingUploading) ? null : _saveEdit,
                                child: Text(_editingSaving ? 'Saving...' : 'Update & Resend to All Students'),
                              ),
                            ),
                          ],
                        ),
                        if (_editingInfo != null) ...[
                          const SizedBox(height: 8),
                          Text(_editingInfo!, style: TextStyle(fontSize: 12, color: AppColors.readableAccent(_editingInfo!.startsWith('✅') ? AppColors.ok : AppColors.danger, dark: AppColors.of(context).isDark))),
                        ],
                      ],
                    ),
                  ),
                ],
              ],
            ),
          ),
        ),
      ],
    );
  }
}

class _FormStep extends StatelessWidget {
  final String number;
  final String title;
  final String subtitle;

  const _FormStep({required this.number, required this.title, required this.subtitle});

  @override
  Widget build(BuildContext context) {
    final colors = AppColors.of(context);
    return Row(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Container(
          width: 28,
          height: 28,
          alignment: Alignment.center,
          decoration: BoxDecoration(color: colors.brandSoft, borderRadius: BorderRadius.circular(9)),
          child: Text(number, style: TextStyle(color: colors.accent, fontWeight: FontWeight.w800)),
        ),
        const SizedBox(width: 10),
        Expanded(
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Text(title, style: TextStyle(fontSize: 14, fontWeight: FontWeight.w700, color: colors.text)),
              Text(subtitle, style: TextStyle(fontSize: 12, color: colors.muted)),
            ],
          ),
        ),
      ],
    );
  }
}

class _HomeworkTile extends StatelessWidget {
  final Map<String, dynamic> homework;
  final VoidCallback onEdit;
  final VoidCallback onDelete;

  const _HomeworkTile({required this.homework, required this.onEdit, required this.onDelete});

  @override
  Widget build(BuildContext context) {
    final title = homework['title']?.toString() ?? '';
    final subject = homework['subject']?.toString() ?? '';
    return Container(
      margin: const EdgeInsets.only(top: 8),
      padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 4),
      decoration: BoxDecoration(color: AppColors.of(context).background, borderRadius: BorderRadius.circular(8)),
      child: Row(
        children: [
          Expanded(
            child: Text('$subject: $title', style: const TextStyle(fontSize: 13, fontWeight: FontWeight.w600)),
          ),
          IconButton(
            icon: Icon(Icons.edit_outlined, color: AppColors.of(context).accent, size: 20),
            tooltip: 'Edit',
            onPressed: onEdit,
          ),
          IconButton(
            icon: const Icon(Icons.delete_outline_rounded, color: AppColors.danger, size: 20),
            tooltip: 'Delete',
            onPressed: onDelete,
          ),
        ],
      ),
    );
  }
}

/// Mirrors the website's chapter/lesson picker (`td-lesson-picker-btn` /
/// `td-lesson-picker-dropdown` / `td-lesson-tag` in `TeacherDashboard.jsx`) —
/// a toggle button that reveals checkboxes for "All units / General" plus
/// each available lesson, with selected lessons shown as removable chips.
class _LessonPicker extends StatelessWidget {
  final List<Map<String, dynamic>> lessons;
  final List<String> selectedIds;
  final bool expanded;
  final bool classSelected;
  final String targetClass;
  final VoidCallback onToggle;
  final ValueChanged<List<String>> onChanged;

  const _LessonPicker({
    required this.lessons,
    required this.selectedIds,
    required this.expanded,
    required this.classSelected,
    required this.targetClass,
    required this.onToggle,
    required this.onChanged,
  });

  @override
  Widget build(BuildContext context) {
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        InkWell(
          borderRadius: BorderRadius.circular(8),
          onTap: onToggle,
          child: Container(
            padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 12),
            decoration: BoxDecoration(
              border: Border.all(color: selectedIds.isNotEmpty ? AppColors.brand : AppColors.of(context).line),
              borderRadius: BorderRadius.circular(8),
            ),
            child: Row(
              children: [
                Icon(Icons.menu_book_outlined, size: 16, color: AppColors.of(context).muted),
                const SizedBox(width: 8),
                Expanded(
                  child: Text(
                    selectedIds.isNotEmpty ? '${selectedIds.length} unit${selectedIds.length > 1 ? 's' : ''} selected' : 'Select units (optional)',
                    style: const TextStyle(fontSize: 13, fontWeight: FontWeight.w600),
                  ),
                ),
                AnimatedRotation(
                  turns: expanded ? 0.5 : 0,
                  duration: const Duration(milliseconds: 150),
                  child: Icon(Icons.keyboard_arrow_down_rounded, size: 18, color: AppColors.of(context).muted),
                ),
              ],
            ),
          ),
        ),
        if (expanded)
          Container(
            width: double.infinity,
            margin: const EdgeInsets.only(top: 6),
            constraints: const BoxConstraints(maxHeight: 220),
            decoration: BoxDecoration(border: Border.all(color: AppColors.of(context).line), borderRadius: BorderRadius.circular(8)),
            child: !classSelected
                ? Padding(
                    padding: const EdgeInsets.all(12),
                    child: Text('Select a class to see units, or no units uploaded yet.', style: TextStyle(fontSize: 12, color: AppColors.of(context).muted)),
                  )
                : lessons.isEmpty
                    ? Padding(
                        padding: const EdgeInsets.all(12),
                        child: Text('No units uploaded for this subject in $targetClass yet. Upload lessons from the school portal first.', style: TextStyle(fontSize: 12, color: AppColors.of(context).muted)),
                      )
                    : ListView(
                        shrinkWrap: true,
                        children: [
                          CheckboxListTile(
                            dense: true,
                            controlAffinity: ListTileControlAffinity.leading,
                            value: selectedIds.isEmpty,
                            onChanged: (_) => onChanged(const []),
                            title: const Text('All units / General', style: TextStyle(fontSize: 13, fontWeight: FontWeight.w600)),
                          ),
                          for (var i = 0; i < lessons.length; i++)
                            CheckboxListTile(
                              dense: true,
                              controlAffinity: ListTileControlAffinity.leading,
                              value: selectedIds.contains(lessons[i]['id']?.toString()),
                              onChanged: (checked) {
                                final id = lessons[i]['id']?.toString() ?? '';
                                final next = List<String>.from(selectedIds);
                                if (checked == true) {
                                  next.add(id);
                                } else {
                                  next.remove(id);
                                }
                                onChanged(next);
                              },
                              title: Text('${i + 1}. ${lessons[i]['title'] ?? ''}', style: const TextStyle(fontSize: 13)),
                            ),
                        ],
                      ),
          ),
        if (selectedIds.isNotEmpty) ...[
          const SizedBox(height: 8),
          Wrap(
            spacing: 6,
            runSpacing: 6,
            children: [
              for (final id in selectedIds)
                if (lessons.any((l) => l['id']?.toString() == id))
                  Chip(
                    label: Text('📖 ${lessons.firstWhere((l) => l['id']?.toString() == id)['title'] ?? ''}', style: const TextStyle(fontSize: 11)),
                    onDeleted: () => onChanged(selectedIds.where((x) => x != id).toList()),
                    visualDensity: VisualDensity.compact,
                    materialTapTargetSize: MaterialTapTargetSize.shrinkWrap,
                  ),
            ],
          ),
        ],
      ],
    );
  }
}

/// Mirrors the website's "View History" dropdown exactly (the calendar +
/// history list block in `TeacherDashboard.jsx`) as a mobile bottom sheet:
/// month calendar highlighting days with homework, tap a day to filter the
/// list below, each row expandable to show instructions + attachments.
class _HistoryCalendarSheet extends StatefulWidget {
  final List<Map<String, dynamic>> history;

  const _HistoryCalendarSheet({required this.history});

  @override
  State<_HistoryCalendarSheet> createState() => _HistoryCalendarSheetState();
}

class _HistoryCalendarSheetState extends State<_HistoryCalendarSheet> {
  late DateTime _calMonth = DateTime(DateTime.now().year, DateTime.now().month);
  String? _filterDate;
  final Set<int> _expanded = {};

  @override
  Widget build(BuildContext context) {
    final dateStatusMap = <String, int>{};
    for (final h in widget.history) {
      final key = _dateKey(h);
      if (key.isEmpty) continue;
      dateStatusMap[key] = (dateStatusMap[key] ?? 0) + 1;
    }

    final firstDay = DateTime(_calMonth.year, _calMonth.month, 1);
    final startOffset = (firstDay.weekday - 1) % 7; // Monday-first, mirrors web
    final daysInMonth = DateTime(_calMonth.year, _calMonth.month + 1, 0).day;
    final monthLabel = DateFormat('MMMM yyyy').format(firstDay);

    final visibleBase = widget.history.where((h) => _filterDate == null || _dateKey(h) == _filterDate).toList()
      ..sort((a, b) => (_historyLabel(b) ?? DateTime(0)).compareTo(_historyLabel(a) ?? DateTime(0)));
    final visible = _filterDate != null ? visibleBase : visibleBase.take(2).toList();

    return DraggableScrollableSheet(
      initialChildSize: 0.75,
      minChildSize: 0.4,
      maxChildSize: 0.92,
      expand: false,
      builder: (context, scrollController) {
        return Container(
          decoration: BoxDecoration(color: AppColors.of(context).card, borderRadius: BorderRadius.vertical(top: Radius.circular(20))),
          child: ListView(
            controller: scrollController,
            padding: const EdgeInsets.fromLTRB(16, 12, 16, 24),
            children: [
              Row(
                mainAxisAlignment: MainAxisAlignment.spaceBetween,
                children: [
                  const Expanded(child: Text('Assigned Homework History', style: TextStyle(fontSize: 15, fontWeight: FontWeight.w700))),
                  IconButton(icon: const Icon(Icons.close_rounded), onPressed: () => Navigator.of(context).pop()),
                ],
              ),
              Row(
                mainAxisAlignment: MainAxisAlignment.spaceBetween,
                children: [
                  IconButton(
                    icon: const Icon(Icons.chevron_left_rounded),
                    onPressed: () => setState(() => _calMonth = DateTime(_calMonth.year, _calMonth.month - 1)),
                  ),
                  Text(monthLabel, style: const TextStyle(fontSize: 13, fontWeight: FontWeight.w700)),
                  IconButton(
                    icon: const Icon(Icons.chevron_right_rounded),
                    onPressed: () => setState(() => _calMonth = DateTime(_calMonth.year, _calMonth.month + 1)),
                  ),
                ],
              ),
              Row(
                children: [
                  for (final l in const ['M', 'T', 'W', 'T', 'F', 'S', 'S'])
                    Expanded(child: Center(child: Text(l, style: TextStyle(fontSize: 10, fontWeight: FontWeight.w700, color: AppColors.of(context).muted)))),
                ],
              ),
              GridView.count(
                crossAxisCount: 7,
                shrinkWrap: true,
                physics: const NeverScrollableScrollPhysics(),
                children: [
                  for (var i = 0; i < startOffset; i++) const SizedBox.shrink(),
                  for (var day = 1; day <= daysInMonth; day++) _buildDayCell(day, dateStatusMap),
                ],
              ),
              if (_filterDate != null) ...[
                const SizedBox(height: 8),
                Row(
                  children: [
                    Text('Selected: ${DateFormat('d MMM yyyy').format(DateTime.parse(_filterDate!))}', style: const TextStyle(fontSize: 12)),
                    const SizedBox(width: 8),
                    TextButton(onPressed: () => setState(() => _filterDate = null), child: const Text('Clear')),
                  ],
                ),
              ],
              const Divider(height: 24),
              if (widget.history.isEmpty)
                Text('No homework assigned yet.', style: TextStyle(fontSize: 13, color: AppColors.of(context).muted))
              else if (visible.isEmpty)
                Text(
                  _filterDate != null ? 'No homework found for the selected date.' : 'No homework assigned yet.',
                  style: TextStyle(fontSize: 13, color: AppColors.of(context).muted),
                )
              else
                for (var i = 0; i < visible.length; i++) _buildHistoryRow(visible[i], i),
            ],
          ),
        );
      },
    );
  }

  Widget _buildDayCell(int day, Map<String, int> dateStatusMap) {
    final iso = DateFormat('yyyy-MM-dd').format(DateTime(_calMonth.year, _calMonth.month, day));
    final hasHomework = dateStatusMap.containsKey(iso);
    final isSelected = _filterDate == iso;
    var bg = Colors.transparent;
    var fg = AppColors.of(context).text;
    if (hasHomework) {
      bg = isSelected ? const Color(0xFF15803D) : const Color(0xFFDCFCE7);
      fg = isSelected ? Colors.white : const Color(0xFF15803D);
    } else if (isSelected) {
      bg = AppColors.brand;
      fg = Colors.white;
    }
    return Padding(
      padding: const EdgeInsets.all(2),
      child: InkWell(
        borderRadius: BorderRadius.circular(6),
        onTap: () => setState(() => _filterDate = isSelected ? null : iso),
        child: Container(
          decoration: BoxDecoration(color: bg, borderRadius: BorderRadius.circular(6)),
          alignment: Alignment.center,
          child: Text('$day', style: TextStyle(fontSize: 12, fontWeight: FontWeight.w700, color: fg)),
        ),
      ),
    );
  }

  Widget _buildHistoryRow(Map<String, dynamic> h, int index) {
    final expanded = _expanded.contains(index);
    final title = h['title']?.toString() ?? '';
    final subject = h['subject']?.toString() ?? '';
    final note = h['note']?.toString() ?? '';
    final attachments = _asUrlList(h['attachmentUrls'] ?? h['attachment_urls'], h['attachmentUrl'] ?? h['attachment_url']);
    final resolvedAttachments = attachments.map(resolveAttachmentUrl).toList();
    final startAt = _parseDate(h['startAt'] ?? h['start_at']);
    final dueAt = _parseDate(h['dueAt'] ?? h['due_at']);
    final createdAt = _parseDate(h['createdAt'] ?? h['created_at']);

    return Container(
      margin: const EdgeInsets.only(bottom: 8),
      padding: const EdgeInsets.all(10),
      decoration: BoxDecoration(
        color: AppColors.of(context).background,
        borderRadius: BorderRadius.circular(8),
        border: const Border(left: BorderSide(color: AppColors.brand, width: 3)),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            children: [
              Expanded(child: Text('$subject: $title', style: const TextStyle(fontWeight: FontWeight.w700, fontSize: 13))),
              TextButton(
                onPressed: () => setState(() {
                  if (expanded) {
                    _expanded.remove(index);
                  } else {
                    _expanded.add(index);
                  }
                }),
                child: Text(expanded ? 'Hide details' : 'Show details', style: const TextStyle(fontSize: 11)),
              ),
            ],
          ),
          Text(
            startAt != null
                ? 'Start: ${DateFormat('d MMM, h:mm a').format(startAt)}${dueAt != null ? ' · Due: ${DateFormat('d MMM, h:mm a').format(dueAt)}' : ''}'
                : (dueAt != null ? 'Due: ${DateFormat('d MMM, h:mm a').format(dueAt)}' : (createdAt != null ? 'Assigned: ${DateFormat('d MMM yyyy').format(createdAt)}' : '–')),
            style: TextStyle(fontSize: 11, color: AppColors.of(context).muted),
          ),
          if (expanded) ...[
            const SizedBox(height: 8),
            if (note.isNotEmpty) ...[
              Text('Instructions', style: TextStyle(fontSize: 10, fontWeight: FontWeight.w700, color: AppColors.of(context).muted)),
              Text(note, style: const TextStyle(fontSize: 12)),
              const SizedBox(height: 6),
            ],
            if (attachments.isNotEmpty) ...[
              Text('Teacher attachments', style: TextStyle(fontSize: 10, fontWeight: FontWeight.w700, color: AppColors.of(context).muted)),
              const SizedBox(height: 4),
              Wrap(
                spacing: 6,
                runSpacing: 6,
                children: [
                  for (var i = 0; i < resolvedAttachments.length; i++)
                    Semantics(
                      button: true,
                      label: 'View attachment ${i + 1}',
                      child: InkWell(
                        onTap: () => showImageLightbox(context, resolvedAttachments, i),
                        borderRadius: BorderRadius.circular(6),
                        child: ClipRRect(
                          borderRadius: BorderRadius.circular(6),
                          child: Image.network(resolvedAttachments[i], width: 56, height: 56, fit: BoxFit.cover, errorBuilder: (_, _, _) => Container(width: 56, height: 56, color: AppColors.of(context).line, child: const Icon(Icons.broken_image_outlined))),
                        ),
                      ),
                    ),
                ],
              ),
            ],
          ],
        ],
      ),
    );
  }
}

// ── Mock Tests ────────────────────────────────────────────────────────────

bool _isTestScheduleError(String? note) =>
    note == 'Set a start time before assigning this test.' ||
    note == 'Set a valid test duration before assigning this test.' ||
    note == 'Set both an opens-at and closes-at time before assigning this test.' ||
    note == 'The closing time must be after the opening time.' ||
    note == 'The closing time must be in the future.';

DateTime? _testScheduleEnd(Map<String, dynamic> test, DateTime? start) {
  if (start == null) return null;
  final duration = num.tryParse((test['durationMinutes'] ?? test['duration_minutes'] ?? 30).toString());
  if (duration == null || !duration.isFinite || duration < 1) return null;
  return start.add(Duration(milliseconds: (duration * 60000).round()));
}

class _MockTestsPanel extends ConsumerStatefulWidget {
  final String targetClass;
  final bool isActive;
  final VoidCallback onShowClass;

  const _MockTestsPanel({required this.targetClass, required this.isActive, required this.onShowClass});

  @override
  ConsumerState<_MockTestsPanel> createState() => _MockTestsPanelState();
}

class _MockTestsPanelState extends ConsumerState<_MockTestsPanel> {
  final _titleCtrl = TextEditingController();
  final _durationCtrl = TextEditingController(text: '30');
  bool _creating = false;
  String? _note;
  String _noteArea = 'create';
  String? _createdTestId;
  String? _createdTestTitle;
  bool _showTestsList = false;
  final _testsKey = GlobalKey();
  final _questionsKey = GlobalKey();
  final _selectedTestKey = GlobalKey();
  final _testTitleKey = GlobalKey();
  final _questionTextKey = GlobalKey();
  final _optionKeys = List.generate(4, (_) => GlobalKey());
  final _editingTestTitleKey = GlobalKey();
  final _editingOptionKeys = List.generate(4, (_) => GlobalKey());
  final Map<String, GlobalKey> _scheduleKeys = {};
  int _guidePulse = 0;
  bool _testTitleError = false;
  bool _editingTestTitleError = false;
  bool _editingOptionsError = false;

  final _questionCtrl = TextEditingController();
  final List<TextEditingController> _optionCtrls = List.generate(4, (_) => TextEditingController());
  int _correctOption = 0;
  bool _addingQuestion = false;
  bool _loadingQuestions = false;
  List<Map<String, dynamic>> _questions = [];

  // ── Edit one question (mirrors web's editingQuestionId/*) ──────────────
  String? _editingQuestionId;
  final _editingQuestionCtrl = TextEditingController();
  final List<TextEditingController> _editingOptionCtrls = List.generate(4, (_) => TextEditingController());
  int _editingCorrectOption = 0;
  bool _savingQuestion = false;

  // ── Edit a test's metadata (mirrors web's editingTestId/*) ──────────────
  String? _editingTestId;
  final _editingTitleCtrl = TextEditingController();
  final _editingClassCtrl = TextEditingController();
  final _editingDurationCtrl = TextEditingController();
  bool _savingTest = false;

  // ── Per-test start time before Assign ─────────────────────────────────
  final Map<String, DateTime?> _assignStartByTestId = {};
  final Map<String, bool> _strictByTestId = {};
  String? _assigningId;
  String? _reusingId;

  @override
  void dispose() {
    _titleCtrl.dispose();
    _durationCtrl.dispose();
    _questionCtrl.dispose();
    _editingQuestionCtrl.dispose();
    _editingTitleCtrl.dispose();
    _editingClassCtrl.dispose();
    _editingDurationCtrl.dispose();
    for (final c in _optionCtrls) {
      c.dispose();
    }
    for (final c in _editingOptionCtrls) {
      c.dispose();
    }
    super.dispose();
  }

  Future<void> _createTest() async {
    if (_titleCtrl.text.trim().isEmpty) {
      setState(() {
        _noteArea = 'create';
        _note = 'Please enter a test title.';
        _testTitleError = true;
        _guidePulse++;
      });
      _scrollTo(_testTitleKey);
      return;
    }
    if (widget.targetClass == 'all') {
      setState(() {
        _noteArea = 'create';
        _note = 'Please select a class at the top of the page before creating a test.';
      });
      widget.onShowClass();
      return;
    }
    FocusScope.of(context).unfocus();
    setState(() {
      _creating = true;
      _noteArea = 'create';
      _note = null;
    });
    final subject = ref.read(teacherProfileProvider).value?['subject']?.toString() ?? 'General';
    try {
      final res = await ref.read(teacherApiServiceProvider).createTest(
            title: _titleCtrl.text.trim(),
            subject: subject,
            className: widget.targetClass,
            durationMinutes: int.tryParse(_durationCtrl.text.trim()) ?? 30,
          );
      if (!mounted) return;
      final test = res['test'] as Map?;
      final testId = test?['id']?.toString().trim() ?? '';
      if (testId.isEmpty) {
        ref.invalidate(teacherTestsProvider);
        setState(() {
          _note = 'The test may have been created, but its details are unavailable. Check your tests before retrying.';
        });
        return;
      }
      final createdTitle = test?['title']?.toString() ?? _titleCtrl.text.trim();
      setState(() {
        _createdTestId = testId;
        _createdTestTitle = createdTitle;
        _questions = [];
        _loadingQuestions = false;
        _noteArea = 'question';
        _note = 'Test "$createdTitle" created. Now add questions below.';
        _titleCtrl.clear();
      });
      ref.invalidate(teacherTestsProvider);
      if (_createdTestId != null) _scrollTo(_questionsKey);
    } catch (e) {
      if (mounted) setState(() => _note = e.toString().replaceFirst('Exception: ', ''));
    } finally {
      if (mounted) setState(() => _creating = false);
    }
  }

  void _scrollTo(GlobalKey key) {
    WidgetsBinding.instance.addPostFrameCallback((_) {
      final target = key.currentContext;
      if (!mounted || !widget.isActive || target == null) return;
      Scrollable.ensureVisible(target, alignment: 0.05, duration: guidedScrollDuration(target), curve: Curves.easeInOut);
    });
  }

  void _viewTests() {
    FocusScope.of(context).unfocus();
    setState(() => _showTestsList = true);
    WidgetsBinding.instance.addPostFrameCallback((_) {
      final target = _selectedTestKey.currentContext ?? _testsKey.currentContext;
      if (!mounted || !widget.isActive || target == null) return;
      Scrollable.ensureVisible(target, alignment: 0.05, duration: guidedScrollDuration(target), curve: Curves.easeInOut);
    });
  }

  /// Selects an existing test to add/view questions for — mirrors clicking
  /// "Add Questions" on a row in `TeacherDashboard.jsx`.
  Future<void> _selectTestForQuestions(Map<String, dynamic> test) async {
    final testId = test['id']?.toString();
    if (testId == null) return;
    setState(() {
      _createdTestId = testId;
      _createdTestTitle = test['title']?.toString() ?? 'Test';
      _noteArea = 'question';
      _note = 'Adding questions to "$_createdTestTitle"';
      _questions = [];
      _loadingQuestions = true;
    });
    FocusScope.of(context).unfocus();
    _scrollTo(_questionsKey);
    try {
      final questions = await ref.read(teacherApiServiceProvider).listTestQuestions(testId);
      if (!mounted || _createdTestId != testId) return;
      setState(() => _questions = questions);
    } catch (e) {
      if (!mounted || _createdTestId != testId) return;
      setState(() => _note = e.toString().replaceFirst('Exception: ', ''));
    } finally {
      if (mounted && _createdTestId == testId) setState(() => _loadingQuestions = false);
    }
  }

  Future<void> _addQuestion() async {
    _noteArea = 'question';
    if (_createdTestId == null) return;
    if (_questionCtrl.text.trim().isEmpty) {
      setState(() {
        _note = 'Please enter a question.';
        _guidePulse++;
      });
      _scrollTo(_questionTextKey);
      return;
    }
    final options = _optionCtrls.map((c) => c.text.trim()).where((t) => t.isNotEmpty).toList();
    if (options.length < 2) {
      setState(() {
        _note = 'Add at least 2 non-empty options.';
        _guidePulse++;
      });
      _scrollTo(_optionKeys[_optionCtrls.indexWhere((c) => c.text.trim().isEmpty)]);
      return;
    }
    if (_correctOption < 0 || _correctOption >= options.length) {
      setState(() {
        _note = 'Select a correct option among the filled options.';
        _guidePulse++;
      });
      _scrollTo(_optionKeys[_correctOption.clamp(0, _optionKeys.length - 1)]);
      return;
    }
    setState(() {
      _addingQuestion = true;
      _note = null;
    });
    try {
      final res = await ref.read(teacherApiServiceProvider).addTestQuestion(
            _createdTestId!,
            text: _questionCtrl.text.trim(),
            options: options,
            correctOption: _correctOption,
          );
      final question = Map<String, dynamic>.from(
        res['question'] as Map? ?? {'text': _questionCtrl.text.trim(), 'options': options, 'correctOption': _correctOption},
      );
      setState(() {
        _questions = [..._questions, question];
        _questionCtrl.clear();
        for (final c in _optionCtrls) {
          c.clear();
        }
        _correctOption = 0;
        _note = 'Question added (${_questions.length} total).';
      });
    } catch (e) {
      setState(() => _note = e.toString().replaceFirst('Exception: ', ''));
    } finally {
      if (mounted) setState(() => _addingQuestion = false);
    }
  }

  void _startEditQuestion(Map<String, dynamic> q) {
    final options = (q['options'] as List?)?.map((o) => o.toString()).toList() ?? const <String>[];
    setState(() {
      _editingQuestionId = q['id']?.toString();
      _editingQuestionCtrl.text = q['text']?.toString() ?? '';
      for (var i = 0; i < 4; i++) {
        _editingOptionCtrls[i].text = i < options.length ? options[i] : '';
      }
      _editingCorrectOption = (q['correctOption'] as num?)?.toInt() ?? 0;
      _editingOptionsError = false;
    });
  }

  void _cancelEditQuestion() {
    setState(() {
      _editingQuestionId = null;
      _editingQuestionCtrl.clear();
      for (final c in _editingOptionCtrls) {
        c.clear();
      }
      _editingCorrectOption = 0;
    });
  }

  Future<void> _saveQuestionEdit() async {
    _noteArea = 'question';
    final testId = _createdTestId;
    final questionId = _editingQuestionId;
    if (testId == null || questionId == null) return;
    final options = _editingOptionCtrls.map((c) => c.text.trim()).where((t) => t.isNotEmpty).toList();
    if (options.length < 2) {
      setState(() {
        _editingOptionsError = true;
        _guidePulse++;
      });
      _scrollTo(_editingOptionKeys[_editingOptionCtrls.indexWhere((c) => c.text.trim().isEmpty)]);
      return;
    }
    setState(() {
      _savingQuestion = true;
      _note = null;
    });
    try {
      await ref.read(teacherApiServiceProvider).updateTestQuestion(
            testId,
            questionId,
            text: _editingQuestionCtrl.text.trim(),
            options: options,
            correctOption: _editingCorrectOption,
          );
      setState(() {
        _questions = _questions.map((q) {
          if (q['id']?.toString() != questionId) return q;
          return {...q, 'text': _editingQuestionCtrl.text.trim(), 'options': options, 'correctOption': _editingCorrectOption};
        }).toList();
        _note = 'Question updated.';
      });
      _cancelEditQuestion();
    } catch (e) {
      setState(() => _note = e.toString().replaceFirst('Exception: ', ''));
    } finally {
      if (mounted) setState(() => _savingQuestion = false);
    }
  }

  Future<void> _deleteQuestion(String questionId) async {
    _noteArea = 'question';
    final testId = _createdTestId;
    if (testId == null) return;
    try {
      await ref.read(teacherApiServiceProvider).deleteTestQuestion(testId, questionId);
      setState(() => _questions = _questions.where((q) => q['id']?.toString() != questionId).toList());
    } catch (e) {
      setState(() => _note = e.toString().replaceFirst('Exception: ', ''));
    }
  }

  void _startEditTest(Map<String, dynamic> test) {
    setState(() {
      _editingTestId = test['id']?.toString();
      _editingTitleCtrl.text = test['title']?.toString() ?? '';
      _editingClassCtrl.text = (test['className'] ?? test['class_name'])?.toString() ?? '';
      _editingDurationCtrl.text = ((test['durationMinutes'] ?? test['duration_minutes']) as num?)?.toInt().toString() ?? '30';
      _editingTestTitleError = false;
    });
  }

  void _cancelEditTest() => setState(() => _editingTestId = null);

  Future<void> _saveTestEdit() async {
    final testId = _editingTestId;
    if (testId == null) return;
    if (_editingTitleCtrl.text.trim().isEmpty) {
      setState(() {
        _editingTestTitleError = true;
        _guidePulse++;
      });
      _scrollTo(_editingTestTitleKey);
      return;
    }
    _noteArea = 'test:$testId';
    setState(() => _savingTest = true);
    final subject = ref.read(teacherProfileProvider).value?['subject']?.toString();
    try {
      await ref.read(teacherApiServiceProvider).updateTest(
            testId,
            title: _editingTitleCtrl.text.trim(),
            subject: subject,
            className: _editingClassCtrl.text.trim().isEmpty ? null : _editingClassCtrl.text.trim(),
            durationMinutes: int.tryParse(_editingDurationCtrl.text.trim()),
          );
      ref.invalidate(teacherTestsProvider);
      setState(() {
        _note = 'Test updated.';
        _editingTestId = null;
      });
    } catch (e) {
      setState(() => _note = e.toString().replaceFirst('Exception: ', ''));
    } finally {
      if (mounted) setState(() => _savingTest = false);
    }
  }

  Future<void> _assignTest(Map<String, dynamic> test) async {
    final testId = test['id']?.toString() ?? '';
    _noteArea = 'test:$testId';
    final start = _assignStartByTestId[testId];
    final end = _testScheduleEnd(test, start);
    if (start == null || end == null) {
      setState(() {
        _note = start == null
            ? 'Set a start time before assigning this test.'
            : 'Set a valid test duration before assigning this test.';
        _guidePulse++;
      });
      final key = _scheduleKeys[testId];
      if (key != null) _scrollTo(key);
      return;
    }
    setState(() => _assigningId = testId);
    try {
      await ref.read(teacherApiServiceProvider).assignTest(
            testId,
            startAt: start.toUtc().toIso8601String(),
            endAt: end.toUtc().toIso8601String(),
            strictMode: _strictByTestId[testId] == true,
          );
      ref.invalidate(teacherTestsProvider);
      setState(() => _note = 'Test assigned.');
    } catch (e) {
      final error = e.toString().replaceFirst('Exception: ', '');
      setState(() {
        _note = error;
        if (_isTestScheduleError(error)) _guidePulse++;
      });
      final key = _scheduleKeys[testId];
      if (_isTestScheduleError(error) && key != null) _scrollTo(key);
    } finally {
      if (mounted) setState(() => _assigningId = null);
    }
  }

  Future<void> _reuseTest(Map<String, dynamic> test) async {
    final testId = test['id']?.toString();
    if (testId == null) return;
    setState(() {
      _noteArea = 'test:$testId';
      _note = null;
      _reusingId = testId;
    });
    try {
      final res = await ref.read(teacherApiServiceProvider).cloneTest(
            testId,
            title: 'Copy of ${test['title'] ?? 'Test'}',
          );
      final clonedTest = res['test'] as Map?;
      final clonedQuestions = (res['questions'] as List? ?? []).map((q) => Map<String, dynamic>.from(q as Map)).toList();
      if (!mounted) return;
      ref.invalidate(teacherTestsProvider);
      setState(() {
        _createdTestId = clonedTest?['id']?.toString();
        _createdTestTitle = clonedTest?['title']?.toString() ?? 'Copy of ${test['title'] ?? 'Test'}';
        _questions = clonedQuestions;
        _loadingQuestions = false;
        _noteArea = 'question';
        _note = 'Reused "${test['title']}" as a new draft with ${clonedQuestions.length} question(s).';
      });
      if (_createdTestId != null) _scrollTo(_questionsKey);
    } catch (e) {
      setState(() => _note = e.toString().replaceFirst('Exception: ', ''));
    } finally {
      if (mounted) setState(() => _reusingId = null);
    }
  }

  Future<void> _deleteTest(String testId) async {
    try {
      await ref.read(teacherApiServiceProvider).deleteTest(testId);
      ref.invalidate(teacherTestsProvider);
      if (_createdTestId == testId) {
        setState(() {
          _createdTestId = null;
          _createdTestTitle = null;
          _questions = [];
        });
      }
    } catch (e) {
      if (mounted) {
        setState(() {
          _noteArea = 'test:$testId';
          _note = e.toString().replaceFirst('Exception: ', '');
        });
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    final testsAsync = ref.watch(teacherTestsProvider);
    final tests = (testsAsync.value ?? const <Map<String, dynamic>>[])
        .where((t) => widget.targetClass == 'all' || _sameClass(t['className'] ?? t['class_name'], widget.targetClass))
        .toList();

    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        _SectionCard(
          title: 'Create a mock test',
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              Text('Create a draft, add questions, then schedule it for your class.', style: TextStyle(fontSize: 13, color: AppColors.of(context).muted)),
              const SizedBox(height: 14),
              const _FormStep(number: '1', title: 'Create a draft', subtitle: 'A draft is not visible to students.'),
              const SizedBox(height: 10),
              GuidedHighlight(
                key: _testTitleKey,
                active: widget.isActive && (_testTitleError || (_createdTestId == null && widget.targetClass != 'all')) && _titleCtrl.text.trim().isEmpty,
                pulseVersion: _guidePulse,
                child: TextField(controller: _titleCtrl, onChanged: (_) => setState(() => _testTitleError = false), decoration: InputDecoration(labelText: 'Test title', hintText: 'Test title', errorText: _testTitleError ? 'Please enter a test title.' : null)),
              ),
              const SizedBox(height: 8),
              TextField(controller: _durationCtrl, keyboardType: TextInputType.number, decoration: const InputDecoration(labelText: 'Duration (minutes)', hintText: 'Duration (minutes)')),
              const SizedBox(height: 10),
              SizedBox(
                width: double.infinity,
                child: ElevatedButton(
                  onPressed: _creating ? null : _createTest,
                  child: Text(_creating ? 'Creating...' : (widget.targetClass == 'all' ? 'Select a class first' : 'Create Test for ${widget.targetClass}')),
                ),
              ),
              if (_note != null && _noteArea == 'create' && !_testTitleError) ...[
                const SizedBox(height: 8),
                Text(_note!, style: TextStyle(fontSize: 12, color: AppColors.readableAccent(AppColors.danger, dark: AppColors.of(context).isDark))),
              ],
            ],
          ),
        ),
        if (_createdTestId != null)
          KeyedSubtree(
            key: _questionsKey,
            child: _SectionCard(
              title: 'Questions',
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  const _FormStep(number: '2', title: 'Add questions', subtitle: 'Add at least two options and select the correct answer.'),
                  const SizedBox(height: 8),
                  Row(
                    mainAxisAlignment: MainAxisAlignment.spaceBetween,
                    children: [
                      Expanded(child: Text('Add Question to "$_createdTestTitle"', style: const TextStyle(fontSize: 13, fontWeight: FontWeight.w700))),
                      IconButton(
                        icon: const Icon(Icons.close_rounded, size: 18),
                        tooltip: 'Close question editor',
                        onPressed: () => setState(() {
                          _createdTestId = null;
                          _createdTestTitle = null;
                          _questions = [];
                          _loadingQuestions = false;
                        }),
                      ),
                    ],
                  ),
                  const SizedBox(height: 4),
                  GuidedHighlight(
                    key: _questionTextKey,
                    active: widget.isActive && !_loadingQuestions && _questionCtrl.text.trim().isEmpty,
                    pulseVersion: _guidePulse,
                    child: TextField(controller: _questionCtrl, onChanged: (_) => setState(() {}), maxLines: 2, decoration: InputDecoration(labelText: 'Question', hintText: 'Question text', alignLabelWithHint: true, errorText: _noteArea == 'question' && _note == 'Please enter a question.' && _questionCtrl.text.trim().isEmpty ? _note : null)),
                  ),
                  const SizedBox(height: 8),
                  RadioGroup<int>(
                    groupValue: _correctOption,
                    onChanged: (v) => setState(() {
                      _correctOption = v ?? 0;
                      if (_note == 'Select a correct option among the filled options.') _note = null;
                    }),
                    child: Column(
                      children: [
                        for (var i = 0; i < 4; i++)
                          Padding(
                            padding: const EdgeInsets.only(bottom: 6),
                            child: GuidedHighlight(
                              key: _optionKeys[i],
                              active: widget.isActive && _questionCtrl.text.trim().isNotEmpty &&
                                  ((_optionCtrls.where((c) => c.text.trim().isNotEmpty).length < 2 &&
                                  _optionCtrls.indexWhere((c) => c.text.trim().isEmpty) == i) ||
                                  (_noteArea == 'question' && _note == 'Select a correct option among the filled options.' && _correctOption == i)),
                              pulseVersion: _guidePulse,
                              child: Row(
                                children: [
                                  Radio<int>(value: i),
                                  Expanded(
                                    child: TextField(
                                      controller: _optionCtrls[i],
                                      onChanged: (_) => setState(() {
                                        if (_note == 'Add at least 2 non-empty options.' || _note == 'Select a correct option among the filled options.') _note = null;
                                      }),
                                      decoration: InputDecoration(
                                        labelText: 'Option ${i + 1}${_correctOption == i ? ' (correct)' : ''}',
                                        hintText: 'Option ${i + 1}',
                                        errorMaxLines: 3,
                                        errorText: _noteArea == 'question' &&
                                            ((_note == 'Add at least 2 non-empty options.' && _optionCtrls.indexWhere((c) => c.text.trim().isEmpty) == i) ||
                                            (_note == 'Select a correct option among the filled options.' && _correctOption == i))
                                            ? _note : null,
                                      ),
                                    ),
                                  ),
                                ],
                              ),
                            ),
                          ),
                      ],
                    ),
                  ),
                  SizedBox(
                    width: double.infinity,
                    child: OutlinedButton(
                      onPressed: _addingQuestion ? null : _addQuestion,
                      child: Text(_addingQuestion ? 'Adding...' : 'Add Question'),
                    ),
                  ),
                  if (_note != null && _noteArea == 'question' &&
                      !(_note == 'Please enter a question.' && _questionCtrl.text.trim().isEmpty) &&
                      _note != 'Add at least 2 non-empty options.' &&
                      _note != 'Select a correct option among the filled options.') ...[
                    const SizedBox(height: 8),
                    Text(_note!, style: TextStyle(fontSize: 12, color: AppColors.of(context).text)),
                  ],
                  const SizedBox(height: 8),
                  OutlinedButton.icon(
                    onPressed: _viewTests,
                    icon: const Icon(Icons.event_available_outlined, size: 18),
                    label: const Text('View tests & assign'),
                  ),
                  if (_loadingQuestions) ...[
                    const SizedBox(height: 8),
                    const SkeletonBox(height: 40),
                  ] else if (_questions.isNotEmpty) ...[
                    const SizedBox(height: 8),
                    Text('${_questions.length} question(s) loaded/added so far.', style: TextStyle(fontSize: 12, color: AppColors.of(context).muted)),
                    for (var i = 0; i < _questions.length; i++)
                      _QuestionTile(
                        index: i,
                        question: _questions[i],
                        onEdit: () => _startEditQuestion(_questions[i]),
                        onDelete: () => _deleteQuestion(_questions[i]['id']?.toString() ?? ''),
                      ),
                  ],
                  if (_editingQuestionId != null) ...[
                    const SizedBox(height: 12),
                    const Text('Edit Question', style: TextStyle(fontSize: 13, fontWeight: FontWeight.w700)),
                    const SizedBox(height: 8),
                    TextField(controller: _editingQuestionCtrl, maxLines: 2, decoration: const InputDecoration(hintText: 'Question text')),
                    const SizedBox(height: 8),
                    RadioGroup<int>(
                      groupValue: _editingCorrectOption,
                      onChanged: (v) => setState(() => _editingCorrectOption = v ?? 0),
                      child: Column(
                        children: [
                          for (var i = 0; i < 4; i++)
                            Padding(
                              padding: const EdgeInsets.only(bottom: 6),
                              child: GuidedHighlight(
                                key: _editingOptionKeys[i],
                                active: widget.isActive && _editingOptionsError && _editingOptionCtrls.indexWhere((c) => c.text.trim().isEmpty) == i,
                                pulseVersion: _guidePulse,
                                child: Row(
                                  children: [
                                    Radio<int>(value: i),
                                    Expanded(
                                      child: TextField(
                                        controller: _editingOptionCtrls[i],
                                        onChanged: (_) => setState(() => _editingOptionsError = false),
                                        decoration: InputDecoration(
                                          hintText: 'Option ${i + 1}',
                                          errorText: _editingOptionsError && _editingOptionCtrls.indexWhere((c) => c.text.trim().isEmpty) == i ? 'Add at least 2 non-empty options.' : null,
                                          errorMaxLines: 3,
                                        ),
                                      ),
                                    ),
                                  ],
                                ),
                              ),
                            ),
                        ],
                      ),
                    ),
                    Row(
                      children: [
                        Expanded(
                          child: ElevatedButton(
                            onPressed: _savingQuestion ? null : _saveQuestionEdit,
                            child: Text(_savingQuestion ? 'Saving...' : 'Save Question'),
                          ),
                        ),
                        const SizedBox(width: 8),
                        Expanded(
                          child: OutlinedButton(onPressed: _cancelEditQuestion, child: const Text('Cancel')),
                        ),
                      ],
                    ),
                  ],
                ],
              ),
            ),
          ),
        KeyedSubtree(
          key: _testsKey,
          child: _SectionCard(
            title: 'Your tests',
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                Text('Manage drafts and assigned tests${widget.targetClass == 'all' ? '' : ' for ${widget.targetClass}'}.', style: TextStyle(fontSize: 12, color: AppColors.of(context).muted)),
                Align(
                  alignment: Alignment.centerLeft,
                  child: TextButton(
                    onPressed: () => setState(() => _showTestsList = !_showTestsList),
                    child: Text('${_showTestsList ? '▾ Hide' : '▸ View'} tests${tests.isNotEmpty ? ' (${tests.length})' : ''}'),
                  ),
                ),
                if (_showTestsList) ...[
                  if (testsAsync.isLoading && !testsAsync.hasValue) ...[
                    const SkeletonBox(height: 50),
                    const SkeletonBox(height: 50),
                  ] else if (testsAsync.hasError) ...[
                    ErrorInline(message: 'Could not load tests: ${testsAsync.error.toString().replaceFirst('Exception: ', '')}'),
                    Align(
                      alignment: Alignment.centerLeft,
                      child: TextButton.icon(
                        onPressed: () => ref.invalidate(teacherTestsProvider),
                        icon: const Icon(Icons.refresh_rounded, size: 16),
                        label: const Text('Retry'),
                      ),
                    ),
                  ] else if (tests.isEmpty)
                    Text('No tests yet. Create one above.', style: TextStyle(fontSize: 12, color: AppColors.of(context).muted))
                  else
                    for (final t in tests)
                      _TestTile(
                        key: _createdTestId != null && t['id']?.toString() == _createdTestId ? _selectedTestKey : ValueKey('test-${t['id']}'),
                        test: t,
                        selected: _createdTestId != null && t['id']?.toString() == _createdTestId,
                        guideActive: widget.isActive && _createdTestId != null && t['id']?.toString() == _createdTestId,
                        panelActive: widget.isActive,
                        scheduleKey: t['id'] == null ? null : _scheduleKeys.putIfAbsent(t['id'].toString(), GlobalKey.new),
                        editing: _editingTestId == t['id']?.toString(),
                        editingTitleCtrl: _editingTitleCtrl,
                        editingTitleKey: _editingTestTitleKey,
                        editingTitleError: _editingTestTitleError,
                        guidePulse: _guidePulse,
                        onEditingTitleChanged: () => setState(() => _editingTestTitleError = false),
                        editingClassCtrl: _editingClassCtrl,
                        editingDurationCtrl: _editingDurationCtrl,
                        savingEdit: _savingTest,
                        onStartEdit: () => _startEditTest(t),
                        onCancelEdit: _cancelEditTest,
                        onSaveEdit: _saveTestEdit,
                        onAddQuestions: () => _selectTestForQuestions(t),
                        onDelete: () => _deleteTest(t['id']?.toString() ?? ''),
                        reusing: _reusingId == t['id']?.toString(),
                        onReuse: () => _reuseTest(t),
                        assigning: _assigningId == t['id']?.toString(),
                        assignStart: _assignStartByTestId[t['id']?.toString() ?? ''],
                        onAssignStartChanged: (v) => setState(() {
                          _assignStartByTestId[t['id']?.toString() ?? ''] = v;
                          if (_noteArea == 'test:${t['id']}' && _isTestScheduleError(_note)) _note = null;
                        }),
                        onAssign: () => _assignTest(t),
                        strictMode: _strictByTestId[t['id']?.toString() ?? ''] == true,
                        onStrictChanged: (value) => setState(() => _strictByTestId[t['id']?.toString() ?? ''] = value),
                        note: _noteArea == 'test:${t['id']}' ? _note : null,
                      ),
                ],
              ],
            ),
          ),
        ),
      ],
    );
  }
}

class _TestTile extends StatelessWidget {
  final Map<String, dynamic> test;
  final bool selected;
  final bool guideActive;
  final bool panelActive;
  final GlobalKey? scheduleKey;
  final bool editing;
  final TextEditingController editingTitleCtrl;
  final GlobalKey editingTitleKey;
  final bool editingTitleError;
  final int guidePulse;
  final VoidCallback onEditingTitleChanged;
  final TextEditingController editingClassCtrl;
  final TextEditingController editingDurationCtrl;
  final bool savingEdit;
  final VoidCallback onStartEdit;
  final VoidCallback onCancelEdit;
  final VoidCallback onSaveEdit;
  final VoidCallback onAddQuestions;
  final VoidCallback onDelete;
  final bool reusing;
  final VoidCallback onReuse;
  final bool assigning;
  final DateTime? assignStart;
  final ValueChanged<DateTime?> onAssignStartChanged;
  final VoidCallback onAssign;
  final bool strictMode;
  final ValueChanged<bool> onStrictChanged;
  final String? note;

  const _TestTile({
    super.key,
    required this.test,
    required this.selected,
    required this.guideActive,
    required this.panelActive,
    required this.scheduleKey,
    required this.editing,
    required this.editingTitleCtrl,
    required this.editingTitleKey,
    required this.editingTitleError,
    required this.guidePulse,
    required this.onEditingTitleChanged,
    required this.editingClassCtrl,
    required this.editingDurationCtrl,
    required this.savingEdit,
    required this.onStartEdit,
    required this.onCancelEdit,
    required this.onSaveEdit,
    required this.onAddQuestions,
    required this.onDelete,
    required this.reusing,
    required this.onReuse,
    required this.assigning,
    required this.assignStart,
    required this.onAssignStartChanged,
    required this.onAssign,
    required this.strictMode,
    required this.onStrictChanged,
    required this.note,
  });

  @override
  Widget build(BuildContext context) {
    final title = test['title']?.toString() ?? '';
    final subject = test['subject']?.toString() ?? 'General';
    final className = (test['className'] ?? test['class_name'])?.toString() ?? '';
    final status = test['status']?.toString() ?? 'draft';
    final isAssigned = status == 'assigned';
    final duration = test['durationMinutes'] ?? test['duration_minutes'];
    final startAt = _parseDate(test['startAt'] ?? test['start_at']);
    final endAt = _parseDate(test['endAt'] ?? test['end_at']);
    final deletionLocked = isAssigned && test['strictMode'] == true &&
        (endAt == null || endAt.isAfter(DateTime.now()));
    final fmt = DateFormat('d MMM, h:mm a');
    final scheduledEnd = _testScheduleEnd(test, assignStart);

    return Container(
      margin: const EdgeInsets.only(bottom: 10),
      padding: const EdgeInsets.all(12),
      decoration: BoxDecoration(
        color: AppColors.of(context).background,
        border: Border.all(color: selected ? AppColors.of(context).accent : AppColors.of(context).line),
        borderRadius: BorderRadius.circular(12),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(title, style: const TextStyle(fontWeight: FontWeight.w700, fontSize: 13)),
                    if (selected)
                      Text('Selected test', style: TextStyle(fontSize: 11, fontWeight: FontWeight.w600, color: AppColors.of(context).accent)),
                    Text(
                      '$subject${className.isEmpty ? '' : ' \u00b7 $className'} \u00b7 ${isAssigned ? 'Assigned' : status == 'completed' ? 'Completed' : 'Draft (not visible to students yet)'}',
                      style: TextStyle(fontSize: 11, color: AppColors.of(context).muted),
                    ),
                    if (duration != null)
                      Text('$duration minutes', style: TextStyle(fontSize: 11, color: AppColors.of(context).muted)),
                  ],
                ),
              ),
              IconButton(
                tooltip: deletionLocked ? 'Strict exam cannot be deleted before its deadline' : 'Delete test',
                icon: Icon(Icons.delete_outline_rounded, color: deletionLocked ? AppColors.of(context).muted : AppColors.danger, size: 20),
                onPressed: deletionLocked ? null : onDelete,
              ),
            ],
          ),
          const SizedBox(height: 6),
          Wrap(
            spacing: 6,
            runSpacing: 6,
            children: [
              _MiniActionButton(label: 'Add Questions', onTap: isAssigned && test['strictMode'] == true ? null : onAddQuestions),
              _MiniActionButton(label: 'Edit', onTap: isAssigned && test['strictMode'] == true ? null : editing ? onCancelEdit : onStartEdit),
              _MiniActionButton(label: reusing ? 'Reusing...' : 'Reuse', onTap: reusing ? null : onReuse),
            ],
          ),
          if (editing) ...[
            const SizedBox(height: 8),
            GuidedHighlight(
              key: editingTitleKey,
              active: panelActive && editingTitleError,
              pulseVersion: guidePulse,
              child: TextField(controller: editingTitleCtrl, onChanged: (_) => onEditingTitleChanged(), decoration: InputDecoration(hintText: 'Test title', isDense: true, errorText: editingTitleError ? 'Enter a test title.' : null)),
            ),
            const SizedBox(height: 6),
            TextField(controller: editingClassCtrl, decoration: const InputDecoration(hintText: 'Class name', isDense: true)),
            const SizedBox(height: 6),
            TextField(controller: editingDurationCtrl, keyboardType: TextInputType.number, decoration: const InputDecoration(hintText: 'Duration (minutes)', isDense: true)),
            const SizedBox(height: 8),
            Row(
              children: [
                Expanded(child: ElevatedButton(onPressed: savingEdit ? null : onSaveEdit, child: Text(savingEdit ? 'Saving...' : 'Save Changes'))),
                const SizedBox(width: 8),
                Expanded(child: OutlinedButton(onPressed: onCancelEdit, child: const Text('Cancel'))),
              ],
            ),
          ],
          if (!isAssigned) ...[
            const SizedBox(height: 8),
            ExpansionTile(
              key: ValueKey('test-schedule-${test['id']}'),
              maintainState: true,
              tilePadding: EdgeInsets.zero,
              childrenPadding: const EdgeInsets.only(bottom: 4),
              shape: const Border(),
              collapsedShape: const Border(),
              title: const Text('3. Schedule & assign', style: TextStyle(fontSize: 13, fontWeight: FontWeight.w700)),
              subtitle: Text('Choose a start time. The saved duration sets the end.', style: TextStyle(fontSize: 11, color: AppColors.of(context).muted)),
              children: [
                Material(
                  color: AppColors.of(context).background,
                  child: CheckboxListTile(
                    contentPadding: EdgeInsets.zero,
                    title: const Text('Strict exam', style: TextStyle(fontSize: 13, fontWeight: FontWeight.w700)),
                    subtitle: const Text('Block AI Tutor; pause only students who leave the test. The timer continues.', style: TextStyle(fontSize: 11)),
                    value: strictMode,
                    onChanged: assigning ? null : (value) => onStrictChanged(value == true),
                  ),
                ),
                GuidedHighlight(
                  key: scheduleKey,
                  active: panelActive && (_isTestScheduleError(note) || (guideActive && assignStart == null)),
                  pulseVersion: guidePulse,
                  child: _DateTimeField(label: 'Starts At', value: assignStart, onChanged: onAssignStartChanged),
                ),
                const SizedBox(height: 6),
                Text(
                  scheduledEnd == null
                      ? 'Ends automatically ${duration ?? 30} minutes after start.'
                      : 'Ends automatically: ${fmt.format(scheduledEnd)} (${duration ?? 30} minutes after start)',
                  style: TextStyle(fontSize: 11, color: AppColors.of(context).muted),
                ),
                if (_isTestScheduleError(note))
                  Text(note!, style: TextStyle(fontSize: 12, color: AppColors.readableAccent(AppColors.danger, dark: AppColors.of(context).isDark))),
                const SizedBox(height: 8),
                SizedBox(
                  width: double.infinity,
                  child: OutlinedButton(onPressed: assigning ? null : onAssign, child: Text(assigning ? 'Assigning...' : 'Assign')),
                ),
              ],
            ),
          ] else if (startAt != null && endAt != null) ...[
            const SizedBox(height: 6),
            Text('Attempt window: ${fmt.format(startAt)} \u2192 ${fmt.format(endAt)}', style: TextStyle(fontSize: 11, color: AppColors.of(context).muted)),
          ],
          if (isAssigned && test['strictMode'] == true) StrictExamStudents(testId: test['id'].toString()),
          if (note != null && !_isTestScheduleError(note)) ...[
            const SizedBox(height: 8),
            Text(note!, style: TextStyle(fontSize: 12, color: AppColors.of(context).text)),
          ],
        ],
      ),
    );
  }
}

class _MiniActionButton extends StatelessWidget {
  final String label;
  final VoidCallback? onTap;

  const _MiniActionButton({required this.label, required this.onTap});

  @override
  Widget build(BuildContext context) {
    final disabled = onTap == null;
    return InkWell(
      onTap: onTap,
      borderRadius: BorderRadius.circular(999),
      child: Container(
        padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 6),
        decoration: BoxDecoration(
          color: disabled ? AppColors.of(context).line.withValues(alpha: 0.4) : AppColors.of(context).card,
          borderRadius: BorderRadius.circular(999),
          border: Border.all(color: AppColors.of(context).line),
        ),
        child: Text(label, style: TextStyle(fontSize: 11, fontWeight: FontWeight.w700, color: disabled ? AppColors.of(context).muted : AppColors.of(context).text)),
      ),
    );
  }
}

class _QuestionTile extends StatelessWidget {
  final int index;
  final Map<String, dynamic> question;
  final VoidCallback onEdit;
  final VoidCallback onDelete;

  const _QuestionTile({required this.index, required this.question, required this.onEdit, required this.onDelete});

  @override
  Widget build(BuildContext context) {
    final text = question['text']?.toString() ?? '';
    final options = (question['options'] as List?)?.map((o) => o.toString()).join(' • ') ?? '';
    return Padding(
      padding: const EdgeInsets.only(top: 6),
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Expanded(child: Text('${index + 1}. $text\n$options', style: const TextStyle(fontSize: 12))),
          IconButton(icon: const Icon(Icons.edit_outlined, size: 16), onPressed: onEdit, visualDensity: VisualDensity.compact),
          IconButton(icon: const Icon(Icons.delete_outline_rounded, size: 16, color: AppColors.danger), onPressed: onDelete, visualDensity: VisualDensity.compact),
        ],
      ),
    );
  }
}
