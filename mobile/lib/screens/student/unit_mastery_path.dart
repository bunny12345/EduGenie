import 'dart:async';
import 'dart:convert';
import 'dart:math' as math;
import 'dart:typed_data';

import 'package:dio/dio.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../models/curriculum_lesson.dart';
import '../../models/question_bank.dart';
import '../../services/chat_api_service.dart';
import '../../state/student_providers.dart';
import '../../state/tutor_providers.dart';
import '../../widgets/image_source_sheet.dart';
import '../../widgets/mastery_visual.dart';
import '../../widgets/circle_angle_pilot.dart';
import '../../widgets/question_bank_panel.dart';

const _accent = Color(0xffc7bfff);
const _success = Color(0xff83e5ba);
const _cardColor = Color(0xff17245b);
const _panel = Color(0xff1d2c70);
const _track = Color(0xff313d76);
const _ink = Color(0xff141e51);

// Quiet refresh of a still-preparing Question Bank: 4s, 6s, 8s, then every 10s
// until about two minutes have been spent waiting.
const _bankPollWindow = Duration(minutes: 2);

class UnitMasteryPath extends ConsumerStatefulWidget {
  const UnitMasteryPath({
    super.key,
    required this.unit,
    required this.onAskSam,
  });

  final CurriculumLesson unit;
  final VoidCallback onAskSam;

  @override
  ConsumerState<UnitMasteryPath> createState() => _UnitMasteryPathState();
}

class _UnitMasteryPathState extends ConsumerState<UnitMasteryPath> {
  final _answer = TextEditingController();
  final _scroll = ScrollController();
  CancelToken? _request;
  Map<String, dynamic>? _path;
  bool _ready = false;
  bool _busy = false;
  bool _picking = false;
  bool _creditNotified = false;
  int? _checkPosition;
  int? _pickedChoice;
  String? _error;
  Uint8List? _photo;
  String? _imageDataUrl;
  Timer? _bankTimer;
  CancelToken? _bankRequest;
  CancelToken _storyToken = CancelToken();
  String? _bankPollKey;
  String? _bankScope;
  int _bankAttempts = 0;
  Duration _bankWaited = Duration.zero;
  bool _bankGaveUp = false;

  @override
  void initState() {
    super.initState();
    _run(open: true);
  }

  @override
  void didUpdateWidget(UnitMasteryPath oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (oldWidget.unit.id != widget.unit.id) {
      _stopBankPolling();
      _resetStories();
    }
  }

  @override
  void dispose() {
    _stopBankPolling();
    _storyToken.cancel();
    _request?.cancel();
    _answer.dispose();
    _scroll.dispose();
    super.dispose();
  }

  Future<void> _run({Map<String, dynamic>? action, bool open = false}) async {
    if (_request != null) return;
    final token = _request = CancelToken();
    setState(() {
      _error = null;
      _busy = action != null;
    });
    try {
      final api = ref.read(chatApiServiceProvider);
      var path = await api.unitMasteryPath(
        widget.unit.id,
        action: action,
        cancelToken: token,
      );
      if (!mounted || token.isCancelled) return;
      if (open && path == null) {
        path = await api.unitMasteryPath(
          widget.unit.id,
          action: {'action': 'start'},
          cancelToken: token,
        );
        if (!mounted || token.isCancelled) return;
        if (path == null) throw StateError('Mastery Path returned no lesson.');
      }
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
      _syncQuestionBank();
      if (action?['action'] == 'answer') _showFeedback();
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
      _syncQuestionBank();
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

  // Question Bank helpers. The bank only exists on a concept's LEARN step.
  QuestionBank? _teachingBank(Map<String, dynamic>? path) =>
      _bankKeyOf(path) == null
      ? null
      : QuestionBank.tryParse(path?['questionBank']);

  // Identifies the exact position a quiet refresh may merge into.
  String? _bankKeyOf(Map<String, dynamic>? path) {
    final session = path?['session'];
    if (session is! Map ||
        session['teach'] != true ||
        session['phase'] != 'concept')
      return null;
    return '${path?['version']}|${path?['completed']}|${session['key']}|${session['conceptIndex']}';
  }

  void _resetStories() {
    _storyToken.cancel();
    _storyToken = CancelToken();
  }

  Future<QuestionBankStory> _loadStory(String itemId) => ref
      .read(chatApiServiceProvider)
      .unitMasteryStory(widget.unit.id, itemId, cancelToken: _storyToken);

  void _syncQuestionBank() {
    if (!mounted) return;
    final path = _path;
    final session = path?['session'];
    final scope = session is Map
        ? '${session['key']}|${session['conceptIndex']}'
        : null;
    if (scope != _bankScope) {
      _bankScope = scope;
      _resetStories();
    }
    final key = _ready ? _bankKeyOf(path) : null;
    final preparing =
        key != null &&
        _teachingBank(path)?.status == QuestionBankStatus.preparing;
    if (!preparing) {
      _stopBankPolling();
      return;
    }
    if (key == _bankPollKey) return;
    _stopBankPolling();
    _bankPollKey = key;
    _scheduleBankPoll();
  }

  void _stopBankPolling() {
    _bankTimer?.cancel();
    _bankTimer = null;
    _bankRequest?.cancel();
    _bankRequest = null;
    _bankPollKey = null;
    _bankAttempts = 0;
    _bankWaited = Duration.zero;
    _bankGaveUp = false;
  }

  void _giveUpBankPolling() {
    _bankTimer?.cancel();
    _bankTimer = null;
    _bankRequest?.cancel();
    _bankRequest = null;
    if (mounted) setState(() => _bankGaveUp = true);
  }

  void _scheduleBankPoll() {
    final delay = Duration(
      seconds: _bankAttempts < 3 ? 4 + 2 * _bankAttempts : 10,
    );
    if (_bankWaited + delay > _bankPollWindow) {
      _giveUpBankPolling();
      return;
    }
    _bankAttempts++;
    _bankWaited += delay;
    _bankTimer = Timer(delay, _pollQuestionBank);
  }

  Future<void> _pollQuestionBank() async {
    final key = _bankPollKey;
    if (!mounted || key == null) return;
    final token = _bankRequest = CancelToken();
    Map<String, dynamic>? fresh;
    try {
      fresh = await ref
          .read(chatApiServiceProvider)
          .unitMasteryPath(widget.unit.id, cancelToken: token);
    } catch (_) {
      // Quiet by design: a failed refresh is simply retried on schedule.
    }
    if (!mounted ||
        token.isCancelled ||
        !identical(_bankRequest, token) ||
        key != _bankPollKey)
      return;
    _bankRequest = null;
    final current = _path;
    if (current == null || _bankKeyOf(current) != key) {
      _stopBankPolling();
      return;
    }
    if (fresh != null) {
      if (_bankKeyOf(fresh) != key) {
        _giveUpBankPolling();
        return;
      }
      final bank = fresh['questionBank'];
      setState(() {
        _path = {...current}..remove('questionBank');
        if (bank != null) _path!['questionBank'] = bank;
      });
    }
    if (_teachingBank(_path)?.status == QuestionBankStatus.preparing) {
      _scheduleBankPoll();
    } else {
      _stopBankPolling();
    }
  }

  Future<void> _checkBankAgain() async {
    setState(() {
      _bankPollKey = null;
      _bankGaveUp = false;
    });
    await _run();
    _syncQuestionBank();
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
      final mime =
          file.mimeType ??
          switch (extension) {
            'png' => 'image/png',
            'webp' => 'image/webp',
            'jpeg' || 'jpg' => 'image/jpeg',
            _ => '',
          };
      final length = await file.length();
      if (!mounted) return;
      if (!const ['image/png', 'image/webp', 'image/jpeg'].contains(mime) ||
          length > 6000000) {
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
      if (mounted)
        setState(
          () => _error =
              'Could not open the camera or photo. Check permissions and try again.',
        );
    } finally {
      if (mounted) setState(() => _picking = false);
    }
  }

  // New answers land above the fold, so bring Sam's feedback into view.
  void _showFeedback() {
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (mounted && _scroll.hasClients) {
        _scroll.animateTo(
          0,
          duration: const Duration(milliseconds: 250),
          curve: Curves.easeOut,
        );
      }
    });
  }

  void _submit(Map<String, dynamic> answer) {
    FocusScope.of(context).unfocus();
    _run(action: {'action': 'answer', 'version': _path?['version'], ...answer});
  }

  Widget _card(
    List<Widget> children, {
    EdgeInsets padding = const EdgeInsets.all(16),
    Color color = _cardColor,
  }) => Card(
    margin: const EdgeInsets.only(bottom: 12),
    color: color,
    child: Padding(
      padding: padding,
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: children,
      ),
    ),
  );

  ButtonStyle get _primary => FilledButton.styleFrom(
    backgroundColor: _accent,
    foregroundColor: _ink,
    minimumSize: const Size.fromHeight(48),
    disabledBackgroundColor: Colors.white12,
    disabledForegroundColor: Colors.white38,
  );

  Widget _chip(String text) => Align(
    alignment: Alignment.centerLeft,
    child: Container(
      padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 4),
      decoration: BoxDecoration(
        color: _accent.withValues(alpha: .16),
        borderRadius: BorderRadius.circular(20),
      ),
      child: Text(
        text,
        style: const TextStyle(
          color: _accent,
          fontSize: 11,
          fontWeight: FontWeight.bold,
          letterSpacing: .8,
        ),
      ),
    ),
  );

  Widget _progress(int completed, int total, bool mastered) {
    final current = mastered ? -1 : completed;
    return Row(
      children: [
        Expanded(
          child: Semantics(
            label: '$completed of $total checks passed',
            excludeSemantics: true,
            container: true,
            child: Row(
              children: [
                for (var i = 0; i < total; i++)
                  Expanded(
                    child: Padding(
                      padding: EdgeInsets.only(right: i == total - 1 ? 0 : 4),
                      child: Container(
                        key: i < completed
                            ? const ValueKey('mastery-segment-done')
                            : null,
                        height: 8,
                        decoration: BoxDecoration(
                          color: i < completed
                              ? _success
                              : i == current
                              ? _accent.withValues(alpha: .55)
                              : _track,
                          borderRadius: BorderRadius.circular(4),
                        ),
                      ),
                    ),
                  ),
              ],
            ),
          ),
        ),
        const SizedBox(width: 12),
        Text(
          mastered
              ? 'All $total steps passed'
              : 'Step ${math.min(completed + 1, total)} of $total',
          style: const TextStyle(fontSize: 12, color: Colors.white70),
        ),
      ],
    );
  }

  Widget _resultCard(Map<String, dynamic> result) {
    final outcome = result['outcome'];
    final pass = outcome == 'pass';
    final title = pass
        ? 'Check passed'
        : outcome == 'retry' || outcome == 'help'
        ? 'Try again'
        : 'Sam';
    final feedback = result['feedback']?.toString() ?? '';
    return _card(
      [
        Semantics(
          liveRegion: true,
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              Row(
                children: [
                  if (pass)
                    const Padding(
                      padding: EdgeInsets.only(right: 8),
                      child: Icon(
                        Icons.check_circle,
                        color: _success,
                        size: 22,
                      ),
                    ),
                  Expanded(
                    child: Text(
                      title,
                      style: TextStyle(
                        fontWeight: FontWeight.bold,
                        fontSize: 16,
                        color: pass ? _success : Colors.white,
                      ),
                    ),
                  ),
                ],
              ),
              if (feedback.isNotEmpty)
                Padding(
                  padding: const EdgeInsets.only(top: 6),
                  child: Text(feedback),
                ),
            ],
          ),
        ),
        if (outcome == 'redirect')
          Padding(
            padding: const EdgeInsets.only(top: 8),
            child: OutlinedButton(
              onPressed: widget.onAskSam,
              child: const Text('Switch to Ask Sam'),
            ),
          ),
      ],
      padding: const EdgeInsets.all(14),
      color: pass
          ? Color.alphaBlend(_success.withValues(alpha: .12), _cardColor)
          : _cardColor,
    );
  }

  Widget _learnCard(
    Map<String, dynamic> step, {
    required int completed,
    required int concepts,
    required int version,
    required bool showCheck,
    required int conceptIndex,
  }) {
    final points =
        (step['points'] as List<dynamic>?)?.whereType<String>().toList() ??
        const <String>[];
    final legacy = points.isEmpty;
    final teach = step['teach']?.toString() ?? '';
    final example = step['example'];
    return _card([
      _chip('LEARN · ${conceptIndex + 1} OF $concepts'),
      const SizedBox(height: 8),
      Text(
        step['title'].toString(),
        style: const TextStyle(fontSize: 20, fontWeight: FontWeight.bold),
      ),
      if (teach.isNotEmpty)
        Padding(
          padding: const EdgeInsets.only(top: 6),
          child: Text(
            teach,
            style: TextStyle(fontSize: legacy ? 15 : 17, height: 1.4),
          ),
        ),
      for (final point in points)
        Padding(
          padding: const EdgeInsets.only(top: 8),
          child: Row(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              const Padding(
                padding: EdgeInsets.only(top: 2, right: 10),
                child: Icon(
                  Icons.check_circle_outline,
                  color: _success,
                  size: 18,
                ),
              ),
              Expanded(child: Text(point)),
            ],
          ),
        ),
      if (example is String && legacy) ...[
        const SizedBox(height: 8),
        const Text(
          'Worked example',
          style: TextStyle(fontWeight: FontWeight.bold),
        ),
        Text(example),
      ] else if (example is String)
        Container(
          margin: const EdgeInsets.only(top: 12),
          padding: const EdgeInsets.all(12),
          decoration: BoxDecoration(
            color: _success.withValues(alpha: .1),
            borderRadius: BorderRadius.circular(14),
            border: Border.all(color: _success.withValues(alpha: .35)),
          ),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              const Text(
                'Example',
                style: TextStyle(
                  color: _success,
                  fontWeight: FontWeight.bold,
                  fontSize: 13,
                ),
              ),
              const SizedBox(height: 4),
              Text(example),
            ],
          ),
        ),
      if (step['visual'] case final Map<String, dynamic> visual)
        Padding(
          padding: const EdgeInsets.only(top: 12),
          child: MasteryVisualView(
            key: ValueKey('mastery-visual-$version-$completed'),
            visual: visual,
          ),
        ),
      if (step['diagrams'] case final List<dynamic> rawDiagrams)
        for (final diagram
            in rawDiagrams
                .map(QuestionBankDiagram.tryParse)
                .whereType<QuestionBankDiagram>())
          Padding(
            padding: const EdgeInsets.only(top: 12),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                ClipRRect(
                  borderRadius: BorderRadius.circular(8),
                  child: Image.memory(
                    base64Decode(
                      diagram.imageDataUrl.substring(
                        'data:image/png;base64,'.length,
                      ),
                    ),
                    fit: BoxFit.contain,
                    errorBuilder: (context, error, stack) =>
                        const Text('This Unit diagram is unavailable.'),
                  ),
                ),
                if (diagram.description.isNotEmpty)
                  Padding(
                    padding: const EdgeInsets.only(top: 4),
                    child: Text(diagram.description, style: _subtle),
                  ),
              ],
            ),
          ),
      if (step['circleAngle'] case final Map<String, dynamic> circle)
        Padding(
          padding: const EdgeInsets.only(top: 12),
          child: CircleAnglePilot(
            key: ValueKey('circle-angle-$version-$completed'),
            centralAngle: circle['centralAngle'],
          ),
        ),
      if (!showCheck)
        Padding(
          padding: const EdgeInsets.only(top: 14),
          child: FilledButton(
            style: _primary,
            onPressed: () => setState(() => _checkPosition = completed),
            child: Text(legacy ? 'Try the check' : 'Quick check'),
          ),
        ),
    ]);
  }

  static const _subtle = TextStyle(fontSize: 12, color: Colors.white60);

  Widget _checkCard(
    Map<String, dynamic> step, {
    required int completed,
    required int concepts,
    required int total,
    required bool finalChallenge,
    required List<dynamic> turns,
    String? sessionLabel,
    String? sessionTitle,
    bool recovery = false,
  }) {
    final type = step['type']?.toString() ?? 'written';
    final label =
        sessionLabel ??
        (finalChallenge
            ? 'FINAL CHALLENGE · ${completed - concepts + 1} OF ${math.max(1, total - concepts)}'
            : type == 'written'
            ? 'YOUR TURN'
            : 'QUICK CHECK');
    return _card([
      Text(
        label,
        style: const TextStyle(
          color: _accent,
          fontSize: 12,
          fontWeight: FontWeight.bold,
        ),
      ),
      if (finalChallenge || sessionTitle != null)
        Text(
          sessionTitle ?? step['title'].toString(),
          style: const TextStyle(fontSize: 20, fontWeight: FontWeight.bold),
        ),
      if (recovery)
        const Text(
          'Try this simpler example, then return to the original check.',
        ),
      if (step['kind'] != null)
        Padding(
          padding: const EdgeInsets.only(top: 2),
          child: Text(
            step['kind'] == 'scenario'
                ? 'Scenario practice'
                : 'Textbook-based practice',
            style: _subtle,
          ),
        ),
      if (step['source'] case final String source)
        Text('Unit reference: $source', style: _subtle),
      Padding(
        padding: const EdgeInsets.symmetric(vertical: 12),
        child: Text(
          step['question'].toString(),
          style: const TextStyle(fontWeight: FontWeight.bold, fontSize: 17),
        ),
      ),
      switch (type) {
        'choice' => _choiceOptions(step, completed, turns),
        'number' => _numberAnswer(step),
        _ => _writtenAnswer(step),
      },
    ]);
  }

  Widget _choiceOptions(
    Map<String, dynamic> step,
    int completed,
    List<dynamic> turns,
  ) {
    final options =
        (step['options'] as List<dynamic>?)
            ?.map((option) => option.toString())
            .toList() ??
        const <String>[];
    final tried = {
      for (final turn in turns)
        if (turn['step'] == completed && turn['outcome'] != 'pass')
          turn['answered']?.toString(),
    };
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        for (var i = 0; i < options.length; i++)
          _option(i, options[i], tried.contains(options[i])),
        if (_busy)
          const Text(
            'Checking your answer…',
            style: TextStyle(color: Colors.white70, fontSize: 13),
          ),
      ],
    );
  }

  Widget _option(int index, String text, bool tried) {
    final letter = String.fromCharCode(65 + index);
    final enabled = !_busy && !tried;
    void choose() {
      _pickedChoice = index;
      _submit({'choice': index});
    }

    return Padding(
      padding: const EdgeInsets.only(bottom: 8),
      child: Semantics(
        button: true,
        enabled: enabled,
        excludeSemantics: true,
        label: tried
            ? '$letter. $text. Already tried, not correct'
            : '$letter. $text',
        onTap: enabled ? choose : null,
        child: Material(
          color: tried ? Colors.white10 : _panel,
          shape: RoundedRectangleBorder(
            borderRadius: BorderRadius.circular(14),
            side: BorderSide(
              color: tried ? Colors.white12 : _accent.withValues(alpha: .45),
            ),
          ),
          child: InkWell(
            borderRadius: BorderRadius.circular(14),
            onTap: enabled ? choose : null,
            child: ConstrainedBox(
              constraints: const BoxConstraints(minHeight: 52),
              child: Padding(
                padding: const EdgeInsets.symmetric(
                  horizontal: 12,
                  vertical: 10,
                ),
                child: Row(
                  children: [
                    Container(
                      width: 30,
                      height: 30,
                      alignment: Alignment.center,
                      decoration: BoxDecoration(
                        shape: BoxShape.circle,
                        color: tried
                            ? Colors.white12
                            : _accent.withValues(alpha: .22),
                      ),
                      child: Text(
                        letter,
                        style: TextStyle(
                          fontWeight: FontWeight.bold,
                          color: tried ? Colors.white38 : _accent,
                        ),
                      ),
                    ),
                    const SizedBox(width: 12),
                    Expanded(
                      child: Text(
                        text,
                        style: TextStyle(
                          color: tried ? Colors.white38 : Colors.white,
                          decoration: tried ? TextDecoration.lineThrough : null,
                        ),
                      ),
                    ),
                    if (_busy && _pickedChoice == index)
                      const SizedBox(
                        width: 18,
                        height: 18,
                        child: CircularProgressIndicator(
                          strokeWidth: 2,
                          color: _accent,
                        ),
                      ),
                  ],
                ),
              ),
            ),
          ),
        ),
      ),
    );
  }

  void _submitNumber() {
    if (_busy || _answer.text.trim().isEmpty) return;
    _submit({'answer': _answer.text});
  }

  Widget _numberAnswer(Map<String, dynamic> step) {
    final unit = step['unit']?.toString();
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        TextField(
          controller: _answer,
          enabled: !_busy,
          maxLength: 40,
          keyboardType: const TextInputType.numberWithOptions(
            decimal: true,
            signed: true,
          ),
          textInputAction: TextInputAction.done,
          style: const TextStyle(color: Colors.white),
          decoration: InputDecoration(
            labelText: 'Your answer',
            labelStyle: const TextStyle(color: Colors.white70),
            counterText: '',
            suffixText: unit == null || unit.isEmpty ? null : unit,
            suffixStyle: const TextStyle(color: Colors.white70),
          ),
          onChanged: (_) => setState(() {}),
          onSubmitted: (_) => _submitNumber(),
        ),
        const SizedBox(height: 12),
        FilledButton(
          style: _primary,
          onPressed: _busy || _answer.text.trim().isEmpty
              ? null
              : _submitNumber,
          child: Text(_busy ? 'Checking…' : 'Check'),
        ),
      ],
    );
  }

  Widget _writtenAnswer(Map<String, dynamic> step) {
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        TextField(
          controller: _answer,
          enabled: !_busy,
          maxLength: 3000,
          minLines: 2,
          maxLines: 4,
          style: const TextStyle(color: Colors.white),
          decoration: const InputDecoration(
            labelText: 'Your answer',
            labelStyle: TextStyle(color: Colors.white70),
          ),
          onChanged: (_) => setState(() {}),
        ),
        if (step['written'] == true)
          const Text(
            'Try writing this by hand and sending a photo of your work. You can also type it.',
          ),
        OutlinedButton.icon(
          onPressed: _busy || _picking ? null : _pickPhoto,
          icon: const Icon(Icons.add_a_photo_outlined),
          label: const Text('Add photo of written work'),
        ),
        const Text(
          'Include just your work, not your face or personal details.',
        ),
        if (_photo case final image?) ...[
          const SizedBox(height: 8),
          Image.memory(image, height: 110, semanticLabel: 'Your written work'),
          TextButton(
            onPressed: _busy
                ? null
                : () => setState(() {
                    _photo = null;
                    _imageDataUrl = null;
                  }),
            child: const Text('Remove photo'),
          ),
        ],
        FilledButton(
          onPressed:
              _busy ||
                  _picking ||
                  (_answer.text.trim().isEmpty && _photo == null)
              ? null
              : () => _submit({
                  'answer': _answer.text,
                  if (_imageDataUrl != null) 'imageDataUrl': _imageDataUrl,
                }),
          child: Text(_busy ? 'Checking your work…' : 'Check my answer'),
        ),
      ],
    );
  }

  @override
  Widget build(BuildContext context) {
    final path = _path;
    final step = path?['step'] as Map<String, dynamic>?;
    final turns = path?['turns'] as List<dynamic>? ?? const [];
    final completed = path?['completed'] as int? ?? 0;
    final total = path?['total'] as int? ?? 0;
    final titles = path?['concepts'] as List<dynamic>? ?? const [];
    final concepts = titles.length;
    final session = path?['session'] as Map<String, dynamic>?;
    final phase = session?['phase'];
    final index = session?['conceptIndex'] as int? ?? 0;
    final conceptsDone = session?['conceptsDone'] as int? ?? 0;
    final recovery = session?['recovery'] == true;
    final waiting = session?['waiting'] == true;
    final reviewAt = DateTime.tryParse(
      session?['reviewAt']?.toString() ?? '',
    )?.toLocal();
    final finalChallenge = path?['final'] == true;
    final teaching = session == null
        ? !finalChallenge
        : session['teach'] == true;
    final sessionPhase = switch (phase) {
      'final' => 'MIXED CHALLENGE',
      'review' => 'NEXT-DAY REVIEW',
      _ => 'PRACTICE',
    };
    final sessionLabel = session == null
        ? null
        : recovery
        ? 'GUIDED PRACTICE'
        : "$sessionPhase · ${session['check']} OF ${session['checks']}";
    final result = turns.lastOrNull as Map<String, dynamic>?;
    final showCheck =
        !teaching ||
        completed == _checkPosition ||
        (result?['step'] == completed && result?['outcome'] != 'pass');
    final version = path?['version'] as int? ?? 0;
    final questionBank = _ready && step != null ? _teachingBank(path) : null;
    return DefaultTextStyle(
      style: const TextStyle(color: Colors.white, fontSize: 15, height: 1.4),
      child: ListView(
        controller: _scroll,
        padding: const EdgeInsets.all(14),
        children: [
          _card([
            const Text(
              'MASTERY PATH',
              style: TextStyle(
                color: _accent,
                fontSize: 11,
                fontWeight: FontWeight.bold,
                letterSpacing: 1.1,
              ),
            ),
            Text(
              widget.unit.title,
              maxLines: 1,
              overflow: TextOverflow.ellipsis,
              style: const TextStyle(fontWeight: FontWeight.w800, fontSize: 20),
            ),
            if (path != null && total > 0) ...[
              const SizedBox(height: 10),
              if (session == null)
                _progress(completed, total, path['mastered'] == true)
              else if (concepts > 0) ...[
                LinearProgressIndicator(
                  value: conceptsDone / concepts,
                  color: _success,
                  backgroundColor: _track,
                  semanticsLabel: 'Unit concepts practised',
                ),
                const SizedBox(height: 4),
                Text(
                  '$conceptsDone of $concepts concepts practised',
                  style: _subtle,
                ),
              ],
            ],
          ], padding: const EdgeInsets.fromLTRB(16, 12, 16, 14)),
          if (!_ready && _error == null)
            Semantics(
              liveRegion: true,
              child: _card([
                const Text(
                  'Your Mastery Path is being prepared',
                  style: TextStyle(fontWeight: FontWeight.bold, fontSize: 18),
                ),
                const Text(
                  'Sam is getting your Unit lessons and practice ready. This can take a little while the first time.',
                ),
                const LinearProgressIndicator(
                  color: _accent,
                  backgroundColor: _track,
                  semanticsLabel: 'Preparing your Mastery Path',
                ),
              ]),
            ),
          if (_error case final message?)
            _card([
              Semantics(
                liveRegion: true,
                child: Text(
                  message,
                  style: const TextStyle(color: Color(0xffffb9bd)),
                ),
              ),
              if (!_ready)
                OutlinedButton(
                  onPressed: () => _run(open: true),
                  child: const Text('Retry Mastery Path'),
                ),
            ]),
          if (path?['mastered'] == true)
            _card([
              const Text(
                '🏅 Unit Mastered',
                style: TextStyle(
                  color: Color(0xff83e5ba),
                  fontWeight: FontWeight.w800,
                  fontSize: 22,
                ),
              ),
              Text(
                session == null
                    ? 'You passed all concept checks and the final challenge for ${widget.unit.title}.'
                    : 'You passed the concept practice, mixed challenge and next-day review for ${widget.unit.title}.',
              ),
              if (path?['orchardCredited'] == true)
                const Text('This Unit’s Orchard roots grew.')
              else
                OutlinedButton(
                  onPressed: () => _run(),
                  child: const Text('Sync Orchard growth'),
                ),
            ]),
          if (waiting)
            _card([
              const Text(
                'Mixed challenge passed!',
                style: TextStyle(fontWeight: FontWeight.bold),
              ),
              const Text(
                'Come back for a short review to earn Unit Mastered and Orchard credit.',
              ),
              if (reviewAt != null)
                Text(
                  'Unlocks ${MaterialLocalizations.of(context).formatShortDate(reviewAt)} at '
                  '${MaterialLocalizations.of(context).formatTimeOfDay(TimeOfDay.fromDateTime(reviewAt))}.',
                ),
              OutlinedButton(
                onPressed: _busy ? null : () => _run(),
                child: const Text('Check review availability'),
              ),
            ]),
          if (turns.length > 1)
            _card([
              ExpansionTile(
                title: const Text('Earlier attempts'),
                textColor: Colors.white,
                collapsedTextColor: Colors.white,
                iconColor: Colors.white,
                collapsedIconColor: Colors.white,
                children: turns.take(turns.length - 1).map((turn) {
                  final answered = turn['answered']?.toString() ?? '';
                  final feedback = turn['feedback']?.toString() ?? '';
                  return Padding(
                    padding: const EdgeInsets.only(bottom: 8),
                    child: Text(
                      [
                        if (answered.isNotEmpty) 'You: $answered',
                        if (feedback.isNotEmpty) 'Sam: $feedback',
                      ].join('\n'),
                    ),
                  );
                }).toList(),
              ),
            ]),
          if (result != null) _resultCard(result),
          if (_ready && step != null && teaching)
            _learnCard(
              step,
              completed: completed,
              concepts: concepts,
              version: version,
              showCheck: showCheck,
              conceptIndex: session == null ? completed : index,
            ),
          if (questionBank != null)
            QuestionBankPanel(
              bank: questionBank,
              scopeKey: '${session?['key']}|$index',
              loadStory: _loadStory,
              onCheckAgain:
                  questionBank.status == QuestionBankStatus.preparing &&
                      _bankGaveUp
                  ? _checkBankAgain
                  : null,
            ),
          if (_ready && step != null && showCheck)
            _checkCard(
              step,
              completed: completed,
              concepts: concepts,
              total: total,
              finalChallenge: finalChallenge,
              turns: session == null ? turns : const [],
              sessionLabel: sessionLabel,
              recovery: recovery,
              sessionTitle:
                  session != null &&
                      phase == 'concept' &&
                      !teaching &&
                      index < titles.length
                  ? titles[index].toString()
                  : null,
            ),
          if (_busy)
            OutlinedButton(
              onPressed: () {
                _request?.cancel();
                _request = null;
                setState(() {
                  _busy = false;
                  _ready = false;
                });
                _syncQuestionBank();
                _run();
              },
              child: const Text('Stop'),
            ),
        ],
      ),
    );
  }
}
