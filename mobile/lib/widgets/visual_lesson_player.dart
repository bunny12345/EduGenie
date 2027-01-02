import 'dart:async';
import 'dart:math' as math;

import 'package:audioplayers/audioplayers.dart';
import 'package:flutter/material.dart';
import 'package:flutter/scheduler.dart';
import 'package:flutter_math_fork/flutter_math.dart';

import '../../config/env.dart';
import '../../models/question_bank.dart';
import '../../models/visual_lesson.dart';
import 'question_bank_panel.dart';

const visualSceneLabels = {
  'title': 'Intro', 'concept': 'Idea', 'sequence': 'Pattern', 'steps': 'Steps', 'graph': 'Graph', 'example': 'Worked example',
  'quiz': 'Try it', 'summary': 'Recap', 'realworld': 'Real world', 'gain': 'Why it matters',
};
const _speeds = [0.75, 1.0, 1.25, 1.5];
const _highlight = Color(0xFFFF4FD8);
const _chalk = Color(0xFFF4F1E6);
const _chalkMuted = Color(0xFFBFD3C6);
const _accent = Color(0xFFFFD66B);
const _board = Color(0xFF1F3B30);

/// Narrated, animated Unit video. Each scene has one narration clip; items
/// appear at the narration times measured when the clip was voiced.
class VisualMomentRef {
  /// Pauses the video and returns where it is; set by the player on screen.
  ({int scene, int timeMs}) Function()? take;
}

class VisualLessonPlayer extends StatefulWidget {
  final VisualVideo video;
  final String title;
  final String subtitle;
  final void Function(int scene, bool completed)? onProgress;
  final AudioPlayer? player;
  final VoidCallback? onNextPart;
  final double initialSpeed;
  final ValueChanged<double>? onSpeed;
  /// Shows "Ask Sam"; called with the paused scene and time.
  final void Function(int scene, int timeMs)? onAskSam;

  /// Lets a chat beside the video pause it and read where it stopped.
  final VisualMomentRef? momentRef;
  final VoidCallback? onPlay;
  /// Shrinks the board, without reflowing it, to leave room for that chat.
  final double? maxStageHeight;
  /// Fills the screen with the board. A tap shows or hides the controls, a double tap plays or pauses.
  final bool fullscreen;
  final VoidCallback? onToggleFullscreen;
  /// Mastery Path exam questions, numbered by this video's scenes.
  final List<VisualQuestionGroup> questions;
  /// Why questions are hidden, shown above the chapters.
  final String questionsMessage;

  const VisualLessonPlayer({super.key, required this.video, required this.title, this.subtitle = '', this.onProgress, this.player, this.onNextPart, this.initialSpeed = 1, this.onSpeed, this.onAskSam, this.momentRef, this.onPlay, this.maxStageHeight, this.fullscreen = false, this.onToggleFullscreen, this.questions = const [], this.questionsMessage = ''});

  @override
  State<VisualLessonPlayer> createState() => _VisualLessonPlayerState();
}

class _VisualLessonPlayerState extends State<VisualLessonPlayer> with SingleTickerProviderStateMixin {
  late final AudioPlayer _player = widget.player ?? AudioPlayer();
  late final Ticker _ticker;
  final List<StreamSubscription<Object?>> _subs = [];
  late int _index = widget.video.scenes.isEmpty ? 0 : widget.video.lastScene.clamp(0, widget.video.scenes.length - 1);
  int _t = 0;
  int _anchorMs = 0;
  DateTime _anchorAt = DateTime.now();
  int _generation = 0;
  // Stops narration that is still loading from starting while Sam is open.
  bool _held = false;
  bool _playing = false;
  // Whether narration should continue after a scene change or seek, even while a clip is still loading.
  bool _wantsPlay = false;
  int? _dragMs;
  // Full screen controls, hidden until the screen is tapped.
  bool _controlsShown = false;
  Timer? _hideTimer;
  bool _finished = false;
  bool _captions = true;
  late double _speed = widget.initialSpeed;
  String _audioError = '';

  List<VisualScene> get _scenes => widget.video.scenes;
  late final bool _illustrated = _scenes.any((scene) => scene.diagram.isNotEmpty);
  late final List<int> _offsets = _scenes.fold(<int>[0], (offsets, scene) => offsets..add(offsets.last + scene.durationMs));
  VisualScene? get _scene => _scenes.isEmpty ? null : _scenes[_index];
  int get _duration => math.max(_scene?.durationMs ?? 1, 1);

  @override
  void initState() {
    super.initState();
    _ticker = createTicker((_) => _tick());
    _subs
      ..add(_player.onPositionChanged.listen((position) {
        _anchorMs = position.inMilliseconds;
        _anchorAt = DateTime.now();
        if (!_playing && mounted) setState(() => _t = _anchorMs);
      }))
      ..add(_player.onPlayerComplete.listen((_) => _sceneEnded()))
      ..add(_player.onPlayerStateChanged.listen((state) {
        final playing = state == PlayerState.playing;
        _anchorAt = DateTime.now();
        if (playing && !_ticker.isActive) _ticker.start();
        if (!playing && _ticker.isActive) _ticker.stop();
        if (mounted && playing != _playing) {
          if (playing) widget.onPlay?.call();
          setState(() => _playing = playing);
          _scheduleHide();
        }
      }));
    widget.momentRef?.take = _takeMoment;
    WidgetsBinding.instance.addPostFrameCallback((_) => _load(autoplay: false));
  }

  ({int scene, int timeMs}) _takeMoment() {
    _held = true;
    _pause();
    return (scene: _index, timeMs: _t);
  }

  @override
  void didUpdateWidget(VisualLessonPlayer old) {
    super.didUpdateWidget(old);
    if (widget.fullscreen && !old.fullscreen) _controlsShown = false;
  }

  /// Controls fade away on their own while the video plays.
  void _scheduleHide() {
    _hideTimer?.cancel();
    if (!_controlsShown || !_playing) return;
    _hideTimer = Timer(const Duration(seconds: 4), () {
      if (mounted && _dragMs == null) setState(() => _controlsShown = false);
    });
  }

  void _toggleControls() {
    setState(() => _controlsShown = !_controlsShown);
    _scheduleHide();
  }

  @override
  void dispose() {
    _generation++;
    _hideTimer?.cancel();
    // The next part's player may already have registered itself.
    if (widget.momentRef?.take == _takeMoment) widget.momentRef!.take = null;
    _ticker.dispose();
    for (final sub in _subs) {
      sub.cancel();
    }
    if (widget.player == null) {
      _player.dispose();
    } else {
      _player.stop();
    }
    super.dispose();
  }

  void _tick() {
    if (!_playing || !mounted) return;
    final elapsed = DateTime.now().difference(_anchorAt).inMilliseconds * _speed;
    setState(() => _t = math.min(_anchorMs + elapsed.round(), _duration));
  }

  Future<void> _load({required bool autoplay, int offset = 0}) async {
    final scene = _scene;
    if (scene == null || !mounted) return;
    final generation = ++_generation;
    _wantsPlay = autoplay;
    setState(() {
      _t = offset;
      _anchorMs = offset;
      _audioError = '';
    });
    widget.onProgress?.call(_index, false);
    try {
      await _player.stop();
      if (generation != _generation || scene.audioUrl.isEmpty) return;
      await _player.setSourceUrl('${Env.apiBaseUrl}${scene.audioUrl}');
      if (generation != _generation) return;
      await _player.setPlaybackRate(_speed);
      if (offset > 0) await _player.seek(Duration(milliseconds: offset));
      if (generation != _generation) return;
      // Stopping the previous clip can report position 0 after the new offset was set.
      if (offset > 0) {
        setState(() {
          _t = offset;
          _anchorMs = offset;
        });
      }
      if (_wantsPlay && !_held) await _player.resume();
    } catch (_) {
      if (generation == _generation && mounted) setState(() => _audioError = 'Narration could not load. Reopen the video to refresh it.');
    }
  }

  void _sceneEnded() {
    if (!mounted) return;
    setState(() => _t = _duration);
    if (_index < _scenes.length - 1) {
      setState(() => _index++);
      _load(autoplay: true);
    } else {
      _wantsPlay = false;
      setState(() {
        _finished = true;
        _playing = false;
      });
      widget.onProgress?.call(_index, true);
    }
  }

  void _askSam() {
    final moment = _takeMoment();
    widget.onAskSam!(moment.scene, moment.timeMs);
  }

  Widget _atLeast({required double height, required Widget child}) => LayoutBuilder(builder: (context, constraints) {
        final laidOut = math.max(constraints.maxHeight, height);
        return FittedBox(child: SizedBox(width: constraints.maxWidth * laidOut / math.max(1, constraints.maxHeight), height: laidOut, child: child));
      });

  Widget _boundedStage(Widget stage) {
    final maxHeight = widget.maxStageHeight;
    if (maxHeight == null) return stage;
    return LayoutBuilder(builder: (context, constraints) => ConstrainedBox(
      constraints: BoxConstraints(maxHeight: maxHeight),
      child: FittedBox(child: SizedBox(width: constraints.maxWidth, child: stage)),
    ));
  }

  Future<void> _play() async {
    _held = false;
    if (_finished) {
      setState(() {
        _finished = false;
        _index = 0;
      });
      return _load(autoplay: true);
    }
    _wantsPlay = true;
    _anchorAt = DateTime.now();
    await _player.resume();
  }

  Future<void> _pause() {
    _wantsPlay = false;
    return _player.pause();
  }

  /// Jumps to [at] milliseconds from the start of the video.
  void _seek(int at) {
    if (_scenes.isEmpty) return;
    final index = _offsets.lastIndexWhere((start) => start <= at).clamp(0, _scenes.length - 1);
    // Stop just short of the clip end so playback can still finish the scene.
    final offset = (at - _offsets[index]).clamp(0, math.max(0, _scenes[index].durationMs - 250)).toInt();
    final resume = _playing || _wantsPlay;
    _held = false;
    setState(() {
      _dragMs = null;
      _finished = false;
      _index = index;
    });
    _load(autoplay: resume, offset: offset);
  }

  void _goTo(int next) {
    if (next < 0 || next >= _scenes.length) return;
    final wasPlaying = _playing || _wantsPlay;
    _held = false;
    setState(() {
      _finished = false;
      _index = next;
    });
    _load(autoplay: wasPlaying);
  }

  void _setSpeed(double speed) {
    setState(() => _speed = speed);
    _player.setPlaybackRate(speed);
    widget.onSpeed?.call(speed);
  }

  VisualQuestionGroup? _practiceFor(int scene) {
    for (final group in widget.questions) {
      if (group.scene == scene) return group;
    }
    return null;
  }

  /// Pauses the video and shows the exam questions for the concept taught in [scene].
  void _practice(VisualQuestionGroup group) {
    _pause();
    showModalBottomSheet<void>(
      context: context,
      isScrollControlled: true,
      showDragHandle: true,
      backgroundColor: const Color(0xff101a46),
      builder: (sheetContext) => DraggableScrollableSheet(
        expand: false,
        initialChildSize: .8,
        minChildSize: .4,
        maxChildSize: .95,
        builder: (context, controller) => SafeArea(
          child: ListView(
            controller: controller,
            padding: const EdgeInsets.fromLTRB(14, 0, 14, 14),
            children: [
              const Text('FROM YOUR MASTERY PATH QUESTION BANK',
                  style: TextStyle(color: Color(0xffc7bfff), fontSize: 11, fontWeight: FontWeight.w800, letterSpacing: .6)),
              const SizedBox(height: 4),
              Text(group.concept.isEmpty ? _scenes[group.scene].heading : group.concept,
                  style: const TextStyle(color: Colors.white, fontSize: 20, fontWeight: FontWeight.w800)),
              const SizedBox(height: 4),
              const Text('You just learned this idea. Try the question first, then reveal the steps.',
                  style: TextStyle(color: Colors.white70)),
              const SizedBox(height: 12),
              QuestionBankPanel(
                bank: QuestionBank(status: QuestionBankStatus.ready, concept: group.concept, items: group.items),
                scopeKey: 'visual-${group.scene}',
                title: group.items.length == 1 ? 'Exam question on this concept' : 'Exam questions on this concept',
              ),
              FilledButton.icon(
                onPressed: () {
                  Navigator.of(sheetContext).pop();
                  _play();
                },
                icon: const Icon(Icons.play_arrow_rounded),
                label: const Text('Back to the video'),
              ),
            ],
          ),
        ),
      ),
    );
  }

  void _chapters() {
    showModalBottomSheet<void>(
      context: context,
      showDragHandle: true,
      isScrollControlled: widget.questions.isNotEmpty,
      builder: (sheetContext) => SafeArea(
        child: ListView(
          shrinkWrap: true,
          children: [
            if (widget.questionsMessage.isNotEmpty)
              Padding(
                padding: const EdgeInsets.fromLTRB(16, 0, 16, 8),
                child: Text(widget.questionsMessage, style: Theme.of(sheetContext).textTheme.bodySmall),
              ),
            for (var i = 0; i < _scenes.length; i++)
              ListTile(
                selected: i == _index,
                leading: Text('${i + 1}', style: const TextStyle(fontWeight: FontWeight.w800)),
                title: Text(_scenes[i].heading),
                subtitle: _practiceFor(i) == null
                    ? Text(visualSceneLabels[_scenes[i].type] ?? 'Scene')
                    : Wrap(spacing: 8, runSpacing: 4, crossAxisAlignment: WrapCrossAlignment.center, children: [
                        Text(visualSceneLabels[_scenes[i].type] ?? 'Scene'),
                        ActionChip(
                          visualDensity: VisualDensity.compact,
                          materialTapTargetSize: MaterialTapTargetSize.padded,
                          avatar: const Text('📝'),
                          label: Text('${_practiceFor(i)!.items.length} ${_practiceFor(i)!.items.length == 1 ? 'question' : 'questions'}'),
                          onPressed: () {
                            Navigator.of(sheetContext).pop();
                            _practice(_practiceFor(i)!);
                          },
                        ),
                      ]),
                trailing: Text(formatVisualDuration(_scenes[i].durationMs)),
                onTap: () {
                  Navigator.of(sheetContext).pop();
                  _goTo(i);
                },
              ),
          ],
        ),
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    final scene = _scene;
    if (scene == null) return const Center(child: Text('This video has no scenes yet.'));
    final elapsed = _offsets[_index] + math.min<int>(_t, _duration);
    final practice = _practiceFor(_index);
    final caption = _captionLine(scene.words, _t);
    final thinking = _finished ? null : scene.pauses.where((pause) => _t >= pause.start && _t < pause.end).firstOrNull;

    final total = _offsets.last;
    final shown = _dragMs ?? elapsed;
    final shownScene = _dragMs == null ? _index : _offsets.lastIndexWhere((start) => start <= _dragMs!).clamp(0, _scenes.length - 1);

    // Full screen runs under the notch and home bar, so keep the lesson itself clear of them.
    final safe = widget.fullscreen ? MediaQuery.paddingOf(context) : EdgeInsets.zero;
    final noteBottom = widget.fullscreen && _controlsShown ? safe.bottom + 92 : safe.bottom + 10;
    final stage = GestureDetector(
            onTap: widget.fullscreen ? _toggleControls : (_playing ? _pause : _play),
            onDoubleTap: widget.fullscreen && !_finished ? () => _playing ? _pause() : _play() : null,
            child: Container(
              decoration: BoxDecoration(
                color: _board,
                gradient: const RadialGradient(center: Alignment(-.3, -.5), radius: 1.3, colors: [Color(0xFF2C5444), _board]),
                border: widget.fullscreen ? null : Border.all(color: const Color(0xFF8A5A33), width: 6),
                borderRadius: widget.fullscreen ? null : BorderRadius.circular(18),
              ),
              clipBehavior: Clip.antiAlias,
              child: Stack(
                children: [
                  Positioned.fill(
                    child: AnimatedSwitcher(
                      duration: const Duration(milliseconds: 350),
                      child: KeyedSubtree(
                        key: ValueKey(_index),
                        child: Padding(
                          padding: EdgeInsets.fromLTRB(16, 14, 16, scene.diagram.isEmpty ? 44 : 64) + safe,
                          child: VisualSceneStage(scene: scene, t: _t, duration: _duration),
                        ),
                      ),
                    ),
                  ),
                  if (thinking != null)
                    Positioned(
                      left: safe.left + 12,
                      right: safe.right + 12,
                      bottom: noteBottom,
                      child: IgnorePointer(child: _ThinkCard(question: thinking.question, seconds: ((thinking.end - _t) / 1000).ceil())),
                    )
                  else if (_captions && _t > 0 && caption.isNotEmpty)
                    Positioned(
                      left: safe.left + 12,
                      right: safe.right + 12,
                      bottom: noteBottom,
                      child: Center(
                        child: Container(
                          padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 5),
                          decoration: BoxDecoration(color: Colors.black.withValues(alpha: .55), borderRadius: BorderRadius.circular(8)),
                          child: Text(caption, textAlign: TextAlign.center, style: const TextStyle(color: Colors.white, fontSize: 12.5, height: 1.3)),
                        ),
                      ),
                    ),
                  if (!_playing && !_finished && !widget.fullscreen)
                    Align(
                      alignment: scene.diagram.isEmpty ? Alignment.center : Alignment.topRight,
                      child: Material(
                        color: Colors.white.withValues(alpha: .92),
                        shape: const CircleBorder(),
                        child: IconButton(
                          iconSize: scene.diagram.isEmpty ? 42 : 24,
                          tooltip: 'Play video',
                          onPressed: _play,
                          icon: const Icon(Icons.play_arrow_rounded, color: _board),
                        ),
                      ),
                    ),
                  if (_finished) _EndCard(onReplay: _play, onNextPart: widget.onNextPart),
                  if (_audioError.isNotEmpty)
                    Positioned(
                      top: safe.top + 8,
                      left: safe.left + 8,
                      right: safe.right + 8,
                      child: Text(_audioError, textAlign: TextAlign.center, style: const TextStyle(color: Color(0xFFFFB4BC), fontWeight: FontWeight.w700)),
                    ),
                ],
              ),
            ),
          );

    final scrubber = Row(
      children: [
        Text(formatVisualDuration(shown), style: const TextStyle(fontSize: 12, fontFeatures: [FontFeature.tabularFigures()])),
        const SizedBox(width: 8),
        Expanded(
          child: _Scrubber(
            offsets: _offsets,
            position: shown,
            onDrag: (at) => setState(() => _dragMs = at),
            onSeek: _seek,
            onCancel: () => setState(() => _dragMs = null),
          ),
        ),
        const SizedBox(width: 8),
        Text(formatVisualDuration(total), style: const TextStyle(fontSize: 12, fontFeatures: [FontFeature.tabularFigures()])),
      ],
    );
    final sceneLabel = 'Scene ${shownScene + 1} of ${_scenes.length} · ${_scenes[shownScene].heading}';
    final controls = Row(
      children: [
        IconButton(tooltip: 'Previous scene', onPressed: _index == 0 ? null : () => _goTo(_index - 1), icon: const Icon(Icons.skip_previous_rounded)),
        IconButton.filled(
          tooltip: _playing ? 'Pause' : 'Play',
          onPressed: _playing ? _pause : _play,
          icon: Icon(_playing ? Icons.pause_rounded : Icons.play_arrow_rounded),
        ),
        IconButton(
          tooltip: 'Next scene',
          onPressed: _index == _scenes.length - 1 ? null : () => _goTo(_index + 1),
          icon: const Icon(Icons.skip_next_rounded),
        ),
        Expanded(
          child: widget.fullscreen
              ? Padding(
                  padding: const EdgeInsets.symmetric(horizontal: 8),
                  child: Text(sceneLabel, maxLines: 1, overflow: TextOverflow.ellipsis, style: const TextStyle(fontSize: 12)),
                )
              : const SizedBox.shrink(),
        ),
        if (widget.fullscreen && widget.onAskSam != null)
          IconButton(tooltip: 'Ask Sam', onPressed: _askSam, icon: const Text('🙋', style: TextStyle(fontSize: 20))),
        IconButton(
          tooltip: 'Chapters',
          onPressed: _chapters,
          icon: Badge(
            isLabelVisible: widget.questions.isNotEmpty,
            label: Text('${widget.questions.fold<int>(0, (sum, group) => sum + group.items.length)}'),
            child: const Icon(Icons.list_rounded),
          ),
        ),
        IconButton(
          tooltip: 'Captions',
          isSelected: _captions,
          onPressed: () => setState(() => _captions = !_captions),
          icon: const Icon(Icons.closed_caption_off_outlined),
          selectedIcon: const Icon(Icons.closed_caption_rounded),
        ),
        PopupMenuButton<double>(
          tooltip: 'Playback speed',
          initialValue: _speed,
          onSelected: _setSpeed,
          itemBuilder: (_) => [for (final speed in _speeds) PopupMenuItem(value: speed, child: Text('$speed×'))],
          child: Padding(padding: const EdgeInsets.all(8), child: Text('$_speed×', style: const TextStyle(fontWeight: FontWeight.w800))),
        ),
        if (widget.onToggleFullscreen != null)
          IconButton(
            tooltip: widget.fullscreen ? 'Exit full screen' : 'Full screen',
            onPressed: widget.onToggleFullscreen,
            icon: Icon(widget.fullscreen ? Icons.fullscreen_exit_rounded : Icons.fullscreen_rounded),
          ),
      ],
    );

    if (widget.fullscreen) {
      // The keyboard or Sam's window can leave very little room, so scale down instead of overflowing.
      return Stack(fit: StackFit.expand, children: [
        _atLeast(height: 260, child: stage),
        Positioned(
          left: 0,
          right: 0,
          bottom: 0,
          child: IgnorePointer(
            ignoring: !_controlsShown,
            child: ExcludeSemantics(
              excluding: !_controlsShown,
              child: AnimatedOpacity(
                opacity: _controlsShown ? 1 : 0,
                duration: const Duration(milliseconds: 200),
                child: Listener(
                  onPointerDown: (_) => _hideTimer?.cancel(),
                  onPointerUp: (_) => _scheduleHide(),
                  onPointerCancel: (_) => _scheduleHide(),
                  child: Container(
                    color: Colors.black.withValues(alpha: .72),
                    padding: EdgeInsets.fromLTRB(safe.left + 12, 2, safe.right + 12, safe.bottom + 2),
                    child: Column(mainAxisSize: MainAxisSize.min, children: [
                      scrubber,
                      LayoutBuilder(builder: (context, constraints) => constraints.maxWidth >= 430
                          ? controls
                          : FittedBox(child: SizedBox(width: 430, child: controls))),
                    ]),
                  ),
                ),
              ),
            ),
          ),
        ),
      ]);
    }
    return Column(
      children: [
        _boundedStage(AspectRatio(aspectRatio: _illustrated && MediaQuery.sizeOf(context).width < 620 ? .73 : 4 / 3, child: stage)),
        const SizedBox(height: 8),
        scrubber,
        controls,
        Align(
          alignment: Alignment.centerLeft,
          child: Text(sceneLabel, style: Theme.of(context).textTheme.bodySmall),
        ),
        if (widget.onAskSam != null || practice != null) ...[
          const SizedBox(height: 10),
          Align(
            alignment: Alignment.centerLeft,
            child: Wrap(spacing: 8, runSpacing: 8, children: [
              if (widget.onAskSam != null) FilledButton.tonal(onPressed: _askSam, child: const Text('🙋 Ask Sam')),
              if (practice != null) OutlinedButton(onPressed: () => _practice(practice), child: const Text('📝 Practise this concept')),
            ]),
          ),
        ],
      ],
    );
  }
}

String _captionLine(List<VisualWord> words, int t) {
  if (words.isEmpty) return '';
  var current = words.lastIndexWhere((word) => word.start <= t);
  if (current < 0) current = 0;
  final start = (current ~/ 12) * 12;
  return words.sublist(start, math.min(start + 12, words.length)).map((word) => word.word).join(' ');
}

class _ThinkCard extends StatelessWidget {
  final String question;
  final int seconds;
  const _ThinkCard({required this.question, required this.seconds});

  @override
  Widget build(BuildContext context) => Container(
        padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 8),
        decoration: BoxDecoration(color: Colors.black.withValues(alpha: .85), border: Border.all(color: _accent, width: 2), borderRadius: BorderRadius.circular(12)),
        child: Row(
          children: [
            CircleAvatar(radius: 15, backgroundColor: _accent, child: Text('$seconds', style: const TextStyle(color: _board, fontWeight: FontWeight.w900))),
            const SizedBox(width: 10),
            Expanded(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                mainAxisSize: MainAxisSize.min,
                children: [
                  const Text('🤔 Your turn — think!', style: TextStyle(color: _accent, fontWeight: FontWeight.w900, fontSize: 12.5)),
                  Text(question.isEmpty ? 'Which one is right?' : question,
                      maxLines: 4, overflow: TextOverflow.ellipsis, style: const TextStyle(color: Colors.white, fontSize: 12.5, height: 1.3)),
                ],
              ),
            ),
          ],
        ),
      );
}

/// Progress bar that can be tapped or dragged to any moment, split at scene boundaries.
class _Scrubber extends StatelessWidget {
  final List<int> offsets;
  final int position;
  final ValueChanged<int> onDrag;
  final ValueChanged<int> onSeek;
  final VoidCallback onCancel;
  const _Scrubber({required this.offsets, required this.position, required this.onDrag, required this.onSeek, required this.onCancel});

  @override
  Widget build(BuildContext context) {
    final brand = Theme.of(context).colorScheme.primary;
    final total = math.max(1, offsets.last);
    return LayoutBuilder(builder: (context, constraints) {
      int at(Offset local) => (local.dx / constraints.maxWidth * total).round().clamp(0, total);
      var dragged = position;
      return Semantics(
        slider: true,
        label: 'Video position',
        value: formatVisualDuration(position),
        increasedValue: formatVisualDuration(math.min(total, position + 10000)),
        decreasedValue: formatVisualDuration(math.max(0, position - 10000)),
        onIncrease: () => onSeek(math.min(total, position + 10000)),
        onDecrease: () => onSeek(math.max(0, position - 10000)),
        child: GestureDetector(
          behavior: HitTestBehavior.opaque,
          excludeFromSemantics: true,
          onTapUp: (tap) => onSeek(at(tap.localPosition)),
          onHorizontalDragStart: (drag) => onDrag(dragged = at(drag.localPosition)),
          onHorizontalDragUpdate: (drag) => onDrag(dragged = at(drag.localPosition)),
          onHorizontalDragEnd: (_) => onSeek(dragged),
          onHorizontalDragCancel: onCancel,
          child: CustomPaint(
            size: Size(constraints.maxWidth, 32),
            painter: _ScrubberPainter(offsets, position, brand),
          ),
        ),
      );
    });
  }
}

class _ScrubberPainter extends CustomPainter {
  final List<int> offsets;
  final int position;
  final Color color;
  _ScrubberPainter(this.offsets, this.position, this.color);

  @override
  void paint(Canvas canvas, Size size) {
    final total = math.max(1, offsets.last);
    final y = size.height / 2;
    final played = size.width * (position / total).clamp(0, 1);
    // Too many scene gaps would hide the bar itself on long videos.
    final marks = offsets.length > 49 ? [0, total] : offsets;
    for (var i = 0; i < marks.length - 1; i++) {
      final left = size.width * marks[i] / total;
      final right = math.max(left + 1, size.width * marks[i + 1] / total - (i < marks.length - 2 ? 2 : 0));
      canvas.drawRRect(RRect.fromLTRBR(left, y - 3, right, y + 3, const Radius.circular(3)), Paint()..color = color.withValues(alpha: .2));
      if (played > left) {
        canvas.drawRRect(RRect.fromLTRBR(left, y - 3, math.min(right, played), y + 3, const Radius.circular(3)), Paint()..color = color);
      }
    }
    canvas.drawCircle(Offset(played.clamp(7, math.max(7, size.width - 7)).toDouble(), y), 7, Paint()..color = color);
  }

  @override
  bool shouldRepaint(_ScrubberPainter old) => old.position != position || old.offsets != offsets || old.color != color;
}

class _EndCard extends StatelessWidget {
  final VoidCallback onReplay;
  final VoidCallback? onNextPart;
  const _EndCard({required this.onReplay, this.onNextPart});

  @override
  Widget build(BuildContext context) => Positioned.fill(
        child: Container(
          color: Colors.black.withValues(alpha: .62),
          padding: const EdgeInsets.all(20),
          child: Center(
            child: SingleChildScrollView(
              child: Column(
                mainAxisSize: MainAxisSize.min,
                children: [
                  const Text('🎉', style: TextStyle(fontSize: 40)),
                  Text(onNextPart == null ? 'Video complete!' : 'Part complete!', style: const TextStyle(color: Colors.white, fontSize: 20, fontWeight: FontWeight.w900)),
                  const SizedBox(height: 6),
                  Text(onNextPart == null ? 'Great focus. Try the Mastery Path for this Unit to practise what you just learned.' : 'Keep going with the next part of this Unit.',
                      textAlign: TextAlign.center, style: const TextStyle(color: Colors.white70)),
                  const SizedBox(height: 12),
                  if (onNextPart != null) FilledButton(onPressed: onNextPart, child: const Text('Continue to next part')),
                  FilledButton.icon(onPressed: onReplay, icon: const Icon(Icons.replay_rounded), label: const Text('Watch again')),
                ],
              ),
            ),
          ),
        ),
      );
}

/// One storyboard scene at narration time [t] (milliseconds).
class VisualSceneStage extends StatelessWidget {
  final VisualScene scene;
  final int t;
  final int duration;
  const VisualSceneStage({super.key, required this.scene, required this.t, required this.duration});

  @override
  Widget build(BuildContext context) {
    final items = scene.items;
    final Widget body = scene.diagram.isNotEmpty ? _IllustratedScene(scene: scene, t: t) : switch (scene.type) {
      'sequence' => _SequenceScene(scene: scene, t: t),
      'graph' => _GraphScene(scene: scene, t: t, duration: duration),
      'quiz' => _QuizScene(scene: scene, t: t),
      'title' => Column(
          mainAxisAlignment: MainAxisAlignment.center,
          children: [for (final item in items) _Reveal(on: t >= item.at, child: _VisualCard(item: item, centered: true))],
        ),
      _ => _ItemsScene(scene: scene, t: t),
    };
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Container(
          padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 3),
          decoration: BoxDecoration(color: _accent.withValues(alpha: .18), borderRadius: BorderRadius.circular(99)),
          child: Text((visualSceneLabels[scene.type] ?? 'Scene').toUpperCase(),
              style: const TextStyle(color: _accent, fontSize: 10, fontWeight: FontWeight.w900, letterSpacing: .8)),
        ),
        const SizedBox(height: 6),
        Padding(
          padding: EdgeInsets.only(right: scene.diagram.isEmpty ? 0 : 34),
          child: Text(scene.heading, style: const TextStyle(color: _chalk, fontSize: 19, fontWeight: FontWeight.w900, height: 1.15)),
        ),
        const SizedBox(height: 10),
        Expanded(child: body),
        if (scene.type == 'gain' && t >= duration - 2500)
          const Center(child: Text('🌱 You are building a useful way to think!', style: TextStyle(color: _accent, fontWeight: FontWeight.w900))),
      ],
    );
  }
}

class _IllustratedScene extends StatelessWidget {
  final VisualScene scene;
  final int t;
  const _IllustratedScene({required this.scene, required this.t});

  @override
  Widget build(BuildContext context) {
    final index = scene.items.lastIndexWhere((item) => t >= item.at);
    final labels = scene.diagram.where((mark) => mark.shape == 'label' && t >= mark.at).map((mark) => mark.text);
    final board = Semantics(
      image: true,
      label: [scene.heading, ...labels].join(', '),
      child: DecoratedBox(
        decoration: BoxDecoration(color: Colors.black12, borderRadius: BorderRadius.circular(12)),
        child: CustomPaint(painter: _DiagramPainter(scene.diagram, t, MediaQuery.disableAnimationsOf(context))),
      ),
    );
    final note = index < 0 ? const SizedBox.shrink() : SingleChildScrollView(
      key: ValueKey(index),
      child: _VisualCard(item: scene.items[index], highlight: true),
    );
    return LayoutBuilder(builder: (context, constraints) {
      final wide = constraints.maxWidth > constraints.maxHeight * 1.4;
      return Flex(
        direction: wide ? Axis.horizontal : Axis.vertical,
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Expanded(flex: 3, child: board),
          const SizedBox(width: 8, height: 8),
          Expanded(flex: 2, child: Align(alignment: wide ? Alignment.center : Alignment.topCenter, child: note)),
        ],
      );
    });
  }
}

/// Same fixed board, geometry and audio timestamps as the web SVG.
class _DiagramPainter extends CustomPainter {
  final List<DiagramMark> marks;
  final int t;
  final bool reduced;
  _DiagramPainter(this.marks, this.t, this.reduced);

  @override
  void paint(Canvas canvas, Size size) {
    if (size.isEmpty) return;
    final scale = math.min(size.width / 400, size.height / 300);
    canvas.save();
    canvas.translate((size.width - 400 * scale) / 2, (size.height - 300 * scale) / 2);
    canvas.scale(scale);
    for (final mark in marks) {
      final lit = mark.litAt(t);
      if (t < mark.at || (mark.flash && !lit)) continue;
      final progress = reduced ? 1.0 : math.min(1.0, (t - mark.at) / mark.ms);
      final c = mark.coords;
      final pos = Offset(c[0], c[1]);
      final color = lit ? _highlight : Color(mark.color);
      final pen = Paint()
        ..color = color
        ..strokeWidth = lit ? 6 : 3
        ..style = PaintingStyle.stroke
        ..strokeCap = StrokeCap.round
        ..strokeJoin = StrokeJoin.round;
      final fill = Paint()..color = color;
      switch (mark.shape) {
        case 'label':
          final painter = TextPainter(
            text: TextSpan(text: mark.text, style: TextStyle(
              color: (lit ? Colors.white : color).withValues(alpha: progress), fontSize: 19, fontWeight: FontWeight.w800,
              shadows: lit ? null : const [Shadow(blurRadius: 4), Shadow(blurRadius: 3)],
            )),
            textDirection: TextDirection.ltr,
          )..layout();
          final origin = Offset((pos.dx - painter.width / 2).clamp(0, math.max(0.0, 400 - painter.width)).toDouble(), pos.dy - painter.height / 2);
          if (lit) {
            canvas.drawRRect(RRect.fromRectAndRadius((origin & painter.size).inflate(4), const Radius.circular(8)), fill);
          }
          painter.paint(canvas, origin);
          painter.dispose();
        case 'dot':
          canvas.drawCircle(pos, 5 * progress, fill);
        case 'move':
          canvas.drawCircle(Offset.lerp(pos, Offset(c[2], c[3]), progress)!, 6, fill);
        case 'circle':
        case 'ellipse':
          final rect = Rect.fromCenter(center: pos, width: c[2] * 2, height: (mark.shape == 'circle' ? c[2] : c[3]) * 2);
          canvas.drawArc(rect, 0, 2 * math.pi * progress, false, pen);
        case 'arc':
        case 'wedge':
          final sector = mark.shape == 'wedge';
          canvas.drawArc(Rect.fromCircle(center: pos, radius: c[2]), c[3] * math.pi / 180, c[4] * math.pi / 180 * progress, sector,
              sector ? (fill..color = color.withValues(alpha: .17)) : (pen..strokeWidth = lit ? 8 : 5));
        case 'line':
        case 'polygon':
        case 'tip':
          final path = Path()..moveTo(pos.dx, pos.dy);
          for (var i = 2; i < c.length; i += 2) {
            path.lineTo(c[i], c[i + 1]);
          }
          if (mark.shape != 'line') {
            path.close();
            canvas.drawPath(path, fill..color = color.withValues(alpha: mark.shape == 'tip' ? progress : .16 * progress));
          }
          if (mark.shape == 'tip') continue;
          if (progress >= 1) {
            canvas.drawPath(path, pen);
          } else {
            for (final metric in path.computeMetrics()) {
              canvas.drawPath(metric.extractPath(0, metric.length * progress), pen);
            }
          }
      }
    }
    canvas.restore();
  }

  @override
  bool shouldRepaint(_DiagramPainter old) => marks != old.marks || t != old.t || reduced != old.reduced;
}

class _Reveal extends StatelessWidget {
  final bool on;
  final Widget child;
  const _Reveal({required this.on, required this.child});

  @override
  Widget build(BuildContext context) => AnimatedOpacity(
        opacity: on ? 1 : 0,
        duration: const Duration(milliseconds: 420),
        child: AnimatedSlide(offset: on ? Offset.zero : const Offset(0, .15), duration: const Duration(milliseconds: 420), curve: Curves.easeOutBack, child: child),
      );
}

class _Tex extends StatelessWidget {
  final String tex;
  final double size;
  const _Tex(this.tex, {this.size = 17});

  @override
  Widget build(BuildContext context) => SingleChildScrollView(
        scrollDirection: Axis.horizontal,
        child: Math.tex(
          tex,
          mathStyle: MathStyle.display,
          textStyle: TextStyle(color: _accent, fontSize: size),
          onErrorFallback: (_) => Text(tex, style: TextStyle(color: _accent, fontSize: size)),
        ),
      );
}

class _VisualCard extends StatelessWidget {
  final VisualItem item;
  final bool centered;
  final bool highlight;
  final Color? tint;
  const _VisualCard({required this.item, this.centered = false, this.highlight = false, this.tint});

  @override
  Widget build(BuildContext context) {
    final align = centered ? CrossAxisAlignment.center : CrossAxisAlignment.start;
    return Container(
      margin: const EdgeInsets.only(bottom: 8),
      padding: const EdgeInsets.all(10),
      decoration: BoxDecoration(
        color: (tint ?? Colors.white).withValues(alpha: highlight ? .16 : .07),
        border: Border.all(color: highlight ? _accent : Colors.white.withValues(alpha: .14)),
        borderRadius: BorderRadius.circular(12),
      ),
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.start,
        mainAxisAlignment: centered ? MainAxisAlignment.center : MainAxisAlignment.start,
        children: [
          if (item.emoji.isNotEmpty) Padding(padding: const EdgeInsets.only(right: 8), child: Text(item.emoji, style: const TextStyle(fontSize: 22))),
          Flexible(
            child: Column(
              crossAxisAlignment: align,
              children: [
                if (item.title.isNotEmpty) Text(item.title, textAlign: centered ? TextAlign.center : null, style: const TextStyle(color: _chalk, fontWeight: FontWeight.w900, fontSize: 14.5)),
                if (item.text.isNotEmpty) Text(item.text, textAlign: centered ? TextAlign.center : null, style: const TextStyle(color: _chalkMuted, fontSize: 13, height: 1.3)),
                if (item.math.isNotEmpty) Padding(padding: const EdgeInsets.only(top: 4), child: _Tex(item.math)),
              ],
            ),
          ),
        ],
      ),
    );
  }
}

class _ItemsScene extends StatelessWidget {
  final VisualScene scene;
  final int t;
  const _ItemsScene({required this.scene, required this.t});

  @override
  Widget build(BuildContext context) {
    final items = scene.items;
    final lastOn = items.lastIndexWhere((item) => t >= item.at);
    final tint = switch (scene.type) { 'realworld' => const Color(0xFF7FD3FF), 'gain' => const Color(0xFF9BE59B), _ => null };
    return ListView(
      physics: const ClampingScrollPhysics(),
      padding: EdgeInsets.zero,
      children: [
        for (var i = 0; i < items.length; i++)
          _Reveal(
            on: t >= items[i].at,
            child: _VisualCard(
              item: scene.type == 'summary' && items[i].emoji.isEmpty
                  ? VisualItem(title: items[i].title, text: items[i].text, math: items[i].math, emoji: '✅', at: items[i].at)
                  : items[i],
              tint: tint,
              highlight: i == lastOn || (scene.type == 'example' && i == items.length - 1 && t >= items[i].at),
            ),
          ),
      ],
    );
  }
}

num? _numeric(String value) => RegExp(r'^-?\d+(\.\d+)?$').hasMatch(value.trim()) ? num.parse(value.trim()) : null;

class _SequenceScene extends StatelessWidget {
  final VisualScene scene;
  final int t;
  const _SequenceScene({required this.scene, required this.t});

  @override
  Widget build(BuildContext context) {
    final items = scene.items;
    final lastOn = items.lastIndexWhere((item) => t >= item.at);
    return Center(
      child: Wrap(
        alignment: WrapAlignment.center,
        crossAxisAlignment: WrapCrossAlignment.center,
        runSpacing: 10,
        children: [
          for (var i = 0; i < items.length; i++) ...[
            if (i > 0)
              _Reveal(
                on: t >= items[i].at,
                child: Padding(
                  padding: const EdgeInsets.symmetric(horizontal: 4),
                  child: Text(_gap(items[i - 1], items[i]), style: const TextStyle(color: _accent, fontWeight: FontWeight.w900, fontSize: 13)),
                ),
              ),
            _Reveal(
              on: t >= items[i].at,
              child: AnimatedContainer(
                duration: const Duration(milliseconds: 300),
                padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 8),
                decoration: BoxDecoration(
                  color: Colors.white.withValues(alpha: i == lastOn ? .2 : .08),
                  border: Border.all(color: i == lastOn ? _accent : Colors.white24, width: 1.5),
                  borderRadius: BorderRadius.circular(12),
                ),
                child: Column(
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    items[i].math.isNotEmpty
                        ? Math.tex(items[i].math, textStyle: const TextStyle(color: _chalk, fontSize: 18), onErrorFallback: (_) => Text(items[i].math, style: const TextStyle(color: _chalk)))
                        : Text(items[i].label, style: const TextStyle(color: _chalk, fontSize: 18, fontWeight: FontWeight.w900)),
                    Text('${i + 1}', style: const TextStyle(color: _chalkMuted, fontSize: 9)),
                  ],
                ),
              ),
            ),
          ],
        ],
      ),
    );
  }

  static String _gap(VisualItem previous, VisualItem item) {
    final a = _numeric(previous.label);
    final b = _numeric(item.label);
    if (a == null || b == null) return '→';
    final gap = b - a;
    final value = gap.abs();
    return '${gap >= 0 ? '+' : '−'}${value == value.roundToDouble() ? value.round() : value}';
  }
}

class _GraphScene extends StatelessWidget {
  final VisualScene scene;
  final int t;
  final int duration;
  const _GraphScene({required this.scene, required this.t, required this.duration});

  @override
  Widget build(BuildContext context) {
    final points = scene.points;
    final start = scene.items.isEmpty ? 0 : scene.items.first.at;
    final count = [for (var i = 0; i < points.length; i++) i].where((i) => t >= start + ((duration - start) * .7 * i) / math.max(points.length, 1)).length;
    final notes = scene.items.where((item) => t >= item.at).toList();
    return Column(
      children: [
        Expanded(flex: 3, child: CustomPaint(size: Size.infinite, painter: _GraphPainter(points, count))),
        if (notes.isNotEmpty)
          Flexible(
            flex: 2,
            child: ListView(padding: const EdgeInsets.only(top: 6), children: [for (final item in notes) _VisualCard(item: item)]),
          ),
      ],
    );
  }
}

class _GraphPainter extends CustomPainter {
  final List<({double x, double y})> points;
  final int count;
  _GraphPainter(this.points, this.count);

  @override
  void paint(Canvas canvas, Size size) {
    if (points.isEmpty) return;
    final minX = math.min(0.0, points.map((p) => p.x).reduce(math.min));
    final maxX = math.max(1.0, points.map((p) => p.x).reduce(math.max));
    final minY = math.min(0.0, points.map((p) => p.y).reduce(math.min));
    final maxY = math.max(1.0, points.map((p) => p.y).reduce(math.max));
    const left = 26.0, bottom = 18.0, top = 18.0, right = 10.0;
    Offset at(({double x, double y}) p) => Offset(
          left + (p.x - minX) / ((maxX - minX) == 0 ? 1 : maxX - minX) * (size.width - left - right),
          size.height - bottom - (p.y - minY) / ((maxY - minY) == 0 ? 1 : maxY - minY) * (size.height - bottom - top),
        );
    final axis = Paint()
      ..color = _chalkMuted
      ..strokeWidth = 1.5;
    final origin = at((x: 0, y: 0));
    canvas.drawLine(Offset(left, origin.dy), Offset(size.width - right, origin.dy), axis);
    canvas.drawLine(Offset(origin.dx, size.height - bottom), Offset(origin.dx, top - 8), axis);
    _label(canvas, 'x', Offset(size.width - 5, origin.dy - 6));
    _label(canvas, 'y', Offset(origin.dx - 9, 8));
    final line = Paint()
      ..color = _accent
      ..strokeWidth = 3
      ..style = PaintingStyle.stroke;
    final path = Path();
    for (var i = 0; i < count; i++) {
      final o = at(points[i]);
      i == 0 ? path.moveTo(o.dx, o.dy) : path.lineTo(o.dx, o.dy);
      canvas.drawLine(Offset(o.dx, origin.dy), o, Paint()..color = Colors.white24);
    }
    canvas.drawPath(path, line);
    for (var i = 0; i < count; i++) {
      final o = at(points[i]);
      canvas.drawCircle(o, 5, Paint()..color = _accent);
      _label(canvas, _fmt(points[i].y), o.translate(0, -14));
    }
    for (final p in points) {
      _label(canvas, _fmt(p.x), Offset(at(p).dx, size.height - bottom + 9));
    }
  }

  static String _fmt(double value) => value == value.roundToDouble() ? '${value.round()}' : '$value';

  void _label(Canvas canvas, String text, Offset center) {
    final painter = TextPainter(text: TextSpan(text: text, style: const TextStyle(color: _chalk, fontSize: 10, fontWeight: FontWeight.w700)), textDirection: TextDirection.ltr)..layout();
    painter.paint(canvas, center - Offset(painter.width / 2, painter.height / 2));
  }

  @override
  bool shouldRepaint(_GraphPainter old) => old.count != count || old.points != points;
}

class _QuizScene extends StatelessWidget {
  final VisualScene scene;
  final int t;
  const _QuizScene({required this.scene, required this.t});

  @override
  Widget build(BuildContext context) {
    const letters = ['A', 'B', 'C', 'D'];
    final revealed = scene.revealAt != null && t >= scene.revealAt!;
    return ListView(
      padding: EdgeInsets.zero,
      children: [
        if (!revealed) const Padding(padding: EdgeInsets.only(bottom: 8), child: Text('⏸️ Pause and think — which one is right?', style: TextStyle(color: _accent, fontWeight: FontWeight.w800))),
        for (var i = 0; i < scene.items.length && i < letters.length; i++)
          _Reveal(
            on: t >= scene.items[i].at,
            child: AnimatedOpacity(
              duration: const Duration(milliseconds: 300),
              opacity: revealed && letters[i] != scene.answer ? .4 : 1,
              child: Container(
                margin: const EdgeInsets.only(bottom: 8),
                padding: const EdgeInsets.all(10),
                decoration: BoxDecoration(
                  color: revealed && letters[i] == scene.answer ? const Color(0xFF2FBF71).withValues(alpha: .25) : Colors.white.withValues(alpha: .07),
                  border: Border.all(color: revealed && letters[i] == scene.answer ? const Color(0xFF7DE3A8) : Colors.white24),
                  borderRadius: BorderRadius.circular(12),
                ),
                child: Row(
                  children: [
                    CircleAvatar(radius: 13, backgroundColor: _accent, child: Text(letters[i], style: const TextStyle(color: _board, fontWeight: FontWeight.w900, fontSize: 12))),
                    const SizedBox(width: 10),
                    Expanded(
                      child: scene.items[i].math.isNotEmpty
                          ? _Tex(scene.items[i].math, size: 15)
                          : Text(scene.items[i].label, style: const TextStyle(color: _chalk, fontWeight: FontWeight.w700)),
                    ),
                    if (revealed && letters[i] == scene.answer) const Icon(Icons.check_circle_rounded, color: Color(0xFF7DE3A8), semanticLabel: 'Correct answer'),
                  ],
                ),
              ),
            ),
          ),
      ],
    );
  }
}
