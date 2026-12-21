import 'dart:convert';
import 'dart:typed_data';

import 'package:dio/dio.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../models/curriculum_lesson.dart';
import '../../services/chat_api_service.dart';
import '../../state/student_providers.dart';
import '../../state/tutor_providers.dart';
import '../../widgets/image_source_sheet.dart';

class UnitMasteryPath extends ConsumerStatefulWidget {
  const UnitMasteryPath({super.key, required this.unit, required this.onAskSam});

  final CurriculumLesson unit;
  final VoidCallback onAskSam;

  @override
  ConsumerState<UnitMasteryPath> createState() => _UnitMasteryPathState();
}

class _UnitMasteryPathState extends ConsumerState<UnitMasteryPath> {
  final _answer = TextEditingController();
  CancelToken? _request;
  Map<String, dynamic>? _path;
  bool _ready = false;
  bool _busy = false;
  bool _picking = false;
  bool _creditNotified = false;
  int? _checkPosition;
  String? _error;
  Uint8List? _photo;
  String? _imageDataUrl;

  @override
  void initState() {
    super.initState();
    _run();
  }

  @override
  void dispose() {
    _request?.cancel();
    _answer.dispose();
    super.dispose();
  }

  Future<void> _run([Map<String, dynamic>? action]) async {
    if (_request != null) return;
    final token = _request = CancelToken();
    setState(() {
      _error = null;
      _busy = action != null;
    });
    try {
      final path = await ref.read(chatApiServiceProvider).unitMasteryPath(
        widget.unit.id, action: action, cancelToken: token,
      );
      if (!mounted || token.isCancelled) return;
      if (path?['orchardCredited'] == true && !_creditNotified) {
        _creditNotified = true;
        ref.invalidate(orchardProvider);
        ref.invalidate(orchardTreeProvider);
      }
      setState(() {
        _ready = true;
        _path = path;
        if (action?['action'] == 'answer') {
          _answer.clear();
          _photo = null;
          _imageDataUrl = null;
        }
      });
    } on MasteryPathRequestError catch (error) {
      if (!mounted || token.isCancelled) return;
      setState(() {
        _error = error.message;
        if (error.refresh) {
          _ready = false;
          _answer.clear();
          _photo = null;
          _imageDataUrl = null;
        }
      });
    } catch (error) {
      if (!mounted || token.isCancelled) return;
      debugPrint('Mastery Path request failed (${error.runtimeType}).');
      setState(() => _error = 'Could not open Mastery Path. Try again.');
    } finally {
      if (mounted && identical(_request, token)) {
        setState(() {
          _request = null;
          _busy = false;
        });
      }
    }
  }

  Future<void> _pickPhoto() async {
    setState(() {
      _picking = true;
      _error = null;
    });
    try {
      final picked = await pickImagesWithSourceChoice(context, limit: 1);
      if (!mounted || picked.isEmpty) return;
      final file = picked.single;
      final extension = file.name.toLowerCase().split('.').last;
      final mime = file.mimeType ?? switch (extension) {
        'png' => 'image/png',
        'webp' => 'image/webp',
        'jpeg' || 'jpg' => 'image/jpeg',
        _ => '',
      };
      final length = await file.length();
      if (!mounted) return;
      if (!const ['image/png', 'image/webp', 'image/jpeg'].contains(mime) || length > 6000000) {
        setState(() => _error = 'Choose a JPG, PNG or WebP under 6 MB.');
        return;
      }
      final bytes = await file.readAsBytes();
      if (!mounted) return;
      setState(() {
        _photo = bytes;
        _imageDataUrl = 'data:$mime;base64,${base64Encode(bytes)}';
      });
    } catch (error) {
      debugPrint('Mastery Path photo selection failed (${error.runtimeType}).');
      if (mounted) setState(() => _error = 'Could not open the camera or photo. Check permissions and try again.');
    } finally {
      if (mounted) setState(() => _picking = false);
    }
  }

  Widget _card(List<Widget> children) => Card(
    margin: const EdgeInsets.only(bottom: 12),
    color: const Color(0xff17245b),
    child: Padding(
      padding: const EdgeInsets.all(16),
      child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: children),
    ),
  );

  @override
  Widget build(BuildContext context) {
    final path = _path;
    final step = path?['step'] as Map<String, dynamic>?;
    final turns = path?['turns'] as List<dynamic>? ?? const [];
    final completed = path?['completed'] as int? ?? 0;
    final total = path?['total'] as int? ?? 0;
    final concepts = (path?['concepts'] as List<dynamic>?)?.length ?? 0;
    final finalChallenge = path?['final'] == true;
    final result = turns.lastOrNull as Map<String, dynamic>?;
    final showCheck = finalChallenge || completed == _checkPosition ||
        (result?['step'] == completed && result?['outcome'] != 'pass');
    return DefaultTextStyle(
      style: const TextStyle(color: Colors.white, fontSize: 15, height: 1.4),
      child: ListView(
        padding: const EdgeInsets.all(14),
        children: [
          _card([
            const Text('GUIDED LEARNING WITH SAM', style: TextStyle(color: Color(0xffc7bfff), fontSize: 11, letterSpacing: 1.1)),
            const Text('Mastery Path', style: TextStyle(fontWeight: FontWeight.w800, fontSize: 25)),
            Text('Build your skills in ${widget.unit.title}, one check at a time.'),
            if (total > 0) ...[
              const SizedBox(height: 12),
              Text('$completed of $total checks passed'),
              LinearProgressIndicator(
                value: completed / total, semanticsLabel: 'Unit mastery progress',
                color: const Color(0xff83e5ba), backgroundColor: const Color(0xff313d76),
                borderRadius: BorderRadius.circular(8), minHeight: 8,
              ),
            ],
          ]),
          if (_error case final message?) _card([
            Semantics(liveRegion: true, child: Text(message, style: const TextStyle(color: Color(0xffffb9bd)))),
            if (!_ready) OutlinedButton(onPressed: () => _run(), child: const Text('Refresh progress')),
          ]),
          if (_ready && path == null) _card([
            const Text('From first steps to a final challenge', style: TextStyle(fontWeight: FontWeight.bold)),
            const Text('Learn a small idea, study a worked example, then try it yourself. Each passed check unlocks the next step.'),
            FilledButton(onPressed: _busy ? null : () => _run({'action': 'start'}),
              child: Text(_busy ? 'Preparing your path…' : 'Start Mastery Path')),
          ]),
          if (path?['mastered'] == true) _card([
            const Text('🏅 Unit Mastered', style: TextStyle(color: Color(0xff83e5ba), fontWeight: FontWeight.w800, fontSize: 22)),
            Text('You passed all concept checks and the final challenge for ${widget.unit.title}.'),
            if (path?['orchardCredited'] == true) const Text('This Unit’s Orchard roots grew.')
            else OutlinedButton(onPressed: () => _run(), child: const Text('Sync Orchard growth')),
          ]),
          if (turns.length > 1) _card([
            ExpansionTile(
              title: const Text('Earlier attempts'),
              textColor: Colors.white, collapsedTextColor: Colors.white,
              iconColor: Colors.white, collapsedIconColor: Colors.white,
              children: turns.take(turns.length - 1).map((turn) => Padding(
                padding: const EdgeInsets.only(bottom: 8),
                child: Text('${turn['answered'] == '' ? '' : 'You: ${turn['answered']}\n'}Sam: ${turn['feedback']}'),
              )).toList(),
            ),
          ]),
          if (result != null) _card([
            Text(result['outcome'] == 'pass' ? 'Check passed' : 'Sam', style: const TextStyle(fontWeight: FontWeight.bold)),
            Semantics(liveRegion: true, child: Text(result['feedback'].toString())),
            if (result['outcome'] == 'redirect') OutlinedButton(onPressed: widget.onAskSam, child: const Text('Switch to Ask Sam')),
          ]),
          if (_ready && step != null && !finalChallenge) _card([
            Text('LEARN · CONCEPT ${completed + 1} OF $concepts',
              style: const TextStyle(color: Color(0xffc7bfff), fontSize: 12, fontWeight: FontWeight.bold)),
            Text(step['title'].toString(), style: const TextStyle(fontSize: 20, fontWeight: FontWeight.bold)),
            Text(step['teach'].toString()),
            if (step['example'] case final String example) ...[
              const SizedBox(height: 8),
              const Text('Worked example', style: TextStyle(fontWeight: FontWeight.bold)),
              Text(example),
            ],
            if (!showCheck) FilledButton(onPressed: () => setState(() => _checkPosition = completed),
              child: const Text('Try the check')),
          ]),
          if (_ready && step != null && showCheck) _card([
            Text(finalChallenge ? 'FINAL CHALLENGE · ${completed - concepts + 1} OF 2' : 'YOUR TURN',
              style: const TextStyle(color: Color(0xffc7bfff), fontSize: 12, fontWeight: FontWeight.bold)),
            if (finalChallenge) Text(step['title'].toString(), style: const TextStyle(fontSize: 20, fontWeight: FontWeight.bold)),
            if (step['kind'] != null) Text(step['kind'] == 'scenario' ? 'Scenario practice' : 'Textbook-based practice'),
            Padding(
              padding: const EdgeInsets.symmetric(vertical: 12),
              child: Text(step['question'].toString(), style: const TextStyle(fontWeight: FontWeight.bold)),
            ),
            if (step['source'] case final String source) Text('Unit reference: $source'),
            TextField(
              controller: _answer, enabled: !_busy, maxLength: 3000, minLines: 2, maxLines: 4,
              style: const TextStyle(color: Colors.white),
              decoration: const InputDecoration(labelText: 'Your answer', labelStyle: TextStyle(color: Colors.white70)),
              onChanged: (_) => setState(() {}),
            ),
            if (step['written'] == true) const Text('Try writing this by hand and sending a photo of your work. You can also type it.'),
            OutlinedButton.icon(
              onPressed: _busy || _picking ? null : _pickPhoto,
              icon: const Icon(Icons.add_a_photo_outlined), label: const Text('Add photo of written work'),
            ),
            const Text('Include just your work, not your face or personal details.'),
            if (_photo case final image?) ...[
              const SizedBox(height: 8),
              Image.memory(image, height: 110, semanticLabel: 'Your written work'),
              TextButton(onPressed: _busy ? null : () => setState(() {
                _photo = null;
                _imageDataUrl = null;
              }), child: const Text('Remove photo')),
            ],
            FilledButton(
              onPressed: _busy || _picking || (_answer.text.trim().isEmpty && _photo == null) ? null : () {
                FocusScope.of(context).unfocus();
                _run({
                  'action': 'answer', 'version': path?['version'], 'answer': _answer.text,
                  if (_imageDataUrl != null) 'imageDataUrl': _imageDataUrl,
                });
              },
              child: Text(_busy ? 'Checking your work…' : 'Check my answer'),
            ),
          ]),
          if (_busy) OutlinedButton(onPressed: () {
            _request?.cancel();
            _request = null;
            setState(() {
              _busy = false;
              _ready = false;
            });
            _run();
          }, child: const Text('Stop')),
        ],
      ),
    );
  }
}
