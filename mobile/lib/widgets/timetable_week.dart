import 'package:flutter/material.dart';
import 'package:intl/intl.dart';

import 'guided_highlight.dart';

class TimetableWeek extends StatefulWidget {
  final List<Map<String, dynamic>> days;
  final void Function(Map<String, dynamic> day)? onEdit;
  final bool highlightToday;

  const TimetableWeek({
    super.key,
    required this.days,
    this.onEdit,
    this.highlightToday = false,
  });

  @override
  State<TimetableWeek> createState() => _TimetableWeekState();
}

class _TimetableWeekState extends State<TimetableWeek> {
  static const _dayWidth = 158.0;
  static const _dayGap = 10.0;
  final _scrollController = ScrollController();

  String get _today => DateFormat('yyyy-MM-dd')
      .format(DateTime.now().toUtc().add(const Duration(hours: 5, minutes: 30)));

  void _showToday() {
    final today = _today;
    final index = widget.highlightToday
        ? widget.days.indexWhere((day) => day['date'] == today)
        : -1;
    if (index < 0) return;
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (!mounted || !_scrollController.hasClients || !widget.highlightToday ||
          index >= widget.days.length || widget.days[index]['date'] != today) {
        return;
      }
      final position = _scrollController.position;
      final offset = index * (_dayWidth + _dayGap) -
          (position.viewportDimension - _dayWidth) / 2;
      _scrollController.jumpTo(offset.clamp(0.0, position.maxScrollExtent));
    });
  }

  @override
  void initState() {
    super.initState();
    _showToday();
  }

  @override
  void didUpdateWidget(covariant TimetableWeek oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (widget.highlightToday != oldWidget.highlightToday ||
        widget.days.map((day) => day['date']).join(',') !=
            oldWidget.days.map((day) => day['date']).join(',')) {
      _showToday();
    }
  }

  @override
  void dispose() {
    _scrollController.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final days = widget.days;
    final today = widget.highlightToday ? _today : null;
    const colors = [
      Color(0xFFE9E5FF), Color(0xFFDDF5E8), Color(0xFFFFF1CF),
      Color(0xFFF9E5F4), Color(0xFFDDF1FF), Color(0xFFFFE8D8),
      Color(0xFFE8E8FF),
    ];
    return SingleChildScrollView(
      controller: _scrollController,
      scrollDirection: Axis.horizontal,
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          for (var index = 0; index < days.length; index++)
            Padding(
              padding: const EdgeInsets.only(right: 10),
              child: Builder(
                builder: (context) {
                  final day = days[index];
                  final date = DateTime.parse(day['date'] as String);
                  final slots = (day['slots'] as List).cast<Map>();
                  final isToday = day['date'] == today;
                  final card = Container(
                    padding: const EdgeInsets.all(10),
                    decoration: BoxDecoration(
                      color: colors[index % colors.length],
                      borderRadius: BorderRadius.circular(20),
                      border: Border.all(color: const Color(0xFFB4A3DA), width: 1.5),
                    ),
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.stretch,
                      children: [
                        const Icon(Icons.star_rounded, color: Color(0xFF8A61C6), size: 25),
                        Text(DateFormat.EEEE().format(date),
                            textAlign: TextAlign.center,
                            style: const TextStyle(color: Color(0xFF302448), fontWeight: FontWeight.w900)),
                        Text(DateFormat.MMMd().format(date),
                            textAlign: TextAlign.center,
                            style: const TextStyle(color: Color(0xFF615377), fontSize: 11)),
                        if (isToday)
                          const Text('Today',
                              textAlign: TextAlign.center,
                              style: TextStyle(color: Color(0xFF5131A1), fontWeight: FontWeight.w900, fontSize: 11)),
                        const SizedBox(height: 8),
                        if (day['inPeriod'] != true)
                          const Text('Outside school period', style: TextStyle(color: Color(0xFF615377), fontSize: 12))
                        else if (slots.isEmpty)
                          const Text('No classes scheduled', style: TextStyle(color: Color(0xFF615377), fontSize: 12))
                        else
                          for (final slot in slots)
                            Container(
                              margin: const EdgeInsets.only(bottom: 6),
                              padding: const EdgeInsets.all(9),
                              decoration: BoxDecoration(color: Colors.white, borderRadius: BorderRadius.circular(10)),
                              child: Column(
                                crossAxisAlignment: CrossAxisAlignment.start,
                                children: [
                                  Text('${slot['start']} – ${slot['end']}', style: const TextStyle(color: Color(0xFF67597E), fontSize: 10)),
                                  const SizedBox(height: 3),
                                  Text('${slot['subject']}', style: const TextStyle(color: Color(0xFF302448), fontWeight: FontWeight.w800)),
                                ],
                              ),
                            ),
                        if (widget.onEdit != null && day['inPeriod'] == true)
                          TextButton.icon(
                            onPressed: () => widget.onEdit!(day),
                            icon: const Icon(Icons.edit_outlined, size: 16),
                            label: const Text('Edit day'),
                          ),
                        if (widget.onEdit != null && day['scope'] != null && day['scope'] != 'year')
                          Text('Temporary ${day['scope']} schedule',
                              textAlign: TextAlign.center,
                              style: const TextStyle(color: Color(0xFF615377), fontSize: 10)),
                      ],
                    ),
                  );
                  return SizedBox(
                    width: _dayWidth,
                    child: isToday
                        ? GuidedHighlight(key: ValueKey('timetable-today-${day['date']}'), active: true, child: card)
                        : card,
                  );
                },
              ),
            ),
        ],
      ),
    );
  }
}

class TimetableHeading extends StatelessWidget {
  final String title;
  final String subtitle;
  final String? className;

  const TimetableHeading({super.key, required this.title, required this.subtitle, this.className});

  @override
  Widget build(BuildContext context) => Container(
    width: double.infinity,
    padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 8),
    decoration: BoxDecoration(
      borderRadius: BorderRadius.circular(24),
      gradient: const LinearGradient(colors: [Color(0xFF34215F), Color(0xFF6748B8), Color(0xFFAD4D91)]),
    ),
    child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
      Row(children: [
        const Icon(Icons.auto_awesome_rounded, color: Color(0xFFFFE88A), size: 20),
        const SizedBox(width: 6),
        Expanded(child: Text(title, style: const TextStyle(color: Colors.white, fontSize: 16, fontWeight: FontWeight.w900))),
        if (className != null) ...[
          const SizedBox(width: 8),
          ConstrainedBox(
            constraints: const BoxConstraints(maxWidth: 80),
            child: Container(
              padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 4),
              decoration: BoxDecoration(color: const Color(0xFFFFE58B), borderRadius: BorderRadius.circular(12)),
              child: Text(className!, textAlign: TextAlign.center, style: const TextStyle(color: Color(0xFF38245E), fontSize: 11, fontWeight: FontWeight.w800)),
            ),
          ),
        ],
      ]),
      Text(subtitle, style: const TextStyle(color: Color(0xFFEFE6FF), fontSize: 11)),
    ]),
  );
}

class TimetableDateControls extends StatelessWidget {
  final String date;
  final String startDate;
  final String endDate;
  final ValueChanged<String> onDate;

  const TimetableDateControls({
    super.key,
    required this.date,
    required this.startDate,
    required this.endDate,
    required this.onDate,
  });

  @override
  Widget build(BuildContext context) {
    final selected = DateTime.parse(date);
    final first = DateTime.parse(startDate);
    final last = DateTime.parse(endDate);
    void move(int days) {
      final next = DateTime(selected.year, selected.month, selected.day + days);
      final bounded = next.isBefore(first) ? first : next.isAfter(last) ? last : next;
      onDate(DateFormat('yyyy-MM-dd').format(bounded));
    }

    return Row(mainAxisAlignment: MainAxisAlignment.center, children: [
      IconButton(
        tooltip: 'Previous week',
        onPressed: date == startDate ? null : () => move(-7),
        icon: const Icon(Icons.chevron_left_rounded),
      ),
      Flexible(
        child: OutlinedButton.icon(
          icon: const Icon(Icons.calendar_today_outlined, size: 17),
          label: Text(DateFormat.yMMMd().format(selected)),
          onPressed: () async {
            final picked = await showDatePicker(context: context, initialDate: selected, firstDate: first, lastDate: last);
            if (picked != null) onDate(DateFormat('yyyy-MM-dd').format(picked));
          },
        ),
      ),
      IconButton(
        tooltip: 'Next week',
        onPressed: date == endDate ? null : () => move(7),
        icon: const Icon(Icons.chevron_right_rounded),
      ),
    ]);
  }
}
