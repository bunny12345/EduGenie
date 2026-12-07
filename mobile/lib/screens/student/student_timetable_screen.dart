import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../state/student_providers.dart';
import '../../widgets/section_card.dart';
import '../../widgets/timetable_week.dart';

class StudentTimetableScreen extends ConsumerStatefulWidget {
  const StudentTimetableScreen({super.key});

  @override
  ConsumerState<StudentTimetableScreen> createState() => _StudentTimetableScreenState();
}

class _StudentTimetableScreenState extends ConsumerState<StudentTimetableScreen> {
  Map<String, dynamic>? _data;
  String? _error;
  String? _date;
  int _request = 0;

  @override
  void initState() {
    super.initState();
    _data = ref.read(studentTimetableProvider(null)).value;
    _load();
  }

  Future<void> _load({String? date}) async {
    final request = ++_request;
    final provider = studentTimetableProvider(date);
    final previous = ref.read(provider);
    setState(() {
      _data = previous.value;
      _error = null;
      _date = date;
    });
    try {
      if (!previous.isLoading && (previous.hasValue || previous.hasError)) ref.invalidate(provider);
      final result = await ref.read(provider.future);
      if (!mounted || request != _request) return;
      setState(() {
        _data = result;
        _date = result['date'] as String?;
      });
    } catch (error) {
      if (!mounted || request != _request) return;
      setState(() => _error = error.toString().replaceFirst('Exception: ', ''));
    }
  }

  @override
  Widget build(BuildContext context) {
    final data = _data;
    final period = data?['period'] as Map?;
    return Scaffold(
      appBar: AppBar(title: const Text('Class Schedule')),
      body: RefreshIndicator(
        onRefresh: () => _load(date: _date),
        child: ListView(
          physics: const AlwaysScrollableScrollPhysics(),
          padding: const EdgeInsets.all(16),
          children: [
            TimetableHeading(
              title: 'My Class Schedule',
              subtitle: 'A little plan for a brilliant week!',
              className: data?['className'] as String?,
            ),
            const SizedBox(height: 16),
            if (_error != null) ...[
              ErrorInline(message: _error!),
              TextButton(onPressed: () => _load(date: _date), child: const Text('Try again')),
            ] else if (data == null)
              const SkeletonBox(height: 180)
            else if (period == null)
              const SectionCard(child: Text('Your school has not set the school period yet.'))
            else ...[
              TimetableDateControls(
                date: data['date'] as String,
                startDate: period['startDate'] as String,
                endDate: period['endDate'] as String,
                onDate: (date) => _load(date: date),
              ),
              Align(
                alignment: Alignment.centerRight,
                child: TextButton.icon(
                  onPressed: () => _load(date: _date),
                  icon: const Icon(Icons.refresh),
                  label: const Text('Refresh schedule'),
                ),
              ),
              const SizedBox(height: 10),
              TimetableWeek(
                days: (data['days'] as List).map((day) => Map<String, dynamic>.from(day as Map)).toList(),
                highlightToday: true,
              ),
              const SizedBox(height: 12),
              Text('Swipe to explore the week', style: Theme.of(context).textTheme.bodySmall),
            ],
          ],
        ),
      ),
    );
  }
}
