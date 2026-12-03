import 'package:flutter/material.dart';
import 'package:intl/intl.dart';

class TimetableWeek extends StatelessWidget {
  final List<Map<String, dynamic>> days;
  final void Function(Map<String, dynamic> day)? onEdit;
  final void Function(Map<String, dynamic> day, String subject)? onDropSubject;

  const TimetableWeek({
    super.key,
    required this.days,
    this.onEdit,
    this.onDropSubject,
  });

  @override
  Widget build(BuildContext context) {
    const colors = [
      Color(0xFFE9E5FF), Color(0xFFDDF5E8), Color(0xFFFFF1CF),
      Color(0xFFF9E5F4), Color(0xFFDDF1FF), Color(0xFFFFE8D8),
      Color(0xFFE8E8FF),
    ];
    return SingleChildScrollView(
      scrollDirection: Axis.horizontal,
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          for (var index = 0; index < days.length; index++)
            Padding(
              padding: const EdgeInsets.only(right: 10),
              child: DragTarget<String>(
                onWillAcceptWithDetails: (_) =>
                    onDropSubject != null && days[index]['inPeriod'] == true,
                onAcceptWithDetails: (details) =>
                    onDropSubject?.call(days[index], details.data),
                builder: (context, candidates, _) {
                  final day = days[index];
                  final date = DateTime.parse(day['date'] as String);
                  final slots = (day['slots'] as List).cast<Map>();
                  return Container(
                    width: 158,
                    padding: const EdgeInsets.all(10),
                    decoration: BoxDecoration(
                      color: colors[index % colors.length],
                      borderRadius: BorderRadius.circular(20),
                      border: Border.all(
                        color: candidates.isNotEmpty
                            ? const Color(0xFF6846CE)
                            : const Color(0xFFB4A3DA),
                        width: candidates.isNotEmpty ? 3 : 1.5,
                      ),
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
                        if (onEdit != null && day['inPeriod'] == true)
                          TextButton.icon(
                            onPressed: () => onEdit!(day),
                            icon: const Icon(Icons.edit_outlined, size: 16),
                            label: const Text('Edit day'),
                          ),
                        if (onEdit != null && day['scope'] != null && day['scope'] != 'year')
                          Text('Temporary ${day['scope']} schedule',
                              textAlign: TextAlign.center,
                              style: const TextStyle(color: Color(0xFF615377), fontSize: 10)),
                      ],
                    ),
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
    padding: const EdgeInsets.all(20),
    decoration: BoxDecoration(
      borderRadius: BorderRadius.circular(24),
      gradient: const LinearGradient(colors: [Color(0xFF34215F), Color(0xFF6748B8), Color(0xFFAD4D91)]),
    ),
    child: Column(children: [
      const Icon(Icons.auto_awesome_rounded, color: Color(0xFFFFE88A), size: 28),
      const SizedBox(height: 4),
      Text(title, textAlign: TextAlign.center, style: const TextStyle(color: Colors.white, fontSize: 23, fontWeight: FontWeight.w900)),
      const SizedBox(height: 4),
      Text(subtitle, textAlign: TextAlign.center, style: const TextStyle(color: Color(0xFFEFE6FF))),
      if (className != null) ...[
        const SizedBox(height: 10),
        Container(
          padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 5),
          decoration: BoxDecoration(color: const Color(0xFFFFE58B), borderRadius: BorderRadius.circular(12)),
          child: Text(className!, style: const TextStyle(color: Color(0xFF38245E), fontWeight: FontWeight.w800)),
        ),
      ],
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
