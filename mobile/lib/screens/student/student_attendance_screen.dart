import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:intl/intl.dart';

import '../../state/student_providers.dart';
import '../../theme/app_colors.dart';
import '../../widgets/section_card.dart';
import '../../widgets/student_page_refresh.dart';
export '../../state/student_providers.dart' show studentAttendanceProvider;

class StudentAttendanceScreen extends ConsumerWidget {
  const StudentAttendanceScreen({super.key});

  String _date(Object? value) =>
      DateFormat.yMMMd().format(DateTime.parse(value.toString()));

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final snapshot = ref.watch(studentAttendanceProvider);
    return StudentPageRefresh(
      providers: [studentAttendanceProvider],
      child: Scaffold(
      appBar: AppBar(title: const Text('My attendance')),
      body: RefreshIndicator(
        onRefresh: () async {
          ref.invalidate(studentAttendanceProvider);
          await ref
              .read(studentAttendanceProvider.future)
              .then<void>((_) {}, onError: (Object _) {});
        },
        child: ListView(
          physics: const AlwaysScrollableScrollPhysics(),
          padding: const EdgeInsets.all(16),
          children: [
            snapshot.when(
              loading: () => const SkeletonBox(height: 180),
              error: (error, _) => Column(
                children: [
                  ErrorInline(
                    message: error.toString().replaceFirst('Exception: ', ''),
                  ),
                  TextButton(
                    onPressed: () => ref.invalidate(studentAttendanceProvider),
                    child: const Text('Try again'),
                  ),
                ],
              ),
              data: (data) {
                final period = data['period'] as Map?;
                final score = data['percentage'] as num?;
                final records = (data['records'] as List).cast<Map>();
                return Column(
                  crossAxisAlignment: CrossAxisAlignment.stretch,
                  children: [
                    Container(
                      padding: const EdgeInsets.all(18),
                      decoration: BoxDecoration(
                        gradient: const LinearGradient(colors: [
                          Color(0xFF34215F), Color(0xFF6046B5), Color(0xFFAD4D91),
                        ]),
                        borderRadius: BorderRadius.circular(20),
                      ),
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          const Text('YOUR SCHOOL JOURNEY', style: TextStyle(
                            color: Color(0xFFE6DEFF), fontSize: 10,
                            letterSpacing: 1.1, fontWeight: FontWeight.w800,
                          )),
                          const SizedBox(height: 4),
                          Text('Attendance overview',
                              style: Theme.of(context).textTheme.titleLarge?.copyWith(
                                color: Colors.white, fontWeight: FontWeight.w800,
                              )),
                          if (period != null)
                            Text(
                              '${_date(period['startDate'])} – ${_date(period['endDate'])}',
                              style: const TextStyle(color: Color(0xFFF0E8FF)),
                            ),
                          const SizedBox(height: 8),
                          Text(
                            score == null
                                ? '—'
                                : '${score.toStringAsFixed(score % 1 == 0 ? 0 : 1)}%',
                            style: Theme.of(context).textTheme.displaySmall
                                ?.copyWith(
                                  color: Colors.white,
                                  fontWeight: FontWeight.w800,
                                ),
                          ),
                          if (score != null) ...[
                            ClipRRect(
                              borderRadius: BorderRadius.circular(8),
                              child: LinearProgressIndicator(
                                value: score / 100,
                                color: const Color(0xFFA7FFCF),
                                backgroundColor: Colors.white24,
                              ),
                            ),
                            const SizedBox(height: 10),
                            Text(
                              '${data['presentDays']} present · ${data['absentDays']} absent · ${data['recordedDays']} recorded days',
                              style: const TextStyle(color: Colors.white),
                            ),
                          ] else
                            Text(
                              period == null
                                  ? 'Your school has not set the attendance period yet.'
                                  : 'No saved attendance for you in this period yet.',
                              style: const TextStyle(color: Colors.white),
                            ),
                          const SizedBox(height: 8),
                          const Text('Only saved roll-call days count.',
                              style: TextStyle(color: Color(0xFFF0E8FF))),
                        ],
                      ),
                    ),
                    if (period != null) ...[
                      const SizedBox(height: 12),
                      _AttendanceCalendar(
                        key: ValueKey('${period['startDate']}-${period['endDate']}'),
                        period: period,
                        records: records,
                      ),
                    ],
                  ],
                );
              },
            ),
          ],
        ),
      ),
    ));
  }
}

class _AttendanceCalendar extends StatefulWidget {
  final Map period;
  final List<Map> records;

  const _AttendanceCalendar({super.key, required this.period, required this.records});

  @override
  State<_AttendanceCalendar> createState() => _AttendanceCalendarState();
}

class _AttendanceCalendarState extends State<_AttendanceCalendar> {
  late DateTime _month;

  DateTime get _first {
    final date = DateTime.parse(widget.period['startDate'] as String);
    return DateTime(date.year, date.month);
  }

  DateTime get _last {
    final date = DateTime.parse(widget.period['endDate'] as String);
    return DateTime(date.year, date.month);
  }

  @override
  void initState() {
    super.initState();
    var latest = '';
    for (final record in widget.records) {
      final date = record['date'] as String;
      if (date.compareTo(latest) > 0) latest = date;
    }
    final date = latest.isEmpty
        ? DateTime.now().toUtc().add(const Duration(hours: 5, minutes: 30))
        : DateTime.parse(latest);
    final initial = DateTime(date.year, date.month);
    _month = initial.isBefore(_first) ? _first : initial.isAfter(_last) ? _last : initial;
  }

  @override
  Widget build(BuildContext context) {
    final palette = AppColors.of(context);
    final firstDay = DateTime(_month.year, _month.month);
    final offset = firstDay.weekday - 1;
    final count = DateTime(_month.year, _month.month + 1, 0).day;
    final rows = (offset + count + 6) ~/ 7;
    final marks = <String, bool>{
      for (final record in widget.records)
        record['date'] as String: record['present'] as bool,
    };
    final start = widget.period['startDate'] as String;
    final end = widget.period['endDate'] as String;
    return SectionCard(
      padding: const EdgeInsets.all(14),
      child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
        Row(children: [
          Expanded(child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
            Text('Attendance history', style: Theme.of(context).textTheme.titleMedium?.copyWith(fontWeight: FontWeight.w800)),
            Text('Your days at a glance', style: TextStyle(color: palette.muted, fontSize: 12)),
          ])),
          const Icon(Icons.auto_awesome_rounded, color: Color(0xFF9B78E5)),
        ]),
        Row(mainAxisAlignment: MainAxisAlignment.spaceBetween, children: [
          IconButton(
            tooltip: 'Previous attendance month',
            onPressed: _month.isAfter(_first) ? () => setState(() => _month = DateTime(_month.year, _month.month - 1)) : null,
            icon: const Icon(Icons.chevron_left_rounded),
          ),
          Flexible(child: Text(DateFormat.yMMMM().format(_month),
              textAlign: TextAlign.center, style: const TextStyle(fontWeight: FontWeight.w800))),
          IconButton(
            tooltip: 'Next attendance month',
            onPressed: _month.isBefore(_last) ? () => setState(() => _month = DateTime(_month.year, _month.month + 1)) : null,
            icon: const Icon(Icons.chevron_right_rounded),
          ),
        ]),
        Table(children: [
          TableRow(children: [
            for (final label in const ['M', 'T', 'W', 'T', 'F', 'S', 'S'])
              Center(child: Text(label, style: TextStyle(color: palette.muted, fontWeight: FontWeight.w700, fontSize: 11))),
          ]),
          for (var row = 0; row < rows; row++)
            TableRow(children: [
              for (var column = 0; column < 7; column++)
                _dayCell(context, row * 7 + column - offset + 1, count, marks, start, end),
            ]),
        ]),
        const SizedBox(height: 12),
        Wrap(spacing: 14, runSpacing: 6, children: [
          _legend(Icons.check_rounded, const Color(0xFF16844E), 'Present'),
          _legend(Icons.close_rounded, const Color(0xFFBE344B), 'Absent'),
          _legend(Icons.remove_rounded, palette.muted, 'Not recorded'),
        ]),
      ]),
    );
  }

  Widget _dayCell(BuildContext context, int day, int count, Map<String, bool> marks, String start, String end) {
    if (day < 1 || day > count) return const SizedBox.shrink();
    final date = DateTime(_month.year, _month.month, day);
    final iso = DateFormat('yyyy-MM-dd').format(date);
    final mark = marks[iso];
    final outside = iso.compareTo(start) < 0 || iso.compareTo(end) > 0;
    final dark = AppColors.of(context).isDark;
    final color = mark == null ? AppColors.of(context).muted
        : mark ? (dark ? const Color(0xFF87E9AD) : const Color(0xFF11683D))
        : (dark ? const Color(0xFFFFADB6) : const Color(0xFFAA2639));
    final background = mark == null ? AppColors.of(context).brandSoft
        : mark ? (dark ? const Color(0xFF174E39) : const Color(0xFFDEF7E9))
        : (dark ? const Color(0xFF602E3E) : const Color(0xFFFFEAEB));
    final status = outside ? 'Outside school period' : mark == null ? 'Not recorded' : mark ? 'Present' : 'Absent';
    return Semantics(
      label: '${DateFormat.yMMMd().format(date)}: $status',
      excludeSemantics: true,
      child: Opacity(
        opacity: outside ? .4 : 1,
        child: Container(
          margin: const EdgeInsets.all(2),
          constraints: const BoxConstraints(minHeight: 46),
          decoration: BoxDecoration(color: background, borderRadius: BorderRadius.circular(9)),
          child: Column(mainAxisAlignment: MainAxisAlignment.center, children: [
            FittedBox(fit: BoxFit.scaleDown, child: Text('$day', style: TextStyle(color: color, fontSize: 12, fontWeight: FontWeight.w700))),
            if (mark != null) Icon(mark ? Icons.check_rounded : Icons.close_rounded, color: color, size: 16),
          ]),
        ),
      ),
    );
  }

  Widget _legend(IconData icon, Color color, String text) => Row(
    mainAxisSize: MainAxisSize.min,
    children: [
      Icon(icon, size: 16, color: color),
      const SizedBox(width: 3),
      Flexible(child: Text(text, style: const TextStyle(fontSize: 11))),
    ],
  );
}
