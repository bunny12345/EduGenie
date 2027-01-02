import 'dart:async';
import 'dart:math' as math;

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../models/visual_lesson.dart';
import '../../state/quick_sam_provider.dart';
import '../../state/student_providers.dart';
import '../../theme/app_colors.dart';
import '../../widgets/quick_sam_bubble.dart';
import '../../widgets/section_card.dart';
import '../../widgets/student_page_refresh.dart';
import '../../widgets/visual_lesson_player.dart';

String _subjectIcon(String subject) {
  final s = subject.toLowerCase();
  if (s.contains('math')) return '📐';
  if (s.contains('phys')) return '⚡';
  if (s.contains('chem')) return '⚗️';
  if (s.contains('bio')) return '🧬';
  if (s.contains('science')) return '🔬';
  if (RegExp('social|history|geo|civic|econ').hasMatch(s)) return '🌍';
  if (RegExp('english|hindi|malayalam|tamil|language').hasMatch(s)) return '📖';
  return '✨';
}

/// Visual Learning — narrated, animated Unit videos (mirrors web `VisualLearning.jsx`).
class StudentLibraryScreen extends ConsumerStatefulWidget {
  const StudentLibraryScreen({super.key});

  @override
  ConsumerState<StudentLibraryScreen> createState() => _StudentLibraryScreenState();
}

class _StudentLibraryScreenState extends ConsumerState<StudentLibraryScreen> {
  String _subject = 'All';
  String _opening = '';

  Future<void> _open(VisualUnit unit) async {
    if (unit.video == null || _opening.isNotEmpty) return;
    setState(() => _opening = unit.lessonId);
    try {
      final video = await ref.read(studentApiServiceProvider).getVisualVideo(unit.lessonId);
      if (!mounted) return;
      await Navigator.of(context).push(MaterialPageRoute<void>(builder: (_) => VisualLessonScreen(unit: unit, video: video)));
      if (mounted) ref.invalidate(visualLessonsProvider);
    } catch (e) {
      if (mounted) ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text('Unable to open this video: $e')));
    } finally {
      if (mounted) setState(() => _opening = '');
    }
  }

  @override
  Widget build(BuildContext context) {
    final unitsAsync = ref.watch(visualLessonsProvider);
    final colors = AppColors.of(context);

    return StudentPageRefresh(
      providers: [visualLessonsProvider],
      child: Scaffold(
        appBar: AppBar(title: const Text('Visual Learning')),
        floatingActionButton: const QuickSamBubble(),
        body: RefreshIndicator(
          onRefresh: () async => ref.invalidate(visualLessonsProvider),
          child: unitsAsync.when(
            loading: () => ListView(padding: const EdgeInsets.all(16), children: const [SkeletonBox(height: 300)]),
            error: (e, _) => ListView(padding: const EdgeInsets.all(16), children: [ErrorInline(message: 'Unable to load Visual Learning: $e')]),
            data: (all) {
              final units = [...all]..sort((a, b) {
                  final ready = (b.video != null ? 1 : 0) - (a.video != null ? 1 : 0);
                  if (ready != 0) return ready;
                  final subject = a.subject.compareTo(b.subject);
                  return subject != 0 ? subject : a.orderIndex.compareTo(b.orderIndex);
                });
              final subjects = ['All', ...{for (final unit in units) unit.subject}];
              final visible = units.where((unit) => _subject == 'All' || unit.subject == _subject).toList();
              final ready = units.where((unit) => unit.video != null).length;
              return ListView(
                padding: const EdgeInsets.all(16),
                children: [
                  Container(
                    padding: const EdgeInsets.all(16),
                    decoration: BoxDecoration(
                      gradient: const LinearGradient(colors: [Color(0xFF1F3B30), Color(0xFF2C5444)]),
                      borderRadius: BorderRadius.circular(20),
                    ),
                    child: Row(
                      children: [
                        ClipRRect(
                          borderRadius: BorderRadius.circular(14),
                          child: Image.asset('assets/gifs/visual-learning.gif', width: 64, height: 64, fit: BoxFit.cover),
                        ),
                        const SizedBox(width: 14),
                        Expanded(
                          child: Column(
                            crossAxisAlignment: CrossAxisAlignment.start,
                            children: [
                              const Text('Watch it. See it. Get it.', style: TextStyle(color: Colors.white, fontSize: 17, fontWeight: FontWeight.w900)),
                              const SizedBox(height: 4),
                              const Text('Sam explains each Unit with animations, worked steps, a quick “Try it” and real-world uses.',
                                  style: TextStyle(color: Color(0xFFCFE3D7), fontSize: 12.5, height: 1.35)),
                              if (units.isNotEmpty)
                                Padding(
                                  padding: const EdgeInsets.only(top: 6),
                                  child: Text('$ready of ${units.length} Units ready', style: const TextStyle(color: Color(0xFFFFD66B), fontSize: 12, fontWeight: FontWeight.w800)),
                                ),
                            ],
                          ),
                        ),
                      ],
                    ),
                  ),
                  const SizedBox(height: 14),
                  if (subjects.length > 2)
                    SizedBox(
                      height: 40,
                      child: ListView(
                        scrollDirection: Axis.horizontal,
                        children: [
                          for (final subject in subjects)
                            Padding(
                              padding: const EdgeInsets.only(right: 8),
                              child: ChoiceChip(
                                label: Text(subject == 'All' ? 'All subjects' : '${_subjectIcon(subject)} $subject'),
                                selected: _subject == subject,
                                onSelected: (_) => setState(() => _subject = subject),
                              ),
                            ),
                        ],
                      ),
                    ),
                  if (units.isEmpty)
                    Padding(
                      padding: const EdgeInsets.only(top: 8),
                      child: Text('Your Units will appear here once your school adds them.', style: TextStyle(color: colors.muted, fontSize: 13)),
                    ),
                  for (final unit in visible) _UnitCard(unit: unit, opening: _opening == unit.lessonId, onTap: () => _open(unit)),
                ],
              );
            },
          ),
        ),
      ),
    );
  }
}

class _UnitCard extends StatelessWidget {
  final VisualUnit unit;
  final bool opening;
  final VoidCallback onTap;
  const _UnitCard({required this.unit, required this.opening, required this.onTap});

  @override
  Widget build(BuildContext context) {
    final video = unit.video;
    final color = SubjectPalette.colorFor(unit.subject);
    final colors = AppColors.of(context);
    return Padding(
      padding: const EdgeInsets.only(top: 10),
      child: Opacity(
        opacity: video == null ? .62 : 1,
        child: SectionCard(
          padding: EdgeInsets.zero,
          child: InkWell(
            borderRadius: BorderRadius.circular(18),
            onTap: video == null ? null : onTap,
            child: Padding(
              padding: const EdgeInsets.all(12),
              child: Row(
                children: [
                  Container(
                    width: 84,
                    height: 64,
                    decoration: BoxDecoration(
                      gradient: LinearGradient(colors: [color, Color.lerp(color, Colors.black, .35)!], begin: Alignment.topLeft, end: Alignment.bottomRight),
                      borderRadius: BorderRadius.circular(14),
                    ),
                    child: Stack(
                      alignment: Alignment.center,
                      children: [
                        Text(_subjectIcon(unit.subject), style: const TextStyle(fontSize: 26)),
                        if (video != null)
                          Positioned(
                            right: 5,
                            bottom: 4,
                            child: Text(video.partCount > 1 ? '${video.partCount} videos' : formatVisualDuration(video.durationMs),
                                style: const TextStyle(color: Colors.white, fontSize: 10, fontWeight: FontWeight.w800)),
                          ),
                        if (opening) const SizedBox(width: 28, height: 28, child: CircularProgressIndicator(strokeWidth: 3, color: Colors.white)),
                      ],
                    ),
                  ),
                  const SizedBox(width: 12),
                  Expanded(
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Text('${unit.subject} · ${unit.className}'.toUpperCase(), style: TextStyle(color: colors.muted, fontSize: 10, fontWeight: FontWeight.w800)),
                        const SizedBox(height: 2),
                        Text(unit.title, maxLines: 2, overflow: TextOverflow.ellipsis, style: const TextStyle(fontWeight: FontWeight.w800, fontSize: 14.5)),
                        const SizedBox(height: 6),
                        if (video == null)
                          Text('Coming soon · Sam is preparing this animation.', style: TextStyle(color: colors.muted, fontSize: 12))
                        else
                          Row(
                            children: [
                              Expanded(
                                child: ClipRRect(
                                  borderRadius: BorderRadius.circular(4),
                                  child: LinearProgressIndicator(minHeight: 5, value: video.progress, color: color, backgroundColor: color.withValues(alpha: .15)),
                                ),
                              ),
                              const SizedBox(width: 8),
                              Text(video.completed ? '✓ Watched' : '${(video.progress * 100).round()}%',
                                  style: TextStyle(color: video.completed ? AppColors.ok : colors.muted, fontSize: 11, fontWeight: FontWeight.w800)),
                            ],
                          ),
                      ],
                    ),
                  ),
                  if (video != null) Icon(Icons.play_circle_fill_rounded, color: color, size: 34, semanticLabel: 'Watch ${unit.title}'),
                ],
              ),
            ),
          ),
        ),
      ),
    );
  }
}

class VisualLessonScreen extends ConsumerStatefulWidget {
  final VisualUnit unit;
  final VisualVideo video;
  const VisualLessonScreen({super.key, required this.unit, required this.video});

  @override
  ConsumerState<VisualLessonScreen> createState() => _VisualLessonScreenState();
}

class _VisualLessonScreenState extends ConsumerState<VisualLessonScreen> {
  late int _saved = widget.video.lastScene;
  late int _selected = _initialPart();
  double _speed = 1;
  final _moment = VisualMomentRef();
  // Set only while the small chat is up, so Sam isn't created just by watching.
  QuickSamNotifier? _sam;
  final Map<int, GlobalKey> _playerKeys = {};
  final _samKey = GlobalKey();
  // Full screen chosen with the button, which also turns the phone sideways.
  bool _forcedFullscreen = false;
  // Left full screen by button while the phone may still be sideways.
  bool _dismissedFullscreen = false;
  bool _immersive = false;
  bool _orientationChanged = false;
  Timer? _rotationTimer;
  VisualQuestions _questions = const VisualQuestions();
  Timer? _questionsTimer;
  int _questionTries = 0;

  @override
  void initState() {
    super.initState();
    _loadQuestions();
  }

  /// Loads quietly; a newly uploaded bank is sorted in the background, so check back a few times.
  Future<void> _loadQuestions() async {
    try {
      final questions = await ref.read(studentApiServiceProvider).getVisualQuestions(widget.unit.lessonId);
      if (!mounted) return;
      setState(() => _questions = questions);
      if (questions.preparing && _questionTries < 6) {
        _questionTries++;
        _questionsTimer = Timer(const Duration(seconds: 20), _loadQuestions);
      }
    } catch (_) {
      // The video works without questions.
    }
  }

  @override
  void dispose() {
    _questionsTimer?.cancel();
    final sam = _sam;
    if (sam != null) Future.microtask(sam.close);
    _rotationTimer?.cancel();
    if (_orientationChanged) SystemChrome.setPreferredOrientations(const []);
    if (_immersive) SystemChrome.setEnabledSystemUIMode(SystemUiMode.edgeToEdge);
    super.dispose();
  }

  void _enterFullscreen() {
    _rotationTimer?.cancel();
    _rotationTimer = null;
    _orientationChanged = true;
    SystemChrome.setPreferredOrientations(const [DeviceOrientation.landscapeLeft, DeviceOrientation.landscapeRight]);
    setState(() {
      _forcedFullscreen = true;
      _dismissedFullscreen = false;
    });
  }

  void _exitFullscreen() {
    _orientationChanged = true;
    SystemChrome.setPreferredOrientations(const [DeviceOrientation.portraitUp]);
    setState(() {
      _forcedFullscreen = false;
      _dismissedFullscreen = true;
    });
    _rotationTimer?.cancel();
    // Turn upright first, then give rotation back to the phone.
    _rotationTimer = Timer(const Duration(milliseconds: 600), () {
      SystemChrome.setPreferredOrientations(const []);
      _rotationTimer = Timer(const Duration(milliseconds: 900), () {
        if (mounted) setState(() => _rotationTimer = null);
      });
    });
  }

  void _syncSystemBars(bool fullscreen) {
    if (fullscreen == _immersive) return;
    _immersive = fullscreen;
    SystemChrome.setEnabledSystemUIMode(fullscreen ? SystemUiMode.immersiveSticky : SystemUiMode.edgeToEdge);
  }

  Map<String, Object> _video(int scene, int timeMs) => {'lessonId': widget.unit.lessonId, 'scene': scene, 'timeMs': timeMs};

  void _closeSam() {
    _sam?.close();
    setState(() => _sam = null);
  }

  void _toggleSam(int scene, int timeMs) {
    if (_sam != null && ref.read(quickSamProvider).open) return _closeSam();
    if (openVideoSam(context, ref, _video(scene, timeMs))) {
      setState(() => _sam = ref.read(quickSamProvider.notifier));
    }
  }

  int _initialPart() {
    final found = widget.video.parts.indexWhere((part) => _saved >= part.start && _saved < part.end);
    return found < 0 ? 0 : found;
  }

  void _progress(int scene, bool completed, int start, bool finalPart) {
    scene += start;
    completed = completed && finalPart;
    if (!completed && scene <= _saved) return;
    _saved = scene > _saved ? scene : _saved;
    ref.read(studentApiServiceProvider).saveVisualProgress(widget.unit.lessonId, scene: scene, completed: completed).catchError((Object _) {
      if (mounted) ScaffoldMessenger.of(context).showSnackBar(const SnackBar(content: Text('Video progress could not be saved.')));
    });
  }

  @override
  Widget build(BuildContext context) {
    final parts = widget.video.parts;
    final part = parts.isEmpty ? VisualVideoPart(title: widget.video.title, start: 0, end: widget.video.scenes.length, durationMs: widget.video.durationMs) : parts[_selected];
    final samOpen = _sam != null && ref.watch(quickSamProvider.select((s) => s.open));
    final size = MediaQuery.sizeOf(context);
    final landscape = size.width > size.height;
    if (!landscape && _rotationTimer == null) _dismissedFullscreen = false;
    // Turning a phone sideways is enough; tablets use the button.
    final fullscreen = _forcedFullscreen || (landscape && size.shortestSide < 600 && !_dismissedFullscreen);
    _syncSystemBars(fullscreen);

    Widget player({double? maxStageHeight}) => VisualLessonPlayer(
          key: _playerKeys.putIfAbsent(_selected, GlobalKey.new),
          video: widget.video.forPart(part), title: widget.video.title,
          subtitle: parts.length > 1 ? 'Part ${_selected + 1} of ${parts.length}' : '',
          onNextPart: _selected < parts.length - 1 ? () => setState(() => _selected++) : null,
          initialSpeed: _speed,
          onSpeed: (speed) => _speed = speed,
          onProgress: (scene, completed) => _progress(scene, completed, part.start, parts.isEmpty || _selected == parts.length - 1),
          onAskSam: (scene, timeMs) => _toggleSam(part.start + scene, timeMs),
          momentRef: _moment,
          onPlay: () {
            if (_sam != null) _sam!.stopSpeaking();
          },
          maxStageHeight: maxStageHeight,
          fullscreen: fullscreen,
          onToggleFullscreen: fullscreen ? _exitFullscreen : _enterFullscreen,
          questions: _questions.forPart(part.start, part.end),
          questionsMessage: _questions.message,
        );
    Widget chat() => QuickSamScreen(
          key: _samKey,
          compact: true,
          onClose: _closeSam,
          beforeAsk: () {
            final moment = _moment.take?.call();
            if (moment != null) _sam?.updateVideo(_video(part.start + moment.scene, moment.timeMs));
          },
        );

    if (fullscreen) {
      final chatWidth = math.min(size.width * .4, 340.0);
      final brand = Theme.of(context).colorScheme.primary;
      return PopScope(
        canPop: false,
        onPopInvokedWithResult: (didPop, _) {
          if (!didPop) _exitFullscreen();
        },
        child: Theme(
          data: ThemeData(colorScheme: ColorScheme.fromSeed(seedColor: brand, brightness: Brightness.dark)),
          child: Scaffold(
            backgroundColor: Colors.black,
            // The video reaches every edge of the screen; only Sam's window stays inside the safe area.
            body: Row(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
              Expanded(child: Builder(builder: (context) => MediaQuery.removePadding(context: context, removeRight: samOpen, child: player()))),
              if (samOpen)
                SafeArea(
                  left: false,
                  minimum: const EdgeInsets.all(4),
                  child: SizedBox(width: chatWidth, child: chat()),
                ),
            ]),
          ),
        ),
      );
    }

    return Scaffold(
        appBar: AppBar(title: Text(widget.video.title.isEmpty ? widget.unit.title : widget.video.title, maxLines: 1, overflow: TextOverflow.ellipsis)),
        body: SafeArea(
          child: LayoutBuilder(builder: (context, constraints) {
          final samHeight = math.min(constraints.maxHeight, math.max(constraints.maxHeight * .44, 300.0));
          return Stack(children: [
          ListView(
            padding: EdgeInsets.fromLTRB(14, 14, 14, samOpen ? samHeight + 24 : 14),
            children: [
              Text('${widget.unit.subject} · ${widget.unit.className}', style: TextStyle(color: AppColors.of(context).muted, fontSize: 12, fontWeight: FontWeight.w700)),
              const SizedBox(height: 8),
              if (parts.length > 1)
                DropdownButtonFormField<int>(
                  initialValue: _selected,
                  isExpanded: true,
                  decoration: const InputDecoration(labelText: 'Choose a video'),
                  items: [for (var index = 0; index < parts.length; index++)
                    DropdownMenuItem(value: index, child: Text('Part ${index + 1}: ${parts[index].title} · ${formatVisualDuration(parts[index].durationMs)}', overflow: TextOverflow.ellipsis))],
                  onChanged: (value) { if (value != null) setState(() => _selected = value); },
                ),
              if (parts.length > 1) const SizedBox(height: 8),
              player(maxStageHeight: samOpen ? math.max(constraints.maxHeight - samHeight - 40, 200) : null),
            ],
          ),
          if (samOpen)
            Positioned(
              right: 10,
              bottom: 10,
              width: math.min(constraints.maxWidth - 20, 340),
              height: samHeight,
              child: chat(),
            ),
          ]);
          }),
        ),
      );
  }
}
