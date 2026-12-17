import 'dart:async';
import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:intl/intl.dart';

import '../../../services/attachment_url.dart';
import '../../../models/homework_item.dart';
import '../../../models/test_item.dart';
import '../../../state/session_provider.dart';
import '../../../state/student_providers.dart';
import '../../../state/exam_access_provider.dart';
import '../../../theme/app_colors.dart';
import '../../../widgets/section_card.dart';
import '../../../widgets/section_tab_button.dart';
import '../test_taking_screen.dart';
import 'homework_history_calendar.dart';
import 'homework_state.dart';
import 'lightbox.dart';
import '../../../widgets/pressable_scale.dart';
import '../../../widgets/image_source_sheet.dart';
import '../../../widgets/quick_sam_bubble.dart';
import '../../../widgets/guided_highlight.dart';
import '../../../widgets/tutor_message.dart';
import '../../../widgets/student_page_refresh.dart';

enum _HwFilter { all, submitted, notSubmitted, overdue }

/// Muted per-subject header/border theme — ports `getSubjectTheme()` in
/// `StudentDashboard.jsx` (kept separate from `SubjectPalette`, which mirrors
/// the brighter `SubjectIcon` stroke colors instead).
class _SubjectTheme {
  final Color color;
  final Color border;
  const _SubjectTheme({required this.color, required this.border});
}

_SubjectTheme _subjectTheme(String subject) {
  final s = subject.toLowerCase();
  if (s.contains('math')) {
    return const _SubjectTheme(color: Color(0xFF7A6B1A), border: Color(0xFFE8D89A));
  }
  if (s.contains('science') || s.contains('physics') || s.contains('chemistry')) {
    return const _SubjectTheme(color: Color(0xFF0A7550), border: Color(0xFFA7F3D0));
  }
  if (s.contains('bio')) {
    return const _SubjectTheme(color: Color(0xFF166534), border: Color(0xFFBBF7D0));
  }
  if (s.contains('english') || s.contains('language') || s.contains('literature')) {
    return const _SubjectTheme(color: Color(0xFF9B1D5D), border: Color(0xFFF5C0D5));
  }
  if (s.contains('history') || s.contains('social')) {
    return const _SubjectTheme(color: Color(0xFF5B21B6), border: Color(0xFFDDD6FE));
  }
  if (s.contains('hindi') ||
      s.contains('telugu') ||
      s.contains('sanskrit') ||
      s.contains('urdu') ||
      s.contains('tamil') ||
      s.contains('kannada')) {
    final warm = s.contains('hindi') || s.contains('sanskrit') || s.contains('urdu');
    return warm
        ? const _SubjectTheme(color: Color(0xFF92400E), border: Color(0xFFE8C49E))
        : const _SubjectTheme(color: Color(0xFF065F46), border: Color(0xFFA7F3D0));
  }
  if (s.contains('geo')) {
    return const _SubjectTheme(color: Color(0xFF5B21B6), border: Color(0xFFD1C8F0));
  }
  if (s.contains('computer') || s.contains('coding') || s.contains('programming')) {
    return const _SubjectTheme(color: Color(0xFF1E40AF), border: Color(0xFFBFDBFE));
  }
  return const _SubjectTheme(color: Color(0xFF3B3080), border: Color(0xFFD4CCFF));
}

IconData _subjectIconData(String subject) {
  final s = subject.toLowerCase();
  if (s.contains('math')) return Icons.calculate_rounded;
  if (s.contains('science') || s.contains('physics') || s.contains('chemistry')) {
    return Icons.science_rounded;
  }
  if (s.contains('bio')) return Icons.eco_rounded;
  if (s.contains('english') || s.contains('language') || s.contains('literature')) {
    return Icons.menu_book_rounded;
  }
  if (s.contains('history') || s.contains('social')) {
    return Icons.account_balance_rounded;
  }
  if (s.contains('hindi') ||
      s.contains('telugu') ||
      s.contains('sanskrit') ||
      s.contains('urdu') ||
      s.contains('tamil') ||
      s.contains('kannada')) {
    return Icons.translate_rounded;
  }
  if (s.contains('geo')) return Icons.public_rounded;
  if (s.contains('computer') || s.contains('coding') || s.contains('programming')) {
    return Icons.code_rounded;
  }
  if (s.contains('art') || s.contains('draw')) return Icons.palette_rounded;
  if (s.contains('music')) return Icons.music_note_rounded;
  return Icons.menu_book_rounded;
}

/// Bright per-subject glow color — ports the `accent` field of `PALETTES` in
/// `SubjectBackground.jsx` (the `--subject-glow` CSS var used for the 3D
/// button frame's colored glow on hover/active/selected chips).
Color _subjectAccent(String subject) {
  final s = subject.toLowerCase();
  if (s.contains('math')) return const Color(0xFFB8860B);
  if (s.contains('physics')) return const Color(0xFF5B6ABF);
  if (s.contains('chemistry')) return const Color(0xFF3B82C4);
  if (s.contains('science')) return const Color(0xFF10B981);
  if (s.contains('bio')) return const Color(0xFF22C55E);
  if (s.contains('english') || s.contains('language') || s.contains('literature')) {
    return const Color(0xFFD63384);
  }
  if (s.contains('hindi') || s.contains('sanskrit') || s.contains('urdu')) {
    return const Color(0xFFD97706);
  }
  if (s.contains('telugu') || s.contains('tamil') || s.contains('kannada')) {
    return const Color(0xFF0D9E6B);
  }
  if (s.contains('history') || s.contains('social') || s.contains('geo')) {
    return const Color(0xFF7C5BE6);
  }
  if (s.contains('computer') || s.contains('coding') || s.contains('programming')) {
    return const Color(0xFF3B82F6);
  }
  return const Color(0xFF5B47FF);
}

List<BoxShadow> _frame3dShadow({double alpha = 0.18, double blur = 10}) => [
  BoxShadow(
    color: Colors.black.withValues(alpha: alpha),
    blurRadius: blur,
    offset: const Offset(0, 4),
  ),
];

/// Raised secondary action, distinct from assignment headings and status badges.
class _FramedTextButton extends StatelessWidget {
  final String label;
  final VoidCallback? onPressed;
  final IconData icon;
  const _FramedTextButton({required this.label, required this.onPressed, this.icon = Icons.expand_more_rounded});

  @override
  Widget build(BuildContext context) {
    final palette = AppColors.of(context);
    return ElevatedButton(
      onPressed: onPressed,
      style: ElevatedButton.styleFrom(
        backgroundColor: palette.card,
        foregroundColor: palette.accent,
        elevation: 3,
        shadowColor: Colors.black.withValues(alpha: palette.isDark ? 0.4 : 0.15),
        minimumSize: const Size(0, 44),
        padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 10),
        side: BorderSide(color: palette.line),
        shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(12)),
      ),
      child: Row(
        mainAxisSize: MainAxisSize.min,
        children: [
          Icon(icon, size: 18),
          const SizedBox(width: 8),
          Flexible(
            child: Text(label, style: const TextStyle(fontSize: 13, fontWeight: FontWeight.w700)),
          ),
        ],
      ),
    );
  }
}

/// Student assignments and tests share subjects but have separate task views:
/// subject switcher, submitted/not-submitted/overdue filter chips,
/// "View history by date" mini calendar, expandable teacher instructions +
/// attachments, submission form (text + images) with a resubmit window, and
/// expandable teacher feedback.
class HomeworkScreen extends ConsumerStatefulWidget {
  const HomeworkScreen({super.key, this.showMockTests = false, this.initialSubject});

  final bool showMockTests;
  final String? initialSubject;

  @override
  ConsumerState<HomeworkScreen> createState() => _HomeworkScreenState();
}

class _HomeworkScreenState extends ConsumerState<HomeworkScreen> {
  String? _selectedSubject;
  _HwFilter _filter = _HwFilter.all;
  bool _showHistory = false;
  late bool _showTests;
  String? _historyFromDate;
  late int _historyYear;
  late int _historyMonth;
  late final AppLifecycleListener _lifecycle;
  late final Timer _testsRefreshTimer;

  final Set<String> _expandedTeacherInfo = {};
  final Set<String> _expandedSubmission = {};
  final Set<String> _expandedFeedback = {};
  final Set<String> _editingResubmit = {};
  String? _guidedSubmissionId;

  final Map<String, TextEditingController> _answerControllers = {};
  final Map<String, List<String>> _attachmentUrls = {};
  final Map<String, bool> _uploading = {};
  final Map<String, bool> _submitting = {};
  final Map<String, String> _infoById = {};

  @override
  void initState() {
    super.initState();
    refreshStudentPageProviders(ref, [homeworkProvider, testsProvider, progressProvider], () => mounted);
    _showTests = widget.showMockTests;
    _lifecycle = AppLifecycleListener(onResume: _refreshTests);
    _testsRefreshTimer = Timer.periodic(const Duration(seconds: 20), (_) {
      if (WidgetsBinding.instance.lifecycleState == AppLifecycleState.resumed) {
        _refreshTests();
      }
    });
    final now = DateTime.now();
    _historyYear = now.year;
    _historyMonth = now.month - 1;
  }

  @override
  void dispose() {
    _testsRefreshTimer.cancel();
    _lifecycle.dispose();
    for (final c in _answerControllers.values) {
      c.dispose();
    }
    super.dispose();
  }

  void _refreshTests() {
    if (!mounted || ModalRoute.of(context)?.isCurrent != true) return;
    if (!ref.read(testsProvider).isLoading) ref.invalidate(testsProvider);
  }

  String _subjectKey(String? subject) => (subject ?? '').trim().toLowerCase();

  TextEditingController _answerCtrlFor(HomeworkItem h) {
    return _answerControllers.putIfAbsent(h.id, () => TextEditingController(text: h.latestAnswerText ?? ''));
  }

  List<String> _attachmentsFor(HomeworkItem h) {
    return _attachmentUrls.putIfAbsent(h.id, () => List<String>.from(h.latestAttachmentUrls));
  }

  Future<void> _pickAndUploadImages(HomeworkItem h) async {
    final picked = await pickImagesWithSourceChoice(context, limit: 6);
    if (picked.isEmpty) return;
    setState(() {
      _uploading[h.id] = true;
      _infoById[h.id] = 'Uploading ${picked.length} image${picked.length == 1 ? '' : 's'}...';
    });
    final urls = <String>[];
    for (final file in picked) {
      try {
        final bytes = await file.readAsBytes();
        final mimeType = file.mimeType ?? 'image/jpeg';
        final dataUrl = 'data:$mimeType;base64,${base64Encode(bytes)}';
        final url = await ref
            .read(studentApiServiceProvider)
            .uploadHomeworkImage(fileName: file.name, mimeType: mimeType, dataUrl: dataUrl);
        if (url.isNotEmpty) urls.add(url);
      } catch (_) {
        // best-effort — keep going with remaining images
      }
    }
    if (!mounted) return;
    setState(() {
      _uploading[h.id] = false;
      if (urls.isNotEmpty) {
        _attachmentsFor(h).addAll(urls);
        _infoById[h.id] = urls.length == picked.length
            ? 'Uploaded ${urls.length} image${urls.length == 1 ? '' : 's'}.'
            : 'Uploaded ${urls.length}/${picked.length} image(s).';
      } else {
        _infoById[h.id] = 'Image upload failed. Please try again.';
      }
    });
  }

  void _removeAttachment(HomeworkItem h, String url) {
    setState(() => _attachmentsFor(h).remove(url));
  }

  Future<void> _submit(HomeworkItem h) async {
    final studentId = ref.read(sessionProvider).value?.userId ?? '';
    if (studentId.isEmpty) return;
    if (_uploading[h.id] == true) {
      setState(() => _infoById[h.id] = 'Please wait for image upload to finish before submitting.');
      return;
    }
    setState(() {
      _submitting[h.id] = true;
      _infoById[h.id] = 'Submitting homework...';
    });
    try {
      final res = await ref
          .read(studentApiServiceProvider)
          .submitHomework(h.id, studentId, answerText: _answerCtrlFor(h).text.trim(), attachmentUrls: _attachmentsFor(h));
      ref.invalidate(homeworkProvider);
      if (!mounted) return;
      setState(() {
        _infoById[h.id] = 'Submitted successfully. Grade: ${res['grade'] ?? '-'}';
        _editingResubmit.remove(h.id);
        _expandedSubmission.remove(h.id);
      });
    } catch (e) {
      if (!mounted) return;
      setState(() => _infoById[h.id] = 'Submit failed: $e');
    } finally {
      if (mounted) setState(() => _submitting[h.id] = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final subjects = ref.watch(studentSubjectsProvider);
    final homeworkAsync = ref.watch(homeworkProvider);
    final testsAsync = ref.watch(testsProvider);
    final dashboard = ref.watch(dashboardProvider).value;
    if (subjects.isNotEmpty && !subjects.contains(_selectedSubject)) {
      _selectedSubject = subjects.firstWhere(
        (s) => _subjectKey(s) == _subjectKey(widget.initialSubject),
        orElse: () => subjects.first,
      );
    }
    final teacherNotAssigned = dashboard != null && _selectedSubject != null &&
        !dashboard.classTeachers.any((t) => _subjectKey(t.subject) == _subjectKey(_selectedSubject));
    final theme = _subjectTheme(_selectedSubject ?? '');
    final iconColor = SubjectPalette.colorFor(_selectedSubject ?? '');

    return Scaffold(
      backgroundColor: HomeworkColors.of(context).background(const Color(0xFFF7F7FC)),
      appBar: AppBar(title: Text(_showTests ? 'Mock Tests' : 'Homework')),
      body: Column(
        children: [
          Padding(
            padding: const EdgeInsets.fromLTRB(16, 0, 16, 12),
            child: Row(
              children: [
                Expanded(
                  child: SectionTabButton(
                    label: 'Homework',
                    icon: Icons.edit_note_rounded,
                    selected: !_showTests,
                    onPressed: () => setState(() => _showTests = false),
                  ),
                ),
                const SizedBox(width: 12),
                Expanded(
                  child: SectionTabButton(
                    label: 'Mock Tests',
                    icon: Icons.quiz_outlined,
                    selected: _showTests,
                    onPressed: () => setState(() => _showTests = true),
                  ),
                ),
              ],
            ),
          ),
          Expanded(
            child: RefreshIndicator(
              onRefresh: () async {
                ref.invalidate(homeworkProvider);
                ref.invalidate(testsProvider);
              },
              child: subjects.isEmpty
                  ? ListView(
                      padding: const EdgeInsets.all(16),
                      children: [
                        Text(
                          'No subjects yet.',
                          style: TextStyle(color: HomeworkColors.of(context).muted(Color(0xFF6B7280)), fontSize: 13),
                        ),
                      ],
                    )
                  : ListView(
                      padding: const EdgeInsets.all(16),
                      children: [
                        SingleChildScrollView(
                          scrollDirection: Axis.horizontal,
                          child: Row(
                            children: subjects.map((s) {
                              final active = s == _selectedSubject;
                              final pendingHomework = homeworkAsync.value == null
                                  ? 0
                                  : homeworkAsync.value!
                                        .where((h) => h.subject == s && !homeworkState(h).submitted && !homeworkState(h).hide)
                                        .length;
                              final pendingTests = testsAsync.value == null
                                  ? 0
                                  : testsAsync.value!
                                        .where(
                                          (t) =>
                                              _subjectKey(t.subject) == _subjectKey(s) &&
                                              !t.attempted &&
                                              t.windowStatus != 'expired',
                                        )
                                        .length;
                              final pendingCount = _showTests ? pendingTests : pendingHomework + pendingTests;
                              return Padding(
                                padding: const EdgeInsets.fromLTRB(0, 4, 8, 8),
                                child: _SubjectPillChip(
                                  label: s,
                                  active: active,
                                  notifyCount: pendingCount,
                                  onTap: () => setState(() {
                                    _selectedSubject = s;
                                    _guidedSubmissionId = null;
                                    _filter = _HwFilter.all;
                                    _showHistory = false;
                                    _historyFromDate = null;
                                  }),
                                ),
                              );
                            }).toList(),
                          ),
                        ),
                        const SizedBox(height: 8),
                        Container(
                          margin: const EdgeInsets.only(bottom: 16),
                          child: Row(
                            children: [
                              Container(
                                width: 48,
                                height: 48,
                                decoration: BoxDecoration(
                                  color: theme.color.withValues(alpha: 0.1),
                                  borderRadius: BorderRadius.circular(14),
                                ),
                                alignment: Alignment.center,
                                child: Icon(
                                  _subjectIconData(_selectedSubject ?? ''),
                                  size: 26,
                                  color: HomeworkColors.of(context).accent(iconColor),
                                ),
                              ),
                              const SizedBox(width: 14),
                              Expanded(
                                child: Column(
                                  crossAxisAlignment: CrossAxisAlignment.start,
                                  mainAxisSize: MainAxisSize.min,
                                  children: [
                                    Text(
                                      _selectedSubject ?? '',
                                      style: TextStyle(
                                        fontSize: 19,
                                        fontWeight: FontWeight.w800,
                                        color: HomeworkColors.of(context).accent(theme.color),
                                      ),
                                    ),
                                    const SizedBox(height: 2),
                                    Text(
                                      _showTests ? 'Scheduled tests and your results' : 'Assignments, submissions & feedback',
                                      style: TextStyle(fontSize: 12, fontWeight: FontWeight.w600, color: AppColors.of(context).muted),
                                    ),
                                  ],
                                ),
                              ),
                            ],
                          ),
                        ),
                        if (!_showTests)
                          homeworkAsync.when(
                            loading: () => const SkeletonBox(height: 60),
                            error: (e, _) => Text(
                              'Unable to load homework: $e',
                              style: TextStyle(color: HomeworkColors.of(context).accent(Colors.red), fontSize: 12),
                            ),
                            data: (all) {
                              final subjectHomework = all.where((h) => h.subject == _selectedSubject).toList();
                              final visible = subjectHomework.where((h) => !homeworkState(h).hide).toList();
                              final latestFive = visible.take(5).toList();

                              final submittedCount = visible.where((h) => homeworkState(h).submitted).length;
                              final notSubmittedCount = visible.where((h) => !homeworkState(h).submitted).length;
                              final overdueCount = visible.where((h) => homeworkState(h).overdue && !homeworkState(h).submitted).length;

                              final filtered = visible.where((h) {
                                final st = homeworkState(h);
                                switch (_filter) {
                                  case _HwFilter.submitted:
                                    return st.submitted;
                                  case _HwFilter.notSubmitted:
                                    return !st.submitted;
                                  case _HwFilter.overdue:
                                    return st.overdue && !st.submitted;
                                  case _HwFilter.all:
                                    return true;
                                }
                              }).toList();
                              final cardsToShow = _filter == _HwFilter.all ? latestFive : filtered;

                              return Container(
                                width: double.infinity,
                                padding: EdgeInsets.zero,
                                margin: const EdgeInsets.only(bottom: 12),
                                child: Column(
                                  crossAxisAlignment: CrossAxisAlignment.start,
                                  children: [
                                    Wrap(
                                      alignment: WrapAlignment.spaceBetween,
                                      crossAxisAlignment: WrapCrossAlignment.center,
                                      spacing: 12,
                                      runSpacing: 8,
                                      children: [
                                        Text(
                                          '${_selectedSubject ?? ''} Homework',
                                          style: TextStyle(
                                            fontSize: 17,
                                            fontWeight: FontWeight.w800,
                                            color: HomeworkColors.of(context).text(Color(0xFF111827)),
                                          ),
                                        ),
                                        _FramedTextButton(
                                          label: _showHistory ? 'Hide history' : 'Open history',
                                          icon: Icons.history_rounded,
                                          onPressed: () => setState(() => _showHistory = !_showHistory),
                                        ),
                                      ],
                                    ),
                                    if (teacherNotAssigned) _TeacherNotAssignedNotice(subject: _selectedSubject!),
                                    const SizedBox(height: 6),
                                    Text('Filter assignments', style: TextStyle(fontSize: 12, color: AppColors.of(context).muted)),
                                    const SizedBox(height: 8),
                                    Wrap(
                                      spacing: 10,
                                      runSpacing: 8,
                                      children: [
                                        _FilterPill(
                                          label: 'All: ${visible.length}',
                                          active: _filter == _HwFilter.all,
                                          activeColor: AppColors.brand,
                                          inactiveBg: AppColors.of(context).card,
                                          inactiveColor: AppColors.brand,
                                          onTap: () => setState(() => _filter = _HwFilter.all),
                                        ),
                                        _FilterPill(
                                          label: 'Submitted: $submittedCount',
                                          active: _filter == _HwFilter.submitted,
                                          activeColor: const Color(0xFF15803D),
                                          inactiveBg: HomeworkColors.of(context).surface(Color(0xFFDCFCE7)),
                                          inactiveColor: const Color(0xFF166534),
                                          onTap: () => setState(
                                            () => _filter = _filter == _HwFilter.submitted ? _HwFilter.all : _HwFilter.submitted,
                                          ),
                                        ),
                                        _FilterPill(
                                          label: 'Not submitted: $notSubmittedCount',
                                          active: _filter == _HwFilter.notSubmitted,
                                          activeColor: const Color(0xFFDC2626),
                                          inactiveBg: HomeworkColors.of(context).surface(Color(0xFFFEE2E2)),
                                          inactiveColor: const Color(0xFF991B1B),
                                          onTap: () => setState(
                                            () => _filter = _filter == _HwFilter.notSubmitted ? _HwFilter.all : _HwFilter.notSubmitted,
                                          ),
                                        ),
                                        _FilterPill(
                                          label: 'Overdue: $overdueCount',
                                          active: _filter == _HwFilter.overdue,
                                          activeColor: const Color(0xFFC2410C),
                                          inactiveBg: HomeworkColors.of(context).surface(Color(0xFFFFEDD5)),
                                          inactiveColor: const Color(0xFF9A3412),
                                          onTap: () =>
                                              setState(() => _filter = _filter == _HwFilter.overdue ? _HwFilter.all : _HwFilter.overdue),
                                        ),
                                      ],
                                    ),
                                    if (_showHistory) ...[
                                      const SizedBox(height: 12),
                                      Container(
                                        padding: const EdgeInsets.all(12),
                                        decoration: BoxDecoration(
                                          border: Border.all(color: HomeworkColors.of(context).line(Color(0xFFE5E7EB))),
                                          borderRadius: BorderRadius.circular(10),
                                          color: HomeworkColors.of(context).surface(Color(0xFFFAFAFA)),
                                        ),
                                        child: Column(
                                          crossAxisAlignment: CrossAxisAlignment.start,
                                          children: [
                                            Wrap(
                                              alignment: WrapAlignment.spaceBetween,
                                              crossAxisAlignment: WrapCrossAlignment.center,
                                              spacing: 8,
                                              children: [
                                                Text(
                                                  '📅 View history by date',
                                                  style: TextStyle(
                                                    fontWeight: FontWeight.w700,
                                                    color: HomeworkColors.of(context).text(Color(0xFF334155)),
                                                  ),
                                                ),
                                                _FramedTextButton(
                                                  label: 'Close',
                                                  onPressed: () => setState(() {
                                                    _showHistory = false;
                                                    _historyFromDate = null;
                                                  }),
                                                ),
                                              ],
                                            ),
                                            HomeworkHistoryCalendar(
                                              allHomework: subjectHomework,
                                              year: _historyYear,
                                              month: _historyMonth,
                                              selectedDate: _historyFromDate,
                                              onPrevMonth: () => setState(() {
                                                final d = DateTime(_historyYear, _historyMonth, 1);
                                                _historyYear = d.year;
                                                _historyMonth = d.month - 1;
                                              }),
                                              onNextMonth: () => setState(() {
                                                final d = DateTime(_historyYear, _historyMonth + 2, 1);
                                                _historyYear = d.year;
                                                _historyMonth = d.month - 1;
                                              }),
                                              onSelectDate: (iso) =>
                                                  setState(() => _historyFromDate = _historyFromDate == iso ? null : iso),
                                            ),
                                            const SizedBox(height: 10),
                                            if (_historyFromDate == null)
                                              Padding(
                                                padding: EdgeInsets.symmetric(vertical: 12),
                                                child: Center(
                                                  child: Text(
                                                    'Pick a date above to see homework assigned on that day.',
                                                    style: TextStyle(
                                                      fontSize: 12,
                                                      color: HomeworkColors.of(context).muted(Color(0xFF94A3B8)),
                                                    ),
                                                  ),
                                                ),
                                              )
                                            else
                                              ..._historyResultsFor(subjectHomework),
                                          ],
                                        ),
                                      ),
                                    ],
                                    const SizedBox(height: 12),
                                    if (cardsToShow.isEmpty)
                                      Padding(
                                        padding: const EdgeInsets.only(bottom: 4),
                                        child: Text(switch (_filter) {
                                          _HwFilter.submitted => 'No submitted homework in this panel.',
                                          _HwFilter.notSubmitted => 'No not-submitted homework in this panel.',
                                          _HwFilter.overdue => 'No overdue homework in this panel.',
                                          _HwFilter.all => 'No homework in this panel.',
                                        }, style: TextStyle(color: HomeworkColors.of(context).muted(Color(0xFF64748B)), fontSize: 12)),
                                      )
                                    else
                                      for (final h in cardsToShow)
                                        _HomeworkCard(
                                          homework: h,
                                          expandedTeacherInfo: _expandedTeacherInfo.contains(h.id),
                                          expandedSubmission: _expandedSubmission.contains(h.id),
                                          expandedFeedback: _expandedFeedback.contains(h.id),
                                          editingResubmit: _editingResubmit.contains(h.id),
                                          guided: _guidedSubmissionId == h.id || (_guidedSubmissionId == null && cardsToShow.where((item) => !homeworkState(item).submitted).take(1).any((item) => item.id == h.id)),
                                          answerCtrl: _answerCtrlFor(h),
                                          pendingAttachments: _attachmentsFor(h),
                                          uploading: _uploading[h.id] == true,
                                          submitting: _submitting[h.id] == true,
                                          info: _infoById[h.id],
                                          onToggleTeacherInfo: () => setState(() => _toggle(_expandedTeacherInfo, h.id)),
                                          onToggleSubmission: () => setState(() => _toggle(_expandedSubmission, h.id)),
                                          onToggleFeedback: () => setState(() => _toggle(_expandedFeedback, h.id)),
                                          onStartEditResubmit: () => setState(() { _editingResubmit.add(h.id); _guidedSubmissionId = h.id; }),
                                          onCancelEditResubmit: () => setState(() {
                                            _editingResubmit.remove(h.id);
                                            _attachmentUrls[h.id] = [];
                                          }),
                                          onGuide: () {
                                            if (_guidedSubmissionId != h.id) setState(() => _guidedSubmissionId = h.id);
                                          },
                                          onPickImages: () {
                                            setState(() => _guidedSubmissionId = h.id);
                                            _pickAndUploadImages(h);
                                          },
                                          onRemoveImage: (url) => _removeAttachment(h, url),
                                          onSubmit: () => _submit(h),
                                          onAskSam: () => openHomeSam(context, ref, homeworkId: h.id),
                                        ),
                                    if (visible.isEmpty && !teacherNotAssigned)
                                      Padding(
                                        padding: const EdgeInsets.only(top: 8),
                                        child: Text(
                                          'No homework assigned for this subject.',
                                          style: TextStyle(color: HomeworkColors.of(context).muted(Color(0xFF999999)), fontSize: 13),
                                        ),
                                      ),
                                  ],
                                ),
                              );
                            },
                          ),
                        if (_showTests)
                          testsAsync.when(
                            loading: () => const SkeletonBox(height: 50),
                            error: (e, _) => Text(
                              'Unable to load tests: $e',
                              style: TextStyle(color: HomeworkColors.of(context).accent(Colors.red), fontSize: 12),
                            ),
                            data: (tests) {
                              final subjectTests = tests
                                  .where((t) => _subjectKey(t.subject) == _subjectKey(_selectedSubject))
                                  .toList();
                              return Container(
                                width: double.infinity,
                                padding: const EdgeInsets.all(14),
                                decoration: BoxDecoration(
                                  color: AppColors.of(context).card,
                                  borderRadius: BorderRadius.circular(14),
                                  border: Border.all(color: HomeworkColors.of(context).line(theme.border), width: 1.5),
                                ),
                                child: Column(
                                  crossAxisAlignment: CrossAxisAlignment.start,
                                  children: [
                                    Row(
                                      children: [
                                        Icon(
                                          Icons.assignment_turned_in_rounded,
                                          size: 18,
                                          color: HomeworkColors.of(context).accent(iconColor),
                                        ),
                                        const SizedBox(width: 8),
                                        Expanded(
                                          child: Text(
                                            '${_selectedSubject ?? ''} Mock Tests',
                                            style: TextStyle(
                                              fontSize: 15,
                                              fontWeight: FontWeight.w800,
                                              color: HomeworkColors.of(context).text(Color(0xFF111827)),
                                            ),
                                          ),
                                        ),
                                      ],
                                    ),
                                    const SizedBox(height: 10),
                                    if (subjectTests.isEmpty)
                                      Text(
                                        'No tests available for this subject.',
                                        style: TextStyle(color: HomeworkColors.of(context).muted(Color(0xFF64748B)), fontSize: 13),
                                      )
                                    else
                                      for (final t in subjectTests) _MockTestTile(test: t, accentColor: iconColor, theme: theme),
                                  ],
                                ),
                              );
                            },
                          ),
                      ],
                    ),
            ),
          ),
        ],
      ),
    );
  }

  void _toggle(Set<String> set, String id) {
    if (set.contains(id)) {
      set.remove(id);
    } else {
      set.add(id);
    }
  }

  List<Widget> _historyResultsFor(List<HomeworkItem> subjectHomework) {
    final filtered = subjectHomework.where((h) {
      final raw = h.startAt ?? h.dueAt;
      final d = raw == null ? null : DateTime.tryParse(raw);
      if (d == null) return false;
      final iso = '${d.year}-${d.month.toString().padLeft(2, '0')}-${d.day.toString().padLeft(2, '0')}';
      return iso == _historyFromDate;
    }).toList();
    if (filtered.isEmpty) {
      return [
        Text(
          'No homework assigned on $_historyFromDate.',
          style: TextStyle(fontSize: 12, color: HomeworkColors.of(context).muted(Color(0xFF64748B))),
        ),
      ];
    }
    return [for (final h in filtered) _HistoryResultCard(homework: h)];
  }
}

/// One Mock Test row — mirrors web's per-test states in `StudentDashboard.jsx`
/// (Start / "Opens at.../Expired" chip / Completed+collapsed Review panel),
/// which the previous mobile version didn't have at all (always just "Start").
class _MockTestTile extends ConsumerStatefulWidget {
  final TestItem test;
  final Color accentColor;
  final _SubjectTheme theme;

  const _MockTestTile({required this.test, required this.accentColor, required this.theme});

  @override
  ConsumerState<_MockTestTile> createState() => _MockTestTileState();
}

class _MockTestTileState extends ConsumerState<_MockTestTile> {
  bool _reviewOpen = false;
  bool _loadingReview = false;
  String? _reviewError;
  List<Map<String, dynamic>> _perQuestionFeedback = [];

  Future<void> _toggleReview() async {
    if (_reviewOpen) {
      setState(() => _reviewOpen = false);
      return;
    }
    setState(() => _reviewOpen = true);
    if (_perQuestionFeedback.isNotEmpty || _reviewError != null) {
      return; // already cached
    }
    final studentId = ref.read(sessionProvider).value?.userId ?? '';
    setState(() => _loadingReview = true);
    try {
      final res = await ref.read(studentApiServiceProvider).getTestReview(widget.test.id, studentId);
      if (!mounted) return;
      setState(() {
        _perQuestionFeedback = (res['perQuestionFeedback'] as List? ?? []).map((f) => Map<String, dynamic>.from(f as Map)).toList();
      });
    } catch (e) {
      if (!mounted) return;
      setState(() => _reviewError = e.toString().replaceFirst('Exception: ', ''));
    } finally {
      if (mounted) setState(() => _loadingReview = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final t = widget.test;
    return Container(
      margin: const EdgeInsets.symmetric(vertical: 8),
      padding: const EdgeInsets.all(14),
      decoration: BoxDecoration(
        color: AppColors.of(context).background,
        borderRadius: BorderRadius.circular(14),
        border: Border.all(color: AppColors.of(context).line),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Text(
            t.title,
            style: TextStyle(fontSize: 15, fontWeight: FontWeight.w800, color: AppColors.of(context).text),
          ),
          const SizedBox(height: 8),
          _buildAction(context),
          if (!t.attempted && t.windowStatus == 'open' && t.endAt != null)
            Padding(
              padding: const EdgeInsets.only(top: 2),
              child: Text(
                'Closes ${DateFormat('d MMM, h:mm a').format(t.endAt!.toLocal())}',
                style: TextStyle(fontSize: 10, color: AppColors.of(context).muted),
              ),
            ),
          if (_reviewOpen) ...[
            const SizedBox(height: 6),
            if (_loadingReview)
              const Padding(padding: EdgeInsets.symmetric(vertical: 6), child: SkeletonBox(height: 40))
            else if (_reviewError != null)
              Padding(
                padding: const EdgeInsets.only(bottom: 6),
                child: Text(_reviewError!, style: const TextStyle(fontSize: 11, color: AppColors.danger)),
              )
            else
              for (var i = 0; i < _perQuestionFeedback.length; i++) _ReviewRow(index: i, feedback: _perQuestionFeedback[i]),
          ],
        ],
      ),
    );
  }

  Widget _buildAction(BuildContext context) {
    final t = widget.test;
    if (t.attempted) {
      return _FramedTextButton(
        label: 'Completed (${t.lastScore ?? 0}%) ${_reviewOpen ? '\u25b4 Hide' : '\u25be Review'}',
        icon: Icons.fact_check_outlined,
        onPressed: _toggleReview,
      );
    }
    if (t.windowStatus == 'scheduled') {
      return Container(
        padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 6),
        decoration: BoxDecoration(color: HomeworkColors.of(context).surface(Color(0xFFFEF3C7)), borderRadius: BorderRadius.circular(999)),
        child: Text(
          t.startAt != null ? 'Opens ${DateFormat('d MMM, h:mm a').format(t.startAt!.toLocal())}' : 'Opens soon',
          style: TextStyle(color: HomeworkColors.of(context).accent(Color(0xFF92400E)), fontSize: 11, fontWeight: FontWeight.w700),
        ),
      );
    }
    if (t.windowStatus == 'expired') {
      return Container(
        padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 6),
        decoration: BoxDecoration(color: HomeworkColors.of(context).surface(Color(0xFFFEE2E2)), borderRadius: BorderRadius.circular(999)),
        child: Text(
          'Expired',
          style: TextStyle(color: HomeworkColors.of(context).accent(Color(0xFFB91C1C)), fontSize: 11, fontWeight: FontWeight.w700),
        ),
      );
    }
    return ElevatedButton.icon(
      onPressed: () => Navigator.of(context).push(MaterialPageRoute(builder: (_) => TestTakingScreen(test: t))),
      style: ElevatedButton.styleFrom(
        backgroundColor: AppColors.brand,
        foregroundColor: Colors.white,
        elevation: 4,
        minimumSize: const Size(0, 44),
      ),
      icon: const Icon(Icons.play_arrow_rounded, size: 20),
      label: const Text('Start'),
    );
  }
}

class _ReviewRow extends StatelessWidget {
  final int index;
  final Map<String, dynamic> feedback;

  const _ReviewRow({required this.index, required this.feedback});

  @override
  Widget build(BuildContext context) {
    final isCorrect = feedback['isCorrect'] == true;
    final text = feedback['text']?.toString() ?? '';
    final options = (feedback['options'] as List?)?.map((o) => o.toString()).toList() ?? const <String>[];
    final selected = (feedback['selectedOption'] as num?)?.toInt() ?? -1;
    final correct = (feedback['correctOption'] as num?)?.toInt() ?? -1;
    return Container(
      margin: const EdgeInsets.only(bottom: 6),
      padding: const EdgeInsets.all(8),
      decoration: BoxDecoration(
        color: isCorrect ? const Color(0xFF22C55E).withValues(alpha: 0.08) : const Color(0xFFEF4444).withValues(alpha: 0.08),
        border: Border.all(color: (isCorrect ? const Color(0xFF22C55E) : const Color(0xFFEF4444)).withValues(alpha: 0.25)),
        borderRadius: BorderRadius.circular(8),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Text(
            '${index + 1}. $text',
            style: TextStyle(fontSize: 12, fontWeight: FontWeight.w700, color: HomeworkColors.of(context).text(Color(0xFF1F2347))),
          ),
          const SizedBox(height: 4),
          Text(
            'Your answer: ${selected >= 0 && selected < options.length ? options[selected] : 'Not answered'} ${isCorrect ? '\u2713' : '\u2717'}',
            style: TextStyle(fontSize: 11, color: HomeworkColors.of(context).text(Color(0xFF374151))),
          ),
          if (!isCorrect)
            Padding(
              padding: const EdgeInsets.only(top: 2),
              child: Text(
                'Correct answer: ${correct >= 0 && correct < options.length ? options[correct] : '\u2014'}',
                style: TextStyle(fontSize: 11, color: HomeworkColors.of(context).accent(Color(0xFF047857))),
              ),
            ),
        ],
      ),
    );
  }
}

class _SubjectPillChip extends StatelessWidget {
  final String label;
  final bool active;
  final int notifyCount;
  final VoidCallback onTap;

  const _SubjectPillChip({required this.label, required this.active, this.notifyCount = 0, required this.onTap});

  @override
  Widget build(BuildContext context) {
    final theme = _subjectTheme(label);
    final accent = _subjectAccent(label);
    final iconColor = SubjectPalette.colorFor(label);
    final frameColor = active ? accent.withValues(alpha: 0.8) : const Color(0xFF46464E).withValues(alpha: 0.4);
    return Semantics(
      button: true,
      selected: active,
      child: PressableScale(
        onTap: onTap,
        child: Container(
          padding: const EdgeInsets.fromLTRB(6, 6, 14, 6),
          decoration: BoxDecoration(
            color: active ? Color.alphaBlend(theme.color.withValues(alpha: 0.08), AppColors.of(context).card) : AppColors.of(context).card,
            borderRadius: BorderRadius.circular(14),
            border: Border.all(color: frameColor, width: 1.5),
            boxShadow: [
              BoxShadow(
                color: Colors.black.withValues(alpha: active ? 0.1 : 0.16),
                blurRadius: 10,
                offset: const Offset(0, 4),
              ),
              if (active) BoxShadow(color: accent.withValues(alpha: 0.32), blurRadius: 8),
            ],
          ),
          child: Row(
            mainAxisSize: MainAxisSize.min,
            children: [
              Container(
                width: 28,
                height: 28,
                decoration: BoxDecoration(
                  color: active ? theme.color.withValues(alpha: 0.1) : HomeworkColors.of(context).surface(Color(0xFFF3F4F6)),
                  borderRadius: BorderRadius.circular(8),
                ),
                alignment: Alignment.center,
                child: Icon(_subjectIconData(label), size: 16, color: HomeworkColors.of(context).accent(iconColor)),
              ),
              const SizedBox(width: 8),
              Text(
                label,
                style: TextStyle(
                  fontSize: 13,
                  fontWeight: active ? FontWeight.w700 : FontWeight.w600,
                  color: active ? HomeworkColors.of(context).accent(theme.color) : HomeworkColors.of(context).text(Color(0xFF4B5563)),
                ),
              ),
              if (notifyCount > 0) ...[
                const SizedBox(width: 6),
                Container(
                  padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 1),
                  decoration: const BoxDecoration(color: Color(0xFFEF4444), shape: BoxShape.circle),
                  constraints: const BoxConstraints(minWidth: 18),
                  alignment: Alignment.center,
                  child: Text(
                    '$notifyCount',
                    style: const TextStyle(fontSize: 10, fontWeight: FontWeight.w800, color: Colors.white),
                  ),
                ),
              ],
            ],
          ),
        ),
      ),
    );
  }
}

class _FilterPill extends StatelessWidget {
  final String label;
  final bool active;
  final Color activeColor;
  final Color inactiveBg;
  final Color inactiveColor;
  final VoidCallback onTap;

  const _FilterPill({
    required this.label,
    required this.active,
    required this.activeColor,
    required this.inactiveBg,
    required this.inactiveColor,
    required this.onTap,
  });

  @override
  Widget build(BuildContext context) {
    return Semantics(
      button: true,
      selected: active,
      child: PressableScale(
        onTap: onTap,
        child: Container(
          padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 7),
          decoration: BoxDecoration(
            color: active ? activeColor : HomeworkColors.of(context).surface(inactiveBg),
            borderRadius: BorderRadius.circular(999),
            border: Border.all(color: active ? activeColor : AppColors.of(context).line),
            boxShadow: active ? _frame3dShadow(alpha: 0.12, blur: 6) : [],
          ),
          constraints: const BoxConstraints(minHeight: 44),
          child: Text(
            label,
            style: TextStyle(
              fontSize: 12,
              fontWeight: FontWeight.w700,
              color: active ? Colors.white : HomeworkColors.of(context).accent(inactiveColor),
            ),
          ),
        ),
      ),
    );
  }
}

class _HistoryResultCard extends StatelessWidget {
  final HomeworkItem homework;

  const _HistoryResultCard({required this.homework});

  @override
  Widget build(BuildContext context) {
    final st = homeworkState(homework);
    final isSubmitted = st.submitted;
    return Container(
      margin: const EdgeInsets.only(bottom: 8),
      padding: const EdgeInsets.all(12),
      decoration: BoxDecoration(
        color: isSubmitted ? HomeworkColors.of(context).surface(Color(0xFFF0FDF4)) : HomeworkColors.of(context).surface(Color(0xFFFFF1F2)),
        border: Border.all(color: isSubmitted ? const Color(0xFF16A34A) : const Color(0xFFDC2626), width: 2),
        borderRadius: BorderRadius.circular(10),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            children: [
              Expanded(
                child: Text(
                  homework.title,
                  style: TextStyle(fontWeight: FontWeight.w700, fontSize: 14, color: HomeworkColors.of(context).text(Color(0xFF111827))),
                ),
              ),
              Container(
                padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 3),
                decoration: BoxDecoration(
                  color: isSubmitted
                      ? HomeworkColors.of(context).surface(Color(0xFFDCFCE7))
                      : HomeworkColors.of(context).surface(Color(0xFFFEE2E2)),
                  borderRadius: BorderRadius.circular(999),
                ),
                child: Text(
                  isSubmitted ? '✅ Submitted' : '❌ Not submitted',
                  style: TextStyle(
                    fontSize: 11,
                    fontWeight: FontWeight.w700,
                    color: isSubmitted
                        ? HomeworkColors.of(context).accent(Color(0xFF16A34A))
                        : HomeworkColors.of(context).accent(Color(0xFFDC2626)),
                  ),
                ),
              ),
            ],
          ),
          if (homework.note != null && homework.note!.isNotEmpty) ...[
            const SizedBox(height: 6),
            Container(
              width: double.infinity,
              padding: const EdgeInsets.all(8),
              decoration: BoxDecoration(
                color: AppColors.of(context).card,
                border: Border.all(color: HomeworkColors.of(context).line(Color(0xFFE5E7EB))),
                borderRadius: BorderRadius.circular(6),
              ),
              child: Text(homework.note!, style: TextStyle(fontSize: 12, color: HomeworkColors.of(context).text(Color(0xFF374151)))),
            ),
          ],
        ],
      ),
    );
  }
}

class _HomeworkCard extends StatelessWidget {
  final HomeworkItem homework;
  final bool expandedTeacherInfo;
  final bool expandedSubmission;
  final bool expandedFeedback;
  final bool editingResubmit;
  final bool guided;
  final TextEditingController answerCtrl;
  final List<String> pendingAttachments;
  final bool uploading;
  final bool submitting;
  final String? info;
  final VoidCallback onToggleTeacherInfo;
  final VoidCallback onToggleSubmission;
  final VoidCallback onToggleFeedback;
  final VoidCallback onStartEditResubmit;
  final VoidCallback onCancelEditResubmit;
  final VoidCallback onPickImages;
  final VoidCallback onGuide;
  final void Function(String) onRemoveImage;
  final VoidCallback onSubmit;
  final VoidCallback onAskSam;

  const _HomeworkCard({
    required this.homework,
    required this.expandedTeacherInfo,
    required this.expandedSubmission,
    required this.expandedFeedback,
    required this.editingResubmit,
    required this.guided,
    required this.answerCtrl,
    required this.pendingAttachments,
    required this.uploading,
    required this.submitting,
    required this.info,
    required this.onToggleTeacherInfo,
    required this.onToggleSubmission,
    required this.onToggleFeedback,
    required this.onStartEditResubmit,
    required this.onCancelEditResubmit,
    required this.onPickImages,
    required this.onGuide,
    required this.onRemoveImage,
    required this.onSubmit,
    required this.onAskSam,
  });

  @override
  Widget build(BuildContext context) {
    final h = homework;
    final st = homeworkState(h);

    DateTime? lastSubmittedAt = h.lastAttemptAt != null
        ? DateTime.tryParse(h.lastAttemptAt!)
        : (h.submittedAt != null ? DateTime.tryParse(h.submittedAt!) : null);
    const resubmitWindow = Duration(hours: 1);
    final remainingResubmit = lastSubmittedAt != null
        ? (lastSubmittedAt.add(resubmitWindow).difference(DateTime.now()))
        : (st.submitted ? resubmitWindow : Duration.zero);
    final canResubmitWindow = st.submitted && remainingResubmit > Duration.zero;
    final canResubmit = canResubmitWindow && editingResubmit;
    final showForm = !st.submitted || canResubmit;

    // NOTE: a single BoxDecoration can't mix a borderRadius with per-side
    // border colors ("A borderRadius can only be given on borders with
    // uniform colors."). Fix: put the radius+shadow on the OUTER container
    // (uniform light border) and the colored accent stripe on an INNER
    // container's left BorderSide only (no radius there, so no restriction).
    return Container(
      margin: const EdgeInsets.only(bottom: 12),
      clipBehavior: Clip.antiAlias,
      decoration: BoxDecoration(
        borderRadius: BorderRadius.circular(18),
        border: Border.all(color: AppColors.of(context).line),
        boxShadow: [
          BoxShadow(
            color: Colors.black.withValues(alpha: AppColors.of(context).isDark ? 0.2 : 0.06),
            blurRadius: 14,
            offset: const Offset(0, 5),
          ),
        ],
      ),
      child: Container(
        padding: const EdgeInsets.all(14),
        decoration: BoxDecoration(
          color: AppColors.of(context).card,
          border: Border(left: BorderSide(color: st.color, width: 4)),
        ),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Row(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Expanded(child: Text(h.title, style: TextStyle(fontWeight: FontWeight.w800, fontSize: 16, color: AppColors.of(context).text))),
                if (!st.submitted && !h.submitted && h.submittedAt == null && h.id.isNotEmpty) ...[
                  const SizedBox(width: 8),
                  Consumer(builder: (context, ref, _) {
                    final access = ref.watch(examAccessProvider);
                    final allowed = access.hasValue && !access.value!.blocked;
                    return Tooltip(
                      message: allowed ? 'Get a hint or a concept story, not the answer' : 'Sam is unavailable while exam access is locked',
                      child: ElevatedButton.icon(
                        onPressed: allowed ? onAskSam : null,
                        icon: const Icon(Icons.psychology_alt_rounded, size: 17),
                        label: const Text('Ask Sam'),
                        style: ElevatedButton.styleFrom(
                          backgroundColor: const Color(0xFF4F46E5),
                          foregroundColor: Colors.white,
                          elevation: 4,
                          minimumSize: const Size(0, 44),
                          padding: const EdgeInsets.symmetric(horizontal: 10),
                          textStyle: const TextStyle(fontSize: 11, fontWeight: FontWeight.w700),
                          shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(14), side: BorderSide(color: AppColors.of(context).line)),
                        ),
                      ),
                    );
                  }),
                ],
              ],
            ),
            const SizedBox(height: 8),
            Wrap(
              crossAxisAlignment: WrapCrossAlignment.center,
              spacing: 8,
              runSpacing: 4,
              children: [
                for (final lt in h.lessonTitles)
                  Container(
                    padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 2),
                    decoration: BoxDecoration(
                      color: HomeworkColors.of(context).surface(Color(0xFFEEF2FF)),
                      borderRadius: BorderRadius.circular(999),
                    ),
                    child: Text(
                      '📖 $lt',
                      style: TextStyle(
                        fontSize: 10,
                        fontWeight: FontWeight.w600,
                        color: HomeworkColors.of(context).accent(Color(0xFF4338CA)),
                      ),
                    ),
                  ),
                Container(
                  padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 3),
                  decoration: BoxDecoration(color: HomeworkColors.of(context).surface(st.bg), borderRadius: BorderRadius.circular(999)),
                  child: Text(
                    st.label,
                    style: TextStyle(fontSize: 11, fontWeight: FontWeight.w700, color: HomeworkColors.of(context).accent(st.color)),
                  ),
                ),
              ],
            ),
            const SizedBox(height: 10),
            SizedBox(
              width: double.infinity,
              child: _FramedTextButton(
                label: expandedTeacherInfo ? 'Hide instructions' : 'View instructions',
                icon: Icons.description_outlined,
                onPressed: onToggleTeacherInfo,
              ),
            ),
            if (expandedTeacherInfo && h.note != null && h.note!.isNotEmpty) ...[
              const SizedBox(height: 4),
              Text(h.note!, style: TextStyle(color: HomeworkColors.of(context).text(Color(0xFF444444)), fontSize: 14, height: 1.5)),
            ],
            if (expandedTeacherInfo && h.attachmentUrls.isNotEmpty) ...[
              const SizedBox(height: 10),
              Text('📎 Teacher attachment:', style: TextStyle(fontSize: 11, color: HomeworkColors.of(context).muted(Color(0xFF888888)))),
              const SizedBox(height: 4),
              _ImageThumbRow(urls: h.attachmentUrls, borderColor: HomeworkColors.of(context).surface(Color(0xFFDDDDDD))),
            ],
            if (st.submitted && (h.latestAttachmentUrls.isNotEmpty || (h.latestAnswerText ?? '').isNotEmpty)) ...[
              const SizedBox(height: 10),
              SizedBox(
                width: double.infinity,
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    _FramedTextButton(
                      label: expandedSubmission ? 'Hide submission' : 'View submission',
                      icon: Icons.task_alt_rounded,
                      onPressed: onToggleSubmission,
                    ),
                    if (expandedSubmission) ...[
                      if (h.latestAttachmentUrls.isNotEmpty) ...[
                        Text(
                          '✅ Submitted images:',
                          style: TextStyle(fontSize: 11, color: HomeworkColors.of(context).accent(Color(0xFF166534))),
                        ),
                        const SizedBox(height: 6),
                        _ImageThumbRow(urls: h.latestAttachmentUrls, borderColor: const Color(0xFF16A34A), borderWidth: 2),
                      ],
                      if ((h.latestAnswerText ?? '').isNotEmpty) ...[
                        const SizedBox(height: 8),
                        Text(
                          h.latestAnswerText!,
                          style: TextStyle(fontSize: 12, color: HomeworkColors.of(context).text(Color(0xFF334155)), height: 1.5),
                        ),
                      ],
                    ],
                  ],
                ),
              ),
            ],
            if (showForm) ...[
              const SizedBox(height: 10),
              ValueListenableBuilder<TextEditingValue>(
                valueListenable: answerCtrl,
                builder: (context, value, _) => GuidedHighlight(
                  active: guided && value.text.trim().isEmpty && pendingAttachments.isEmpty && !uploading && !submitting,
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text(
                        'Your written answer',
                        style: TextStyle(fontSize: 12, color: HomeworkColors.of(context).text(Color(0xFF475569)), fontWeight: FontWeight.w600),
                      ),
                      Text('Write an answer, add photos, or do both.', style: TextStyle(fontSize: 11, color: AppColors.of(context).muted)),
                      const SizedBox(height: 6),
                      TextField(
                        controller: answerCtrl,
                        onTap: onGuide,
                        maxLines: 3,
                        decoration: InputDecoration(
                          hintText: 'Write your answer here (this will be visible to your teacher).',
                          border: OutlineInputBorder(borderRadius: BorderRadius.circular(8)),
                          filled: true,
                          fillColor: AppColors.of(context).card,
                        ),
                      ),
                      const SizedBox(height: 10),
                      _FramedTextButton(
                        label: uploading ? 'Uploading…' : 'Add photos',
                        icon: Icons.add_photo_alternate_outlined,
                        onPressed: uploading ? null : onPickImages,
                      ),
                    ],
                  ),
                ),
              ),
              if (pendingAttachments.isNotEmpty) ...[
                const SizedBox(height: 8),
                Wrap(
                  spacing: 8,
                  runSpacing: 8,
                  crossAxisAlignment: WrapCrossAlignment.center,
                  children: [
                    Text(
                      '${pendingAttachments.length} image(s) selected',
                      style: TextStyle(fontSize: 12, color: HomeworkColors.of(context).text(Color(0xFF666666))),
                    ),
                    _FramedTextButton(
                      label: 'Remove all',
                      onPressed: () {
                        for (final u in List<String>.from(pendingAttachments)) {
                          onRemoveImage(u);
                        }
                      },
                    ),
                  ],
                ),
                _ImageThumbRow(urls: pendingAttachments, borderColor: const Color(0xFF7C3AED), borderWidth: 2, onRemove: onRemoveImage),
              ],
              if (canResubmitWindow && editingResubmit) ...[
                const SizedBox(height: 6),
                Align(
                  alignment: Alignment.centerRight,
                  child: _FramedTextButton(label: 'Cancel edit', onPressed: onCancelEditResubmit),
                ),
              ],
              const SizedBox(height: 10),
              ValueListenableBuilder<TextEditingValue>(
                valueListenable: answerCtrl,
                builder: (context, value, _) => GuidedHighlight(
                  active: guided && (value.text.trim().isNotEmpty || pendingAttachments.isNotEmpty) && !uploading && !submitting,
                  child: SizedBox(
                    width: double.infinity,
                    child: ElevatedButton(
                      onPressed: submitting ? null : onSubmit,
                      style: ElevatedButton.styleFrom(
                        backgroundColor: AppColors.brand,
                        foregroundColor: Colors.white,
                        elevation: 5,
                        minimumSize: const Size.fromHeight(48),
                        padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 14),
                        shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(14)),
                      ),
                      child: submitting
                          ? const SizedBox(height: 18, width: 18, child: CircularProgressIndicator(strokeWidth: 2, color: Colors.white))
                          : Text(
                              canResubmit ? 'Resubmit' : 'Submit',
                              style: const TextStyle(color: Colors.white, fontWeight: FontWeight.w800, fontSize: 14),
                            ),
                    ),
                  ),
                ),
              ),
            ] else if (canResubmitWindow) ...[
              const SizedBox(height: 10),
              Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(
                    'Resubmit available for ${remainingResubmit.inMinutes} more minute${remainingResubmit.inMinutes == 1 ? '' : 's'}',
                    style: TextStyle(
                      fontSize: 12,
                      color: HomeworkColors.of(context).accent(Color(0xFF1D4ED8)),
                      fontWeight: FontWeight.w600,
                    ),
                  ),
                  const SizedBox(height: 8),
                  _FramedTextButton(label: 'Edit resubmission', onPressed: onStartEditResubmit),
                ],
              ),
            ],
            if (info != null && info!.isNotEmpty) ...[
              const SizedBox(height: 8),
              Text(info!, style: TextStyle(fontSize: 12, color: HomeworkColors.of(context).text(Color(0xFF475569)))),
            ],
            if ((h.grade != null || (h.feedback ?? '').isNotEmpty)) ...[
              const SizedBox(height: 10),
              Container(
                padding: const EdgeInsets.all(10),
                decoration: BoxDecoration(
                  color: HomeworkColors.of(context).surface(Color(0xFFEEF6FF)),
                  border: Border.all(color: HomeworkColors.of(context).line(Color(0xFFCFE0FF))),
                  borderRadius: BorderRadius.circular(8),
                ),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Wrap(
                      alignment: WrapAlignment.spaceBetween,
                      crossAxisAlignment: WrapCrossAlignment.center,
                      spacing: 12,
                      runSpacing: 8,
                      children: [
                        Text(
                          'Teacher feedback',
                          style: TextStyle(
                            fontSize: 12,
                            fontWeight: FontWeight.w700,
                            color: HomeworkColors.of(context).accent(Color(0xFF1D4ED8)),
                          ),
                        ),
                        _FramedTextButton(
                          label: expandedFeedback ? 'Hide feedback' : 'Show feedback',
                          onPressed: onToggleFeedback,
                          icon: Icons.chat_bubble_outline_rounded,
                        ),
                      ],
                    ),
                    if (expandedFeedback) ...[
                      if (h.grade != null)
                        Text(
                          'Grade: ${h.grade}/100',
                          style: TextStyle(fontSize: 12, color: HomeworkColors.of(context).text(Color(0xFF1F2937))),
                        ),
                      if ((h.feedback ?? '').isNotEmpty)
                        TutorMessage(
                          text: h.feedback!,
                          style: TextStyle(fontSize: 12, color: HomeworkColors.of(context).text(Color(0xFF374151)), height: 1.4),
                        ),
                    ],
                  ],
                ),
              ),
            ],
            const SizedBox(height: 8),
            Text(
              [if (h.startAt != null) '📅 Start: ${_fmt(h.startAt)}', if (h.dueAt != null) '⏰ Due: ${_fmt(h.dueAt)}'].join('   '),
              style: TextStyle(fontSize: 11, color: HomeworkColors.of(context).muted(Color(0xFF888888))),
            ),
            if (!st.submitted && st.overdue) ...[
              const SizedBox(height: 6),
              Text(
                '⚠ Not submitted yet — ${st.expired ? 'hidden after 3 overdue days' : 'submit before it disappears'}',
                style: TextStyle(color: HomeworkColors.of(context).accent(Color(0xFFB91C1C)), fontSize: 12, fontWeight: FontWeight.w600),
              ),
            ],
          ],
        ),
      ),
    );
  }

  String _fmt(String? iso) {
    final d = iso == null ? null : DateTime.tryParse(iso);
    if (d == null) return '-';
    return '${d.day}/${d.month}/${d.year}';
  }
}

class _ImageThumbRow extends StatelessWidget {
  final List<String> urls;
  final Color borderColor;
  final double borderWidth;
  final void Function(String)? onRemove;

  const _ImageThumbRow({required this.urls, required this.borderColor, this.borderWidth = 1, this.onRemove});

  @override
  Widget build(BuildContext context) {
    final resolvedUrls = urls.map(resolveAttachmentUrl).toList();
    return Wrap(
      spacing: 8,
      runSpacing: 8,
      children: [
        for (var i = 0; i < urls.length; i++)
          Stack(
            clipBehavior: Clip.none,
            children: [
              GestureDetector(
                onTap: () => showImageLightbox(context, resolvedUrls, i),
                child: ClipRRect(
                  borderRadius: BorderRadius.circular(6),
                  child: Container(
                    decoration: BoxDecoration(
                      border: Border.all(color: borderColor, width: borderWidth),
                    ),
                    child: Image.network(
                      resolvedUrls[i],
                      width: 64,
                      height: 64,
                      fit: BoxFit.cover,
                      errorBuilder: (_, _, _) =>
                          Container(width: 64, height: 64, color: HomeworkColors.of(context).surface(Color(0xFFEEEEEE))),
                    ),
                  ),
                ),
              ),
              if (onRemove != null)
                Positioned(
                  top: -6,
                  right: -6,
                  child: GestureDetector(
                    onTap: () => onRemove!(urls[i]),
                    child: Container(
                      width: 18,
                      height: 18,
                      decoration: const BoxDecoration(color: Color(0xFFEF4444), shape: BoxShape.circle),
                      alignment: Alignment.center,
                      child: const Icon(Icons.close_rounded, size: 12, color: Colors.white),
                    ),
                  ),
                ),
            ],
          ),
      ],
    );
  }
}

/// Shown for a syllabus subject that has no registered teacher yet; Units,
/// AI Tutor and games for the subject keep working from its curriculum.
class _TeacherNotAssignedNotice extends StatelessWidget {
  const _TeacherNotAssignedNotice({required this.subject});

  final String subject;

  @override
  Widget build(BuildContext context) {
    final dark = Theme.of(context).brightness == Brightness.dark;
    return Semantics(
      liveRegion: true,
      child: Container(
        margin: const EdgeInsets.only(top: 8),
        padding: const EdgeInsets.all(12),
        decoration: BoxDecoration(
          color: dark ? const Color(0xFF2A2342) : const Color(0xFFF5F3FF),
          borderRadius: BorderRadius.circular(12),
          border: Border.all(color: dark ? const Color(0xFF5B4B8A) : const Color(0xFFC4B5FD)),
        ),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Text('Teacher not assigned yet',
                style: TextStyle(fontWeight: FontWeight.w700, fontSize: 13, color: dark ? const Color(0xFFE9E3FF) : const Color(0xFF4C1D95))),
            const SizedBox(height: 4),
            Text(
              'New homework for $subject will appear here once your school assigns a teacher. '
              'You can still learn with the AI Tutor, games and Units.',
              style: TextStyle(fontSize: 13, height: 1.4, color: dark ? const Color(0xFFCFC6F0) : const Color(0xFF5B3A9E)),
            ),
          ],
        ),
      ),
    );
  }
}
