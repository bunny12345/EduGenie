import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:intl/intl.dart';

import '../../state/student_providers.dart';
import '../../widgets/leave_signature.dart';
import '../../widgets/section_card.dart';

class StudentLeaveScreen extends ConsumerStatefulWidget {
  const StudentLeaveScreen({super.key});
  @override
  ConsumerState<StudentLeaveScreen> createState() => _StudentLeaveScreenState();
}

class _StudentLeaveScreenState extends ConsumerState<StudentLeaveScreen> {
  final _message = TextEditingController();
  Map<String, dynamic>? _data;
  String? _date;
  String? _error;
  String? _notice;
  bool _open = false;
  bool _busy = false;
  List<List<Offset>> _strokes = [];

  @override
  void initState() {
    super.initState();
    _load();
  }

  @override
  void dispose() {
    _message.dispose();
    super.dispose();
  }

  Future<void> _load() async {
    try {
      final result = await ref.read(studentApiServiceProvider).getLeaveRequests();
      if (mounted) setState(() { _data = result; _error = null; });
    } catch (error) {
      if (mounted) setState(() => _error = error.toString().replaceFirst('Exception: ', ''));
    }
  }

  bool get _hasSignature => _strokes.any((stroke) => stroke.any((point) => point != stroke.first));
  bool get _duplicateDate => _date != null &&
      (_data?['requests'] as List? ?? []).any((request) => request is Map && request['date'] == _date);

  Future<void> _pickDate(Map period) async {
    final start = DateTime.parse(period['startDate'] as String);
    final end = DateTime.parse(period['endDate'] as String);
    final today = DateTime.now().toUtc().add(const Duration(hours: 5, minutes: 30));
    final initial = _date == null ? (today.isBefore(start) ? start : today.isAfter(end) ? end : today) : DateTime.parse(_date!);
    final picked = await showDatePicker(context: context, initialDate: initial, firstDate: start, lastDate: end);
    if (picked != null && mounted) setState(() { _date = DateFormat('yyyy-MM-dd').format(picked); _error = null; });
  }

  Future<void> _sign() async {
    var draft = _strokes.map((stroke) => [...stroke]).toList();
    int? activePointer;
    await showDialog<void>(
      context: context,
      builder: (context) => StatefulBuilder(builder: (context, update) => AlertDialog(
        title: const Text('Parent signature'),
        content: SizedBox(width: 360, child: SingleChildScrollView(child: Column(mainAxisSize: MainAxisSize.min, children: [
          const Text('Draw your signature below with your finger.'),
          const SizedBox(height: 12),
          LayoutBuilder(builder: (context, constraints) {
            final width = constraints.maxWidth;
            const height = 150.0;
            Offset point(Offset position) => Offset(
              (position.dx / width).clamp(0.0, 1.0),
              (position.dy / height).clamp(0.0, 1.0),
            );
            return Listener(
              behavior: HitTestBehavior.opaque,
              onPointerDown: (event) {
                if (activePointer != null || draft.length >= 100 || draft.fold<int>(0, (n, stroke) => n + stroke.length) >= 2000) return;
                activePointer = event.pointer;
                update(() => draft = [...draft, [point(event.localPosition)]]);
              },
              onPointerMove: (event) {
                if (event.pointer != activePointer || draft.isEmpty || draft.fold<int>(0, (n, stroke) => n + stroke.length) >= 2000) return;
                update(() {
                  final next = draft.map((stroke) => [...stroke]).toList();
                  next.last.add(point(event.localPosition));
                  draft = next;
                });
              },
              onPointerUp: (event) { if (event.pointer == activePointer) activePointer = null; },
              onPointerCancel: (event) { if (event.pointer == activePointer) activePointer = null; },
              child: Container(
                height: height,
                decoration: BoxDecoration(border: Border.all(color: const Color(0xFF9B8BC7)), borderRadius: BorderRadius.circular(10)),
                child: LeaveSignature(strokes: draft, height: height),
              ),
            );
          }),
        ]))),
        actions: [
          TextButton(onPressed: () => update(() => draft = []), child: const Text('Clear')),
          FilledButton(onPressed: () => Navigator.pop(context), child: const Text('Done')),
        ],
      )),
    );
    if (mounted) setState(() => _strokes = draft);
  }

  Future<void> _submit() async {
    if (_duplicateDate) {
      setState(() => _error = 'You have already requested leave for this date. Choose another date.');
      return;
    }
    if (_date == null || _message.text.trim().isEmpty || !_hasSignature) {
      setState(() => _error = 'Choose a date, write your request and ask a parent to sign.');
      return;
    }
    setState(() { _busy = true; _error = _notice = null; });
    try {
      await ref.read(studentApiServiceProvider).submitLeaveRequest({
        'date': _date, 'message': _message.text.trim(),
        'signature': [for (final stroke in _strokes) [for (final p in stroke) {'x': p.dx, 'y': p.dy}]],
      });
      if (!mounted) return;
      setState(() { _date = null; _message.clear(); _strokes = []; _open = false; _notice = 'Leave request sent to your teacher.'; });
      await _load();
    } catch (error) {
      if (mounted) setState(() => _error = error.toString().replaceFirst('Exception: ', ''));
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final data = _data;
    final period = data?['period'] as Map?;
    final requests = (data?['requests'] as List? ?? []).cast<Map>();
    return Scaffold(
      appBar: AppBar(title: const Text('Leaves')),
      body: ListView(padding: const EdgeInsets.all(16), children: [
        Container(
          padding: const EdgeInsets.all(18),
          decoration: BoxDecoration(
            gradient: const LinearGradient(colors: [Color(0xFF34215F), Color(0xFF6046B5), Color(0xFFAD4D91)]),
            borderRadius: BorderRadius.circular(20),
          ),
          child: const Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
            Icon(Icons.auto_awesome_rounded, color: Color(0xFFFFE58B)),
            SizedBox(height: 6),
            Text('Request an absence', style: TextStyle(color: Colors.white, fontSize: 20, fontWeight: FontWeight.w800)),
            Text('Let your teacher know when you need to be away.', style: TextStyle(color: Color(0xFFF0E8FF))),
          ]),
        ),
        const SizedBox(height: 12),
        if (_error != null) ErrorInline(message: _error!),
        if (_notice != null) Semantics(liveRegion: true, child: Text(_notice!)),
        if (data == null && _error == null)
          const SkeletonBox(height: 130)
        else if (data == null)
          TextButton(onPressed: _load, child: const Text('Try again'))
        else if (period == null)
          const SectionCard(child: Text('Ask your school admin to set the school period first.'))
        else ...[
          if (!_open)
            FilledButton.icon(onPressed: () => setState(() { _open = true; _notice = null; }),
              icon: const Icon(Icons.edit_calendar_outlined), label: const Text('Request an absence'))
          else
            SectionCard(child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
              OutlinedButton.icon(
                onPressed: _busy ? null : () => _pickDate(period),
                icon: const Icon(Icons.calendar_today_outlined),
                label: Text(_date == null ? 'Choose absence date' : DateFormat.yMMMd().format(DateTime.parse(_date!))),
              ),
              if (_duplicateDate)
                const ErrorInline(message: 'You have already requested leave for this date. Choose another date.'),
              const SizedBox(height: 10),
              TextField(controller: _message, enabled: !_busy, maxLength: 2000, minLines: 3, maxLines: 6,
                decoration: const InputDecoration(labelText: 'Message to your teacher', hintText: 'Explain why you need to be away.')),
              const SizedBox(height: 8),
              const Text("Parent's drawn signature", style: TextStyle(fontWeight: FontWeight.w700)),
              const SizedBox(height: 6),
              OutlinedButton(
                onPressed: _busy ? null : _sign,
                child: _hasSignature ? LeaveSignature(strokes: _strokes) : const Text('✎ Tap to sign'),
              ),
              const Text('A drawn signature is not independently verified.', style: TextStyle(fontSize: 12)),
              const SizedBox(height: 10),
              FilledButton(onPressed: _busy || _duplicateDate ? null : _submit, child: Text(_busy ? 'Sending…' : 'Send request')),
              TextButton(onPressed: _busy ? null : () => setState(() => _open = false), child: const Text('Close form')),
            ])),
          SectionCard(child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
            Text('Your requests', style: Theme.of(context).textTheme.titleMedium),
            if (requests.isEmpty) const Text('No leave requests yet.')
            else for (final request in requests)
              Material(
                type: MaterialType.transparency,
                child: ExpansionTile(
                key: ValueKey(request['id']),
                tilePadding: EdgeInsets.zero,
                title: Text(DateFormat.yMMMd().format(DateTime.parse(request['date'] as String)),
                  style: const TextStyle(fontWeight: FontWeight.w700)),
                children: [
                  Align(alignment: Alignment.centerLeft, child: Text(request['message'] as String)),
                  const SizedBox(height: 6),
                  Align(alignment: Alignment.centerLeft, child: SizedBox(
                    width: 150,
                    child: LeaveSignature(strokes: parseLeaveSignature(request['signature']), height: 45),
                  )),
                  const Align(alignment: Alignment.centerLeft,
                    child: Text('Drawn signature · not independently verified', style: TextStyle(fontSize: 11))),
                ],
                ),
              ),
          ])),
        ],
      ]),
    );
  }
}
