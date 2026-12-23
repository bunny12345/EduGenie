import 'dart:async';
import 'dart:convert';
import 'dart:math' as math;

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../models/chat_message.dart';
import '../../state/exam_access_provider.dart';
import '../../state/session_provider.dart';
import '../../widgets/exam_tutor_notice.dart';
import '../../widgets/image_source_sheet.dart';
import '../../models/curriculum_lesson.dart';
import '../../state/student_providers.dart';
import '../../state/talk_to_sam_provider.dart';
import '../../state/tutor_providers.dart';
import '../../theme/ai_tutor_colors.dart';
import '../../utils/tutor_text.dart';
import '../../widgets/pressable_scale.dart';
import '../../widgets/sam_avatar.dart';
import '../../widgets/section_card.dart';
import '../../widgets/tutor_message.dart';
import '../../widgets/student_page_refresh.dart';
import 'unit_mastery_path.dart';

/// AI Tutor — full mirror of the web app's tutor panel (StudentDashboard.jsx
/// `tutorPanel`): subject/lesson selectors, speed control, chat, follow-up
/// suggestions, Quiz Me / Explain Back / Quiz Rush / Story Mode, due-review
/// nudge, and Talk to Sam voice loop. Sidebar dropped, everything sized for
/// mobile per the redesign brief.
class StudentAiTutorScreen extends ConsumerStatefulWidget {
  const StudentAiTutorScreen({super.key});

  @override
  ConsumerState<StudentAiTutorScreen> createState() => _StudentAiTutorScreenState();
}

class _StudentAiTutorScreenState extends ConsumerState<StudentAiTutorScreen> {
  final _inputCtrl = TextEditingController();
  final _scrollCtrl = ScrollController();
  final _explainBackCtrl = TextEditingController();
  bool _showActions = false;
  String? _masteryUnitId;

  void _switchTutorMode(String? unitId) {
    if (_masteryUnitId == unitId) return;
    if (unitId != null) {
      ref.read(tutorProvider.notifier).stopSending();
      final voice = ref.read(talkToSamProvider.notifier);
      voice.stopSpeaking();
      if (ref.read(talkToSamProvider).open) voice.togglePopup();
    }
    setState(() => _masteryUnitId = unitId);
  }

  @override
  void initState() {
    super.initState();
    final subject = ref.read(tutorProvider).subject;
    if (subject.isNotEmpty) {
      refreshStudentPageProviders(ref, [curriculumLessonsProvider(subject)], () => mounted);
    }
  }

  @override
  void dispose() {
    _inputCtrl.dispose();
    _scrollCtrl.dispose();
    _explainBackCtrl.dispose();
    super.dispose();
  }

  void _scrollToBottom() {
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (!_scrollCtrl.hasClients) return;
      _scrollCtrl.animateTo(_scrollCtrl.position.maxScrollExtent, duration: const Duration(milliseconds: 250), curve: Curves.easeOut);
    });
  }

  Future<void> _send([String? overrideText]) async {
    final text = overrideText ?? _inputCtrl.text;
    if (text.trim().isEmpty && ref.read(tutorProvider).chatImages.isEmpty) return;
    _inputCtrl.clear();
    setState(() => _showActions = false);
    await ref.read(tutorProvider.notifier).sendMessage(text);
  }

  Future<void> _pickImages() async {
    final tutor = ref.read(tutorProvider);
    if (tutor.sending) return;
    try {
      final files = await pickImagesWithSourceChoice(context, limit: 6);
      if (!mounted || files.isEmpty) return;
      final images = <PendingImage>[];
      for (final file in files) {
        final bytes = await file.readAsBytes();
        final mimeType = file.mimeType ?? 'image/jpeg';
        images.add(PendingImage(name: file.name, dataUrl: 'data:$mimeType;base64,${base64Encode(bytes)}'));
      }
      if (!mounted) return;
      final current = ref.read(tutorProvider);
      if (current.sending || current.subject != tutor.subject || current.lesson?.id != tutor.lesson?.id) return;
      ref.read(tutorProvider.notifier).addImages(images);
    } catch (error) {
      debugPrint('Tutor photo selection failed (${error.runtimeType}).');
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(const SnackBar(
          content: Text('Could not open the camera or photos. Check permissions and try again.'),
        ));
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    ref.listen(examAccessProvider, (_, next) {
      if (!next.hasValue || next.value!.blocked) {
        if (ref.exists(tutorProvider)) ref.read(tutorProvider.notifier).stopSending();
        if (ref.exists(talkToSamProvider)) {
          final voice = ref.read(talkToSamProvider.notifier);
          voice.stopSpeaking();
          if (ref.read(talkToSamProvider).open) voice.togglePopup();
        }
      }
    });
    final examAccess = ref.watch(examAccessProvider);
    if (!examAccess.hasValue || examAccess.value!.blocked) return ExamTutorNotice(access: examAccess.value);
    final subjects = ref.watch(studentSubjectsProvider);
    final talkState = ref.watch(talkToSamProvider);

    // Auto-scroll only when a lesson's chat finishes loading, or while the AI
    // is actively replying (sending toggles true->false) — NOT on every
    // background poll refresh (which only updates `messages`, never
    // `loadingHistory`/`sending`), so a manual scroll-up to read earlier
    // messages is never overridden.
    ref.listen<TutorState>(tutorProvider, (previous, next) {
      if (_masteryUnitId != null && previous?.lesson?.id != next.lesson?.id) {
        _switchTutorMode(null);
      }
      final historyJustLoaded = previous?.loadingHistory == true && !next.loadingHistory;
      final sendingChanged = previous?.sending != next.sending;
      if (historyJustLoaded || sendingChanged) _scrollToBottom();
      if (next.sending && previous?.streamingReply != next.streamingReply) {
        WidgetsBinding.instance.addPostFrameCallback((_) {
          if (_scrollCtrl.hasClients && _scrollCtrl.position.extentAfter < 150) {
            _scrollCtrl.jumpTo(_scrollCtrl.position.maxScrollExtent);
          }
        });
      }
    });
    final tutorState = ref.watch(tutorProvider);

    // Default to the first subject once the class's subject list resolves —
    // mirrors the equivalent effect in StudentDashboard.jsx.
    if (tutorState.subject.isEmpty && subjects.isNotEmpty) {
      WidgetsBinding.instance.addPostFrameCallback((_) {
        ref.read(tutorProvider.notifier).ensureSubject(subjects.first);
      });
    }

    ref.listen(tutorProvider.select((state) => state.subject), (previous, next) {
      if (next.isNotEmpty && next != previous) {
        refreshStudentPageProviders(ref, [curriculumLessonsProvider(next)], () => mounted);
      }
    });
    final lessonsAsync = tutorState.subject.isEmpty
        ? const AsyncValue<List<CurriculumLesson>>.data([])
        : ref.watch(curriculumLessonsProvider(tutorState.subject));

    return PopScope(
      canPop: !talkState.open,
      onPopInvokedWithResult: (didPop, _) {
        if (!didPop) ref.read(talkToSamProvider.notifier).togglePopup();
      },
      child: Stack(
        children: [
          _buildTutorScaffold(context, subjects, talkState, tutorState, lessonsAsync),
          if (talkState.open) Positioned.fill(child: _SamLiveOverlay(talkState: talkState, tutorState: tutorState)),
        ],
      ),
    );
  }

  Widget _buildTutorScaffold(
    BuildContext context,
    List<String> subjects,
    TalkToSamState talkState,
    TutorState tutorState,
    AsyncValue<List<CurriculumLesson>> lessonsAsync,
  ) {
    final unit = tutorState.lesson;
    final masteryOpen = unit != null && _masteryUnitId == unit.id;
    final studentId = ref.watch(sessionProvider.select((session) => session.value?.userId));
    if (studentId != null && unit != null) {
      ref.watch(masteryPreloadProvider((studentId: studentId, unitId: unit.id)));
    }
    return Scaffold(
      backgroundColor: const Color(0xFF0A1345),
      appBar: AppBar(
        backgroundColor: const Color(0xFF0B154E),
        foregroundColor: AiTutorColors.headText,
        title: const Text('AI Tutor'),
        titleTextStyle: const TextStyle(color: AiTutorColors.headText, fontSize: 18, fontWeight: FontWeight.w700),
        iconTheme: const IconThemeData(color: AiTutorColors.headText),
        actions: [if (!masteryOpen)
          Container(
            margin: const EdgeInsets.only(right: 10),
            padding: const EdgeInsets.symmetric(horizontal: 6),
            height: 30,
            decoration: BoxDecoration(
              color: const Color(0x8D0E1D60),
              borderRadius: BorderRadius.circular(8),
              border: Border.all(color: AiTutorColors.border),
            ),
            child: Row(
              mainAxisSize: MainAxisSize.min,
              children: [
                const Text('Speed', style: TextStyle(color: AiTutorColors.selectText, fontSize: 9, fontWeight: FontWeight.w600)),
                SizedBox(
                  width: 60,
                  child: SliderTheme(
                    data: SliderTheme.of(context).copyWith(
                      trackHeight: 1.5,
                      thumbShape: const RoundSliderThumbShape(enabledThumbRadius: 5),
                      overlayShape: const RoundSliderOverlayShape(overlayRadius: 10),
                    ),
                    child: Slider(
                      value: talkState.speechRate,
                      min: 0.6,
                      max: 1.8,
                      divisions: 12,
                      activeColor: AiTutorColors.userBubbleStart,
                      onChanged: (v) => unawaited(ref.read(talkToSamProvider.notifier).setSpeechRate(v)),
                    ),
                  ),
                ),
                Text('${talkState.speechRate.toStringAsFixed(1)}x', style: const TextStyle(color: AiTutorColors.selectText, fontSize: 10, fontWeight: FontWeight.w600)),
              ],
            ),
          ),
        ],
      ),
      body: DecoratedBox(
        decoration: const BoxDecoration(gradient: AiTutorColors.panelGradient),
        child: SafeArea(
          child: Column(
            children: [
              _ContextHeader(subjects: subjects, tutorState: tutorState, lessonsAsync: lessonsAsync),
              if (unit != null)
                Padding(
                  padding: const EdgeInsets.fromLTRB(12, 4, 12, 8),
                  child: SegmentedButton<bool>(
                    segments: const [
                      ButtonSegment(value: false, label: Text('Ask Sam'), icon: Icon(Icons.chat_bubble_outline)),
                      ButtonSegment(value: true, label: Text('Mastery Path'), icon: Icon(Icons.emoji_events_outlined)),
                    ],
                    selected: {masteryOpen},
                    onSelectionChanged: (mode) => _switchTutorMode(mode.single ? unit.id : null),
                    style: SegmentedButton.styleFrom(
                      foregroundColor: Colors.white, selectedForegroundColor: const Color(0xff141e51),
                      selectedBackgroundColor: const Color(0xffc7bfff),
                    ),
                  ),
                ),
              if (masteryOpen)
                Expanded(child: UnitMasteryPath(
                  key: ValueKey('$studentId:${unit.id}'), unit: unit, onAskSam: () => _switchTutorMode(null),
                ))
              else ...[
              if (tutorState.dueReviewNudge?.nudgeMessage != null) _DueReviewBanner(message: tutorState.dueReviewNudge!.nudgeMessage!),
              Expanded(
                child: tutorState.lesson == null
                    ? const _SelectLessonPrompt()
                    : _ChatArea(tutorState: tutorState, scrollCtrl: _scrollCtrl, onFollowupTap: _send),
              ),
              // Rendered in-flow (not overlaid on the chat like before) so this text
              // never visually collides with chat bubbles behind it — matches web,
              // where these panels are normal blocks below the chat.
              if (tutorState.checkQuestion != null) _CheckQuestionCard(),
              if (tutorState.explainBackActive) _ExplainBackPanel(controller: _explainBackCtrl),
              if (tutorState.storyActive) _StoryPanel(),
              if (tutorState.quizRushActive) _QuizRushPanel(),
              if (tutorState.lesson != null &&
                  !tutorState.sending &&
                  tutorState.messages.isNotEmpty &&
                  tutorState.checkQuestion == null &&
                  !tutorState.quizRushActive &&
                  !tutorState.explainBackActive &&
                  !tutorState.storyActive)
                _ActionsToggle(
                  expanded: _showActions,
                  onToggle: () => setState(() => _showActions = !_showActions),
                  followups: tutorState.followups,
                  onFollowupTap: _send,
                ),
              if (tutorState.lesson != null)
                _InputRow(
                  controller: _inputCtrl,
                  sending: tutorState.sending,
                  onSend: _send,
                  talkState: talkState,
                  chatImages: tutorState.chatImages,
                  onPickImages: _pickImages,
                ),
              ],
            ],
          ),
        ),
      ),
    );
  }
}

class _ContextHeader extends ConsumerStatefulWidget {
  final List<String> subjects;
  final TutorState tutorState;
  final AsyncValue<List<CurriculumLesson>> lessonsAsync;

  const _ContextHeader({required this.subjects, required this.tutorState, required this.lessonsAsync});

  @override
  ConsumerState<_ContextHeader> createState() => _ContextHeaderState();
}

class _ContextHeaderState extends ConsumerState<_ContextHeader> {
  final _subjectsMenu = MenuController();
  final _unitsMenu = MenuController();
  bool _promptedSubjects = false;
  String? _pendingUnits;

  @override
  void initState() {
    super.initState();
    _promptedSubjects = widget.tutorState.lesson != null;
  }

  @override
  Widget build(BuildContext context) {
    final subjects = widget.subjects;
    final tutorState = widget.tutorState;
    final lessonsAsync = widget.lessonsAsync;
    final lessons = lessonsAsync.value ?? const <CurriculumLesson>[];
    if (!_promptedSubjects && subjects.isNotEmpty) {
      _promptedSubjects = true;
      WidgetsBinding.instance.addPostFrameCallback((_) {
        if (mounted && widget.tutorState.lesson == null) _subjectsMenu.open();
      });
    }
    if (_pendingUnits == tutorState.subject && (lessonsAsync.hasValue || lessonsAsync.hasError)) {
      final subject = _pendingUnits;
      WidgetsBinding.instance.addPostFrameCallback((_) {
        if (!mounted || _pendingUnits != subject || widget.tutorState.subject != subject) return;
        _pendingUnits = null;
        _unitsMenu.open();
      });
    }
    return Container(
      padding: const EdgeInsets.fromLTRB(16, 6, 16, 6),
      decoration: const BoxDecoration(border: Border(bottom: BorderSide(color: AiTutorColors.border))),
      child: Row(
        children: [
          Expanded(
            child: _DarkDropdown<String>(
              controller: _subjectsMenu,
              pickerKey: const ValueKey('tutor-subject-picker'),
              value: subjects.contains(tutorState.subject) ? tutorState.subject : null,
              hint: 'Subject',
              emptyMessage: 'No subjects available yet.',
              onOpen: () => _pendingUnits = null,
              items: subjects.map((s) => DropdownMenuItem(value: s, child: Text(s, overflow: TextOverflow.ellipsis, style: const TextStyle(fontSize: 13, color: AiTutorColors.selectText)))).toList(),
              onChanged: (s) {
                if (s == null) return;
                if (s == tutorState.subject && lessonsAsync.hasError) {
                  ref.invalidate(curriculumLessonsProvider(s));
                }
                ref.read(talkToSamProvider.notifier).stopSpeaking();
                ref.read(tutorProvider.notifier).setSubject(s);
                setState(() => _pendingUnits = s);
              },
            ),
          ),
          const SizedBox(width: 10),
          Expanded(
            child: _DarkDropdown<String>(
              controller: _unitsMenu,
              pickerKey: const ValueKey('tutor-unit-picker'),
              value: tutorState.lesson?.id,
              hint: 'Select a unit',
              emptyMessage: lessonsAsync.hasError ? 'Could not load units. Select the subject to retry.'
                  : lessonsAsync.isLoading ? 'Fetching available units...' : 'No units available for this subject yet.',
              onOpen: () => _pendingUnits = null,
              items: lessons
                  .map((l) => DropdownMenuItem(
                      value: l.id, child: Text(l.title, overflow: TextOverflow.ellipsis, style: const TextStyle(fontSize: 13, color: AiTutorColors.selectText))))
                  .toList(),
              onChanged: (id) {
                final lesson = lessons.where((l) => l.id == id).firstOrNull;
                ref.read(talkToSamProvider.notifier).stopSpeaking();
                ref.read(tutorProvider.notifier).selectLesson(lesson, onAutomaticReply: (reply, voiceStart) {
                  if (!mounted || ref.read(tutorProvider).lesson?.id != lesson?.id) return;
                  final access = ref.read(examAccessProvider);
                  if (!access.hasValue || access.value!.blocked) return;
                  unawaited(ref.read(talkToSamProvider.notifier).speak(reply.text, messageId: reply.id,
                    language: reply.speechLanguage, subject: reply.speechSubject, voiceStart: voiceStart));
                });
              },
            ),
          ),
        ],
      ),
    );
  }
}

class _DarkDropdown<T> extends StatelessWidget {
  final MenuController controller;
  final Key pickerKey;
  final T? value;
  final String hint;
  final String emptyMessage;
  final List<DropdownMenuItem<T>> items;
  final ValueChanged<T?> onChanged;
  final VoidCallback onOpen;

  const _DarkDropdown({required this.controller, required this.pickerKey, required this.value,
    required this.hint, required this.emptyMessage, required this.items, required this.onChanged, required this.onOpen});

  @override
  Widget build(BuildContext context) {
    final selected = items.where((item) => item.value == value).firstOrNull;
    return LayoutBuilder(builder: (context, constraints) => MenuAnchor(
      controller: controller,
      style: MenuStyle(
        backgroundColor: const WidgetStatePropertyAll(Color(0xFF0E1D60)),
        minimumSize: WidgetStatePropertyAll(Size(constraints.maxWidth, 0)),
        maximumSize: WidgetStatePropertyAll(Size(constraints.maxWidth, MediaQuery.sizeOf(context).height * 0.45)),
        shape: WidgetStatePropertyAll(RoundedRectangleBorder(borderRadius: BorderRadius.circular(11))),
      ),
      menuChildren: items.isEmpty
          ? [MenuItemButton(child: Text(emptyMessage, style: const TextStyle(color: AiTutorColors.mutedText, fontSize: 12)))]
          : items.map((item) => MenuItemButton(
              onPressed: () => onChanged(item.value),
              child: item.child,
            )).toList(),
      builder: (context, menu, child) => Semantics(
        label: hint,
        expanded: menu.isOpen,
        child: SizedBox(
          height: 36,
          width: double.infinity,
          child: TextButton(
            key: pickerKey,
            style: TextButton.styleFrom(
              padding: const EdgeInsets.symmetric(horizontal: 10),
              backgroundColor: AiTutorColors.selectBg,
              foregroundColor: AiTutorColors.selectText,
              side: const BorderSide(color: AiTutorColors.border),
              shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(11)),
            ),
            onPressed: () {
              onOpen();
              if (menu.isOpen) { menu.close(); } else { menu.open(); }
            },
            child: Row(children: [
              Expanded(child: selected?.child ?? Text(hint, style: const TextStyle(fontSize: 12.5, color: AiTutorColors.mutedText))),
              const Icon(Icons.keyboard_arrow_down_rounded, size: 16),
            ]),
          ),
        ),
      ),
    ));
  }
}

class _DueReviewBanner extends ConsumerWidget {
  final String message;

  const _DueReviewBanner({required this.message});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    return Container(
      width: double.infinity,
      color: AiTutorColors.nudgeBg,
      padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 8),
      child: Row(
        children: [
          Expanded(child: Text('📋 $message', style: const TextStyle(fontSize: 12, color: AiTutorColors.nudgeText))),
          TextButton(
            onPressed: () {
              ref.read(tutorProvider.notifier).dismissDueReviewNudge();
              ref.read(tutorProvider.notifier).sendMessage('Review my due flashcards');
            },
            child: const Text('Start Review', style: TextStyle(fontSize: 12, color: AiTutorColors.nudgeText)),
          ),
          IconButton(
            icon: const Icon(Icons.close_rounded, size: 16, color: AiTutorColors.nudgeText),
            onPressed: () => ref.read(tutorProvider.notifier).dismissDueReviewNudge(),
          ),
        ],
      ),
    );
  }
}

class _SelectLessonPrompt extends StatelessWidget {
  const _SelectLessonPrompt();

  @override
  Widget build(BuildContext context) {
    return Center(
      child: Padding(
        padding: const EdgeInsets.symmetric(horizontal: 32),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            const Text('📚', style: TextStyle(fontSize: 40)),
            const SizedBox(height: 12),
            const Text('Select a unit to get started', style: TextStyle(fontWeight: FontWeight.w700, fontSize: 17, color: AiTutorColors.headText)),
            const SizedBox(height: 6),
            const Text(
              "Choose a subject and lesson above — Sam will start a focused session just for that lesson.",
              textAlign: TextAlign.center,
              style: TextStyle(color: AiTutorColors.panelSubText, fontSize: 13, height: 1.6),
            ),
          ],
        ),
      ),
    );
  }
}

class _ChatArea extends StatelessWidget {
  final TutorState tutorState;
  final ScrollController scrollCtrl;
  final void Function(String) onFollowupTap;

  const _ChatArea({required this.tutorState, required this.scrollCtrl, required this.onFollowupTap});

  @override
  Widget build(BuildContext context) {
    if (tutorState.error != null && tutorState.messages.isEmpty) {
      return Center(child: Padding(padding: const EdgeInsets.all(24), child: ErrorInline(message: tutorState.error!)));
    }
    final chat = Container(
      margin: const EdgeInsets.all(12),
      decoration: BoxDecoration(
        gradient: const LinearGradient(
          begin: Alignment.topCenter,
          end: Alignment.bottomCenter,
          colors: [AiTutorColors.chatBgTop, AiTutorColors.chatBgBottom],
        ),
        border: Border.all(color: AiTutorColors.chatBorder),
        borderRadius: BorderRadius.circular(14),
      ),
      child: ListView.builder(
        controller: scrollCtrl,
        padding: const EdgeInsets.fromLTRB(14, 14, 14, 100),
        itemCount: tutorState.messages.length + (tutorState.sending && tutorState.approvedReply.isEmpty ? 1 : 0),
        itemBuilder: (context, i) {
          if (i >= tutorState.messages.length) {
            return tutorState.streamingReply.isEmpty ? const _TypingBubble()
                : _MessageBubble(message: ChatMessage.ai(tutorState.streamingReply), streaming: true);
          }
          return _MessageBubble(message: tutorState.messages[i]);
        },
      ),
    );
    if (tutorState.error == null) return chat;
    return Column(children: [
      Padding(padding: const EdgeInsets.fromLTRB(24, 12, 24, 0), child: ErrorInline(message: tutorState.error!)),
      Expanded(child: chat),
    ]);
  }
}

class _TypingBubble extends StatelessWidget {
  const _TypingBubble();

  @override
  Widget build(BuildContext context) {
    return Align(
      alignment: Alignment.centerLeft,
      child: Container(
        margin: const EdgeInsets.symmetric(vertical: 4),
        padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 10),
        decoration: BoxDecoration(
          color: AiTutorColors.botBubble,
          border: Border.all(color: AiTutorColors.botBubbleBorder),
          borderRadius: BorderRadius.circular(14),
        ),
        child: const Row(
          mainAxisSize: MainAxisSize.min,
          children: [
            Text('AcademiX is thinking', style: TextStyle(color: AiTutorColors.botText, fontSize: 13)),
            SizedBox(width: 8),
            SizedBox(width: 16, height: 16, child: CircularProgressIndicator(strokeWidth: 2, color: AiTutorColors.botText)),
          ],
        ),
      ),
    );
  }
}

class _MessageBubble extends ConsumerWidget {
  final ChatMessage message;

  final bool streaming;

  const _MessageBubble({required this.message, this.streaming = false});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final isUser = message.isUser;
    final talkState = ref.watch(talkToSamProvider);
    final isPlaying = talkState.playingMessageId == message.id;
    final isLoading = talkState.loadingMessageId == message.id;
    // Disabled if some OTHER audio (another message's Play Voice, or Sam's
    // own voice-loop reply) is currently loading/playing — mirrors web's
    // `disabled={(chatVoiceLoadingId && !isVoicePlaying) || (talkToSamSpeaking
    // && !isVoicePlaying)}`.
    final voiceDisabled = !isPlaying && (talkState.loadingMessageId != null || talkState.speaking);
    final voiceLabel = isLoading ? 'Generating Voice...' : (isPlaying ? 'Stop Voice' : 'Play Voice');
    final voiceTextColor = const Color(0xFFD8FFF3).withValues(alpha: voiceDisabled ? 0.58 : 1);

    return Align(
      alignment: isUser ? Alignment.centerRight : Alignment.centerLeft,
      child: Container(
        constraints: BoxConstraints(maxWidth: MediaQuery.of(context).size.width * 0.78),
        margin: const EdgeInsets.only(top: 4),
        padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 10),
        decoration: BoxDecoration(
          gradient: isUser
              ? const LinearGradient(colors: [AiTutorColors.userBubbleStart, AiTutorColors.userBubbleEnd])
              : null,
          color: isUser ? null : AiTutorColors.botBubble,
          border: Border.all(color: isUser ? Colors.transparent : AiTutorColors.botBubbleBorder),
          // "Message tail" shape — matches web's `.ai-msg.bot`/`.ai-msg.user`
          // (sharp corner on the side that points to the avatar/edge, 14px
          // everywhere else) instead of a uniform rounded rectangle.
          borderRadius: isUser
              ? const BorderRadius.only(topLeft: Radius.circular(14), topRight: Radius.circular(14), bottomLeft: Radius.circular(14), bottomRight: Radius.circular(5))
              : const BorderRadius.only(topLeft: Radius.circular(14), topRight: Radius.circular(14), bottomRight: Radius.circular(14), bottomLeft: Radius.circular(5)),
        ),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          mainAxisSize: MainAxisSize.min,
          children: [
            if (message.imageDataUrls.isNotEmpty)
              Padding(
                padding: const EdgeInsets.only(bottom: 8),
                child: Wrap(
                  spacing: 6,
                  runSpacing: 6,
                  children: message.imageDataUrls
                      .map((url) => ClipRRect(
                            borderRadius: BorderRadius.circular(8),
                            child: Image.memory(base64Decode(url.split(',').last), width: 90, height: 90, fit: BoxFit.cover),
                          ))
                      .toList(),
                ),
              ),
            if (isUser)
              Text(message.text, style: const TextStyle(color: Colors.white, fontSize: 14, height: 1.5))
            else
              TutorMessage(text: message.text, style: const TextStyle(color: AiTutorColors.botText, fontSize: 14, height: 1.5)),
            // Rendered inside the same bubble (matches web's `.eg-ai-msg-actions`
            // sitting inside `.ai-msg`) instead of as a separate row below it —
            // saves vertical space in the chat so more messages fit on screen.
            if (!isUser && !streaming)
              Padding(
                padding: const EdgeInsets.only(top: 10),
                child: Align(
                  alignment: Alignment.centerRight,
                  child: PressableScale(
                    onTap: voiceDisabled
                        ? null
                        : () {
                            if (isPlaying) {
                              ref.read(talkToSamProvider.notifier).stopSpeaking();
                            } else {
                              ref.read(talkToSamProvider.notifier).speak(message.text, messageId: message.id, language: message.speechLanguage, subject: message.speechSubject);
                            }
                          },
                    child: Container(
                      padding: const EdgeInsets.symmetric(horizontal: 9, vertical: 5),
                      decoration: BoxDecoration(
                        gradient: const LinearGradient(
                          begin: Alignment.topCenter,
                          end: Alignment.bottomCenter,
                          colors: [Color(0x471EAB88), Color(0x33118A73)],
                        ),
                        border: Border.all(color: const Color(0x7A92FFDF)),
                        borderRadius: BorderRadius.circular(9),
                      ),
                      child: Row(
                        mainAxisSize: MainAxisSize.min,
                        children: [
                          Icon(Icons.volume_up_rounded, size: 13, color: voiceTextColor),
                          const SizedBox(width: 4),
                          Text(voiceLabel, style: TextStyle(fontSize: 11, fontWeight: FontWeight.w700, color: voiceTextColor)),
                        ],
                      ),
                    ),
                  ),
                ),
              ),
          ],
        ),
      ),
    );
  }
}

/// Collapsible "Suggestions & Actions" bar — mirrors the web toggle that
/// reveals follow-up chips + Quiz Me / Explain Back / Quiz Rush / Story Mode.
class _ActionsToggle extends ConsumerWidget {
  final bool expanded;
  final VoidCallback onToggle;
  final List<String> followups;
  final void Function(String) onFollowupTap;

  const _ActionsToggle({required this.expanded, required this.onToggle, required this.followups, required this.onFollowupTap});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final quizRushLoading = ref.watch(tutorProvider.select((s) => s.quizRushLoading));
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 12),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Container(
            decoration: BoxDecoration(
              color: AiTutorColors.actionsToggleBg,
              border: Border.all(color: Colors.white.withValues(alpha: 0.12)),
              borderRadius: BorderRadius.circular(12),
            ),
            child: TextButton.icon(
              onPressed: onToggle,
              icon: const Text('💡'),
              label: Text(expanded ? 'Hide suggestions' : 'Suggestions & Actions',
                  style: const TextStyle(fontSize: 12, color: AiTutorColors.actionsToggleText, fontWeight: FontWeight.w600)),
              style: TextButton.styleFrom(foregroundColor: AiTutorColors.actionsToggleText),
            ),
          ),
          if (expanded)
            Padding(
              padding: const EdgeInsets.symmetric(vertical: 8),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  if (followups.isNotEmpty)
                    Wrap(
                      spacing: 7,
                      runSpacing: 7,
                      children: followups
                          .map((f) => _FollowupChip(label: f, onTap: () => onFollowupTap(f)))
                          .toList(),
                    ),
                  if (followups.isNotEmpty) const SizedBox(height: 10),
                  Wrap(
                    spacing: 8,
                    runSpacing: 8,
                    children: [
                      _ActionButton(
                        label: '🧠 Quiz Me',
                        color: AiTutorColors.quizAction,
                        onPressed: () => ref.read(tutorProvider.notifier).requestCheckQuestion(),
                      ),
                      _ActionButton(
                        label: '🗣️ Explain Back',
                        color: AiTutorColors.explainAction,
                        onPressed: () => ref.read(tutorProvider.notifier).startExplainBack(),
                      ),
                      _ActionButton(
                        label: quizRushLoading ? '⏳ Loading...' : '⚡ Quiz Rush',
                        color: AiTutorColors.rushAction,
                        onPressed: quizRushLoading ? null : () => ref.read(tutorProvider.notifier).startQuizRush(),
                      ),
                      _ActionButton(
                        label: '📖 Story Mode',
                        color: AiTutorColors.storyAction,
                        onPressed: () => ref.read(tutorProvider.notifier).startStory(),
                      ),
                    ],
                  ),
                ],
              ),
            ),
        ],
      ),
    );
  }
}

class _FollowupChip extends StatelessWidget {
  final String label;
  final VoidCallback onTap;

  const _FollowupChip({required this.label, required this.onTap});

  @override
  Widget build(BuildContext context) {
    return Material(
      color: AiTutorColors.followupBg,
      borderRadius: BorderRadius.circular(999),
      child: InkWell(
        borderRadius: BorderRadius.circular(999),
        onTap: onTap,
        child: Container(
          padding: const EdgeInsets.symmetric(horizontal: 11, vertical: 6),
          decoration: BoxDecoration(border: Border.all(color: AiTutorColors.followupBorder), borderRadius: BorderRadius.circular(999)),
          child: Text(label, style: const TextStyle(fontSize: 12.5, color: AiTutorColors.followupText, fontWeight: FontWeight.w600)),
        ),
      ),
    );
  }
}

class _ActionButton extends StatelessWidget {
  final String label;
  final Color color;
  final VoidCallback? onPressed;

  const _ActionButton({required this.label, required this.color, required this.onPressed});

  @override
  Widget build(BuildContext context) {
    return ElevatedButton(
      onPressed: onPressed,
      style: ElevatedButton.styleFrom(
        backgroundColor: color,
        foregroundColor: Colors.white,
        // Keep the button's own brand color while disabled (dimmed, like web's
        // `.eg-ai-action-btn:disabled { opacity: 0.5 }`) instead of Flutter's
        // default grey disabled style, which blended into the dark background.
        disabledBackgroundColor: color.withValues(alpha: 0.5),
        disabledForegroundColor: Colors.white.withValues(alpha: 0.7),
        shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(20)),
        padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 8),
      ),
      child: Text(label, style: const TextStyle(fontSize: 12, fontWeight: FontWeight.w600)),
    );
  }
}

class _CheckQuestionCard extends ConsumerWidget {
  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final tutorState = ref.watch(tutorProvider);
    final question = tutorState.checkQuestion!;
    final result = tutorState.checkQuestionResult;
    final bg = result == null ? AiTutorColors.checkCardBg : (result.correct ? AiTutorColors.checkCorrectBg : AiTutorColors.checkWrongBg);
    final border = result == null ? AiTutorColors.checkCardBorder : (result.correct ? AiTutorColors.checkCorrectBorder : AiTutorColors.checkWrongBorder);

    return Container(
      margin: const EdgeInsets.all(12),
      padding: const EdgeInsets.all(14),
      decoration: BoxDecoration(color: bg, borderRadius: BorderRadius.circular(12), border: Border.all(color: border, width: 1.5)),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        mainAxisSize: MainAxisSize.min,
        children: [
          Row(
            children: [
              Expanded(
                child: Text(result == null ? '🧠 Quick Check' : (result.correct ? '✅ Correct!' : '❌ Not quite'),
                    style: const TextStyle(fontWeight: FontWeight.w700, fontSize: 13, color: AiTutorColors.panelText)),
              ),
              IconButton(
                icon: const Icon(Icons.close_rounded, size: 18, color: Colors.white54),
                onPressed: () => ref.read(tutorProvider.notifier).dismissCheckQuestion(),
              ),
            ],
          ),
          if (result == null) ...[
            Text(tutorDisplayText(question.question), style: const TextStyle(fontSize: 13, color: AiTutorColors.panelText, height: 1.5)),
            const SizedBox(height: 10),
            for (var i = 0; i < question.options.length; i++)
              Padding(
                padding: const EdgeInsets.only(bottom: 6),
                child: SizedBox(
                  width: double.infinity,
                  child: OutlinedButton(
                    onPressed: () => ref.read(tutorProvider.notifier).answerCheckQuestion(i),
                    style: OutlinedButton.styleFrom(
                      side: BorderSide(color: Colors.white.withValues(alpha: 0.15)),
                      backgroundColor: Colors.white.withValues(alpha: 0.04),
                    ),
                    child: Align(
                        alignment: Alignment.centerLeft,
                        child: Text(tutorDisplayText(question.options[i]), style: const TextStyle(fontSize: 12.5, color: AiTutorColors.panelText))),
                  ),
                ),
              ),
          ] else
            Text(tutorDisplayText(result.explanation), style: const TextStyle(fontSize: 12.5, color: Color(0xFFCBD5E1), height: 1.5)),
        ],
      ),
    );
  }
}

class _ExplainBackPanel extends ConsumerWidget {
  final TextEditingController controller;

  const _ExplainBackPanel({required this.controller});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final tutorState = ref.watch(tutorProvider);
    final result = tutorState.explainBackResult;

    return Container(
      margin: const EdgeInsets.all(12),
      padding: const EdgeInsets.all(14),
      decoration: BoxDecoration(
        color: AiTutorColors.explainPanelBg,
        borderRadius: BorderRadius.circular(12),
        border: Border.all(color: AiTutorColors.explainPanelBorder, width: 1.5),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        mainAxisSize: MainAxisSize.min,
        children: [
          Row(
            children: [
              Expanded(
                  child: Text('🗣️ Explain Back: ${tutorState.explainBackTopic}',
                      style: const TextStyle(fontWeight: FontWeight.w700, fontSize: 13, color: AiTutorColors.panelText))),
              IconButton(
                  icon: const Icon(Icons.close_rounded, size: 18, color: Colors.white54),
                  onPressed: () => ref.read(tutorProvider.notifier).closeExplainBack()),
            ],
          ),
          if (result == null) ...[
            const Text('Explain in your own words what you learned about this topic.',
                style: TextStyle(color: AiTutorColors.panelSubText, fontSize: 12, height: 1.5)),
            const SizedBox(height: 10),
            TextField(
              controller: controller,
              maxLines: 3,
              style: const TextStyle(color: AiTutorColors.panelText, fontSize: 13),
              decoration: InputDecoration(
                hintText: 'Type your explanation...',
                hintStyle: const TextStyle(color: AiTutorColors.panelSubText),
                filled: true,
                fillColor: Colors.white.withValues(alpha: 0.04),
                border: OutlineInputBorder(borderRadius: BorderRadius.circular(8), borderSide: BorderSide(color: Colors.white.withValues(alpha: 0.15))),
              ),
            ),
            const SizedBox(height: 10),
            ElevatedButton(
              onPressed: tutorState.explainBackLoading ? null : () => ref.read(tutorProvider.notifier).submitExplainBack(controller.text),
              style: ElevatedButton.styleFrom(backgroundColor: AiTutorColors.explainAction, foregroundColor: Colors.white),
              child: Text(tutorState.explainBackLoading ? 'Evaluating...' : '📤 Submit Explanation'),
            ),
          ] else ...[
            Text('Score: ${result.score}/5', style: const TextStyle(fontWeight: FontWeight.w700, color: AiTutorColors.panelText, fontSize: 14)),
            const SizedBox(height: 4),
            Text(tutorDisplayText(result.feedback), style: const TextStyle(fontSize: 13, color: AiTutorColors.panelText)),
            if (result.strengths.isNotEmpty)
              Padding(
                padding: const EdgeInsets.only(top: 4),
                child: Text('✅ ${result.strengths.join(', ')}', style: const TextStyle(fontSize: 12, color: Color(0xFF4ADE80))),
              ),
            if (result.gaps.isNotEmpty)
              Padding(
                padding: const EdgeInsets.only(top: 4),
                child: Text('📝 Work on: ${result.gaps.join(', ')}', style: const TextStyle(fontSize: 12, color: Color(0xFFFBBF24))),
              ),
            const SizedBox(height: 10),
            ElevatedButton(
              onPressed: () => ref.read(tutorProvider.notifier).closeExplainBack(),
              style: ElevatedButton.styleFrom(backgroundColor: AiTutorColors.explainAction, foregroundColor: Colors.white),
              child: const Text('Done'),
            ),
          ],
        ],
      ),
    );
  }
}

class _QuizRushPanel extends ConsumerWidget {
  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final tutorState = ref.watch(tutorProvider);
    final data = tutorState.quizRushData;
    if (data == null) return const SizedBox.shrink();

    final isDone = tutorState.quizRushCurrentIndex >= data.questions.length - 1 && tutorState.quizRushAnswers.length == data.questions.length;

    return Container(
      margin: const EdgeInsets.all(12),
      padding: const EdgeInsets.all(14),
      decoration: BoxDecoration(
        color: AiTutorColors.rushPanelBg,
        borderRadius: BorderRadius.circular(12),
        border: Border.all(color: AiTutorColors.rushPanelBorder, width: 1.5),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        mainAxisSize: MainAxisSize.min,
        children: [
          Row(
            children: [
              Expanded(
                  child: Text('⚡ Quiz Rush — ${data.subject ?? 'General'}',
                      style: const TextStyle(fontWeight: FontWeight.w700, fontSize: 13, color: AiTutorColors.panelText))),
              IconButton(
                  icon: const Icon(Icons.close_rounded, size: 18, color: Colors.white54),
                  onPressed: () => ref.read(tutorProvider.notifier).closeQuizRush()),
            ],
          ),
          if (!isDone) ...[
            Text('Question ${tutorState.quizRushCurrentIndex + 1} of ${data.questions.length}',
                style: const TextStyle(color: AiTutorColors.nudgeText, fontSize: 11, fontWeight: FontWeight.w700)),
            const SizedBox(height: 8),
            Text(tutorDisplayText(data.questions[tutorState.quizRushCurrentIndex].question), style: const TextStyle(fontSize: 14, color: AiTutorColors.panelText)),
            const SizedBox(height: 10),
            for (var i = 0; i < data.questions[tutorState.quizRushCurrentIndex].options.length; i++)
              Padding(
                padding: const EdgeInsets.only(bottom: 6),
                child: SizedBox(
                  width: double.infinity,
                  child: OutlinedButton(
                    onPressed: () => ref.read(tutorProvider.notifier).answerQuizRush(i),
                    style: OutlinedButton.styleFrom(
                      side: BorderSide(color: Colors.white.withValues(alpha: 0.15)),
                      backgroundColor: Colors.white.withValues(alpha: 0.04),
                    ),
                    child: Align(
                        alignment: Alignment.centerLeft,
                        child: Text(tutorDisplayText(data.questions[tutorState.quizRushCurrentIndex].options[i]),
                            style: const TextStyle(fontSize: 12.5, color: AiTutorColors.panelText))),
                  ),
                ),
              ),
          ] else ...[
            Builder(builder: (context) {
              final score = tutorState.quizRushAnswers.where((a) => a.correct).length;
              final total = tutorState.quizRushAnswers.length;
              return Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text('$score/$total', style: const TextStyle(fontWeight: FontWeight.w800, fontSize: 22, color: AiTutorColors.nudgeText)),
                  Text(score >= (total / 2).ceil() ? '🎉 Passed! Orchard watered!' : '💪 Keep practicing!',
                      style: const TextStyle(fontSize: 12, color: AiTutorColors.panelText)),
                  const SizedBox(height: 10),
                  ElevatedButton(
                    onPressed: () => ref.read(tutorProvider.notifier).closeQuizRush(),
                    style: ElevatedButton.styleFrom(backgroundColor: AiTutorColors.rushAction, foregroundColor: Colors.white),
                    child: const Text('Done'),
                  ),
                ],
              );
            }),
          ],
        ],
      ),
    );
  }
}

class _StoryPanel extends ConsumerWidget {
  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final tutorState = ref.watch(tutorProvider);
    final story = tutorState.storyData;

    return Container(
      margin: const EdgeInsets.all(12),
      padding: const EdgeInsets.all(14),
      constraints: const BoxConstraints(maxHeight: 400),
      decoration: BoxDecoration(
        color: AiTutorColors.storyPanelBg,
        borderRadius: BorderRadius.circular(12),
        border: Border.all(color: AiTutorColors.storyPanelBorder, width: 1.5),
      ),
      child: Column(
        mainAxisSize: MainAxisSize.min,
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            children: [
              Expanded(
                  child: Text('📖 ${story?.title ?? 'Story Mode'}',
                      style: const TextStyle(fontWeight: FontWeight.w700, fontSize: 13, color: AiTutorColors.panelText))),
              IconButton(
                  icon: const Icon(Icons.close_rounded, size: 18, color: Colors.white54),
                  onPressed: () => ref.read(tutorProvider.notifier).closeStory()),
            ],
          ),
          if (tutorState.storyLoading)
            const Padding(padding: EdgeInsets.symmetric(vertical: 20), child: Center(child: CircularProgressIndicator(color: AiTutorColors.storyAction)))
          else if (story != null) ...[
            Flexible(
                child: SingleChildScrollView(
                    child: Text(tutorDisplayText(story.story), style: const TextStyle(fontSize: 13.5, color: AiTutorColors.panelText, height: 1.7)))),
            const SizedBox(height: 10),
            if (!tutorState.storyCompleted)
              ElevatedButton(
                onPressed: () => ref.read(tutorProvider.notifier).finishStory(),
                style: ElevatedButton.styleFrom(backgroundColor: AiTutorColors.storyAction, foregroundColor: Colors.white),
                child: const Text('✅ I finished the story!'),
              )
            else
              Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  const Text('🌳 Orchard watered!', style: TextStyle(fontWeight: FontWeight.w700, color: AiTutorColors.panelText)),
                  const SizedBox(height: 10),
                  ElevatedButton(
                    onPressed: () => ref.read(tutorProvider.notifier).closeStory(),
                    style: ElevatedButton.styleFrom(backgroundColor: AiTutorColors.storyAction, foregroundColor: Colors.white),
                    child: const Text('Done'),
                  ),
                ],
              ),
          ] else
            const Text('Could not write a story right now — try again in a moment.', style: TextStyle(color: AiTutorColors.panelSubText, fontSize: 13)),
        ],
      ),
    );
  }
}

class _InputRow extends ConsumerWidget {
  final TextEditingController controller;
  final bool sending;
  final void Function([String?]) onSend;
  final TalkToSamState talkState;
  final List<PendingImage> chatImages;
  final VoidCallback onPickImages;

  const _InputRow({
    required this.controller,
    required this.sending,
    required this.onSend,
    required this.talkState,
    required this.chatImages,
    required this.onPickImages,
  });

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    return Column(
      mainAxisSize: MainAxisSize.min,
      children: [
        if (chatImages.isNotEmpty)
          Container(
            height: 64,
            padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 6),
            decoration: const BoxDecoration(border: Border(top: BorderSide(color: AiTutorColors.border))),
            child: ListView.separated(
              scrollDirection: Axis.horizontal,
              itemCount: chatImages.length,
              separatorBuilder: (_, _) => const SizedBox(width: 6),
              itemBuilder: (context, i) => Stack(
                children: [
                  ClipRRect(
                    borderRadius: BorderRadius.circular(8),
                    child: Image.memory(
                      base64Decode(chatImages[i].dataUrl.split(',').last),
                      width: 52,
                      height: 52,
                      fit: BoxFit.cover,
                    ),
                  ),
                  Positioned(
                    top: -4,
                    right: -4,
                    child: GestureDetector(
                      onTap: () => ref.read(tutorProvider.notifier).removeImage(i),
                      child: Container(
                        width: 18,
                        height: 18,
                        decoration: const BoxDecoration(color: Colors.black87, shape: BoxShape.circle),
                        alignment: Alignment.center,
                        child: const Icon(Icons.close_rounded, size: 12, color: Colors.white),
                      ),
                    ),
                  ),
                ],
              ),
            ),
          ),
        Container(
          padding: const EdgeInsets.fromLTRB(12, 10, 12, 10),
          decoration: const BoxDecoration(border: Border(top: BorderSide(color: AiTutorColors.border))),
          child: Row(
            children: [
              Expanded(
                child: TextField(
                  controller: controller,
                  enabled: !sending,
                  style: const TextStyle(color: AiTutorColors.text, fontSize: 14),
                  decoration: InputDecoration(
                    hintText: 'Ask anything about this unit...',
                    hintStyle: const TextStyle(color: Color(0xB8D9E4FF)),
                    isDense: true,
                    filled: true,
                    fillColor: AiTutorColors.inputBg,
                    contentPadding: const EdgeInsets.symmetric(horizontal: 12, vertical: 12),
                    border: OutlineInputBorder(borderRadius: BorderRadius.circular(11), borderSide: const BorderSide(color: AiTutorColors.inputBorder)),
                    enabledBorder: OutlineInputBorder(borderRadius: BorderRadius.circular(11), borderSide: const BorderSide(color: AiTutorColors.inputBorder)),
                    focusedBorder: OutlineInputBorder(borderRadius: BorderRadius.circular(11), borderSide: const BorderSide(color: Color(0xFFA8BEFF), width: 1.5)),
                  ),
                  onSubmitted: (_) => onSend(),
                  textInputAction: TextInputAction.send,
                ),
              ),
              const SizedBox(width: 2),
              _AttachButton(onTap: onPickImages),
              const SizedBox(width: 2),
              _TalkToSamMicButton(talkState: talkState),
              const SizedBox(width: 6),
              _SendButton(
                sending: sending,
                onSend: onSend,
                onStop: () => ref.read(tutorProvider.notifier).stopSending(),
              ),
            ],
          ),
        ),
      ],
    );
  }
}

class _AttachButton extends StatelessWidget {
  final VoidCallback onTap;

  const _AttachButton({required this.onTap});

  @override
  Widget build(BuildContext context) {
    return Material(
      color: Colors.transparent,
      shape: const CircleBorder(),
      child: InkWell(
        customBorder: const CircleBorder(),
        onTap: onTap,
        child: const SizedBox(
          width: 34,
          height: 42,
          child: Icon(Icons.attach_file_rounded, color: Color(0xFFEAF1FF), size: 20),
        ),
      ),
    );
  }
}

class _TalkToSamMicButton extends ConsumerStatefulWidget {
  final TalkToSamState talkState;

  const _TalkToSamMicButton({required this.talkState});

  @override
  ConsumerState<_TalkToSamMicButton> createState() => _TalkToSamMicButtonState();
}

class _TalkToSamMicButtonState extends ConsumerState<_TalkToSamMicButton> with SingleTickerProviderStateMixin {
  late final AnimationController _pulseCtrl;

  bool get _active => widget.talkState.recording || widget.talkState.speaking;

  @override
  void initState() {
    super.initState();
    _pulseCtrl = AnimationController(vsync: this, duration: const Duration(milliseconds: 1200));
    if (_active) _pulseCtrl.repeat(reverse: true);
  }

  @override
  void didUpdateWidget(covariant _TalkToSamMicButton oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (_active && !_pulseCtrl.isAnimating) {
      _pulseCtrl.repeat(reverse: true);
    } else if (!_active && _pulseCtrl.isAnimating) {
      _pulseCtrl.stop();
      _pulseCtrl.value = 0;
    }
  }

  @override
  void dispose() {
    _pulseCtrl.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final talkState = widget.talkState;
    final disabled = !talkState.open && (talkState.speaking || talkState.busy);
    // Red while recording, green while Sam is speaking, blue otherwise — mirrors
    // web's `.eg-talk-sam-mic.recording`/`.speaking` gradients.
    final gradientColors = talkState.recording
        ? const [Color(0xFFDC3C50), Color(0xFFB4283C)]
        : talkState.speaking
            ? const [Color(0xFF28B464), Color(0xFF1E8C50)]
            : const [Color(0xFF4A7CF7), Color(0xFF2D5FD4)];
    final glowColor = talkState.recording
        ? const Color(0xFFFF6478)
        : talkState.speaking
            ? const Color(0xFF64DC96)
            : const Color(0xFF648CFF);

    return AnimatedBuilder(
      animation: _pulseCtrl,
      builder: (context, _) {
        final pulse = _active ? _pulseCtrl.value : 0.0;
        return GestureDetector(
          onTap: disabled ? null : () => ref.read(talkToSamProvider.notifier).togglePopup(),
          child: Container(
            width: 42,
            height: 42,
            decoration: BoxDecoration(
              shape: BoxShape.circle,
              gradient: LinearGradient(colors: gradientColors),
              border: Border.all(color: const Color(0xB278A0FF), width: 2),
              // Two-layer pulsing glow — mirrors web's `egMicPulse` keyframes
              // (`0 4px 16-24px` soft blur + `0 0 0 3-6px` expanding ring).
              boxShadow: _active
                  ? [
                      BoxShadow(
                        color: glowColor.withValues(alpha: 0.4 + 0.2 * pulse),
                        offset: const Offset(0, 4),
                        blurRadius: 16 + 8 * pulse,
                      ),
                      BoxShadow(
                        color: glowColor.withValues(alpha: 0.2 + 0.1 * pulse),
                        spreadRadius: 3 + 3 * pulse,
                      ),
                    ]
                  : null,
            ),
            alignment: Alignment.center,
            child: Stack(
              clipBehavior: Clip.none,
              alignment: Alignment.center,
              children: [
                Column(
                  mainAxisAlignment: MainAxisAlignment.center,
                  children: [
                    Icon(talkState.open ? Icons.close_rounded : Icons.mic_rounded, color: Colors.white, size: 16),
                    const Text('SAM', style: TextStyle(color: Colors.white, fontSize: 6, fontWeight: FontWeight.w700)),
                  ],
                ),
                if (_active)
                  const Positioned(
                    bottom: -8,
                    child: _Waveform(active: true, barCount: 5, minHeight: 4, maxHeight: 10, barWidth: 2.5, spacing: 2, colors: [Colors.white]),
                  ),
              ],
            ),
          ),
        );
      },
    );
  }
}

/// Animated bar waveform — mirrors web's `egWaveBarBounce`/`egPopupWave`
/// keyframes (staggered bars bouncing between a min/max height). Used both
/// on the mic button (5 white bars) and the status panel (12 colored bars).
class _Waveform extends StatefulWidget {
  final bool active;
  final int barCount;
  final double minHeight;
  final double maxHeight;
  final double barWidth;
  final double spacing;
  final List<Color> colors;
  final Duration duration;

  const _Waveform({
    required this.active,
    this.barCount = 5,
    this.minHeight = 4,
    this.maxHeight = 12,
    this.barWidth = 3,
    this.spacing = 2,
    required this.colors,
    this.duration = const Duration(milliseconds: 700),
  });

  @override
  State<_Waveform> createState() => _WaveformState();
}

class _WaveformState extends State<_Waveform> with SingleTickerProviderStateMixin {
  late final AnimationController _ctrl;

  @override
  void initState() {
    super.initState();
    _ctrl = AnimationController(vsync: this, duration: widget.duration);
    if (widget.active) _ctrl.repeat();
  }

  @override
  void didUpdateWidget(covariant _Waveform oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (widget.active && !_ctrl.isAnimating) {
      _ctrl.repeat();
    } else if (!widget.active && _ctrl.isAnimating) {
      _ctrl.stop();
    }
  }

  @override
  void dispose() {
    _ctrl.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    return AnimatedBuilder(
      animation: _ctrl,
      builder: (context, _) {
        return Row(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.end,
          children: List.generate(widget.barCount, (i) {
            final phase = (_ctrl.value + i / widget.barCount) % 1.0;
            final t = widget.active ? (0.5 + 0.5 * math.sin(phase * 2 * math.pi)) : 0.0;
            final height = widget.minHeight + (widget.maxHeight - widget.minHeight) * t;
            return Padding(
              padding: EdgeInsets.only(right: i == widget.barCount - 1 ? 0 : widget.spacing),
              child: Container(
                width: widget.barWidth,
                height: widget.active ? height : widget.minHeight,
                decoration: BoxDecoration(
                  color: widget.colors.length == 1 ? widget.colors.first : null,
                  gradient: widget.colors.length > 1
                      ? LinearGradient(begin: Alignment.topCenter, end: Alignment.bottomCenter, colors: widget.colors)
                      : null,
                  borderRadius: BorderRadius.circular(2),
                ),
              ),
            );
          }),
        );
      },
    );
  }
}

class _SendButton extends StatelessWidget {
  final bool sending;
  final void Function([String?]) onSend;
  final VoidCallback onStop;

  const _SendButton({required this.sending, required this.onSend, required this.onStop});

  @override
  Widget build(BuildContext context) {
    return GestureDetector(
      onTap: sending ? onStop : () => onSend(),
      child: Container(
        height: 42,
        padding: const EdgeInsets.symmetric(horizontal: 18),
        decoration: BoxDecoration(
          gradient: LinearGradient(
            colors: sending
                ? [AiTutorColors.stopGradientStart, AiTutorColors.stopGradientEnd]
                : [AiTutorColors.sendGradientStart, AiTutorColors.sendGradientEnd],
          ),
          borderRadius: BorderRadius.circular(10),
        ),
        alignment: Alignment.center,
        child: sending
            ? const Text('Stop', style: TextStyle(color: Colors.white, fontWeight: FontWeight.w700, fontSize: 13))
            : const Icon(Icons.send_rounded, color: Colors.white, size: 18),
      ),
    );
  }
}

/// Full-screen Sam: the animated avatar fills the screen with the reply
/// caption and mic controls in a compact panel at the bottom. Sam only talks
/// and gestures once her voice is actually audible.
class _SamLiveOverlay extends ConsumerWidget {
  final TalkToSamState talkState;
  final TutorState tutorState;

  const _SamLiveOverlay({required this.talkState, required this.tutorState});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final schoolName = ref.watch(dashboardProvider).value?.schoolName ?? '';
    final lastAi = tutorState.messages.where((m) => !m.isUser).lastOrNull;
    final mode = talkState.voicePlaying
        ? SamMode.speaking
        : talkState.recording
            ? SamMode.listening
            : (talkState.busy || tutorState.sending || talkState.speaking)
                ? SamMode.thinking
                : SamMode.idle;
    final glow = talkState.voicePlaying
        ? const Color(0x5532DC8C)
        : talkState.recording
            ? const Color(0x55FF5A6E)
            : const Color(0x335B6CFF);
    final subtitle = tutorState.lesson != null ? 'Teaching: ${tutorState.lesson!.title}' : (tutorState.subject.isNotEmpty ? tutorState.subject : 'Your AI Study Buddy');
    const bgBottom = Color(0xFF0A1345);

    return Material(
      color: bgBottom,
      child: DecoratedBox(
        decoration: const BoxDecoration(
          gradient: LinearGradient(
            begin: Alignment.topCenter,
            end: Alignment.bottomCenter,
            colors: [Color(0xFF22339F), Color(0xFF0E1A66), bgBottom],
          ),
        ),
        child: SafeArea(
          child: LayoutBuilder(builder: (context, constraints) => Column(
            children: [
              Padding(
                padding: const EdgeInsets.fromLTRB(16, 8, 12, 0),
                child: Row(
                  children: [
                    Expanded(
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          const Text('Sam', style: TextStyle(color: Colors.white, fontSize: 18, fontWeight: FontWeight.w800)),
                          Text(subtitle, maxLines: 1, overflow: TextOverflow.ellipsis, style: const TextStyle(color: Color(0xCCDCE4FF), fontSize: 12)),
                        ],
                      ),
                    ),
                    if (talkState.speaking)
                      IconButton(
                        tooltip: 'Mute Sam',
                        icon: const Icon(Icons.volume_off_rounded, color: Colors.white, size: 20),
                        onPressed: () => ref.read(talkToSamProvider.notifier).stopSpeaking(),
                      ),
                    TextButton.icon(
                      onPressed: () => ref.read(talkToSamProvider.notifier).togglePopup(),
                      icon: const Icon(Icons.close_rounded, size: 16, color: Colors.white),
                      label: const Text('End chat', style: TextStyle(color: Colors.white, fontWeight: FontWeight.w700, fontSize: 12)),
                      style: TextButton.styleFrom(
                        backgroundColor: const Color(0x66E5384F),
                        shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(20)),
                        padding: const EdgeInsets.symmetric(horizontal: 12),
                      ),
                    ),
                  ],
                ),
              ),
              Expanded(
                child: Stack(
                  children: [
                    Positioned.fill(
                      child: DecoratedBox(
                        decoration: BoxDecoration(
                          gradient: RadialGradient(center: const Alignment(0, 0.2), radius: 0.75, colors: [glow, Colors.transparent]),
                        ),
                      ),
                    ),
                    Align(
                      alignment: Alignment.bottomCenter,
                      child: SamAvatar(
                        mode: mode,
                        schoolName: schoolName,
                        getLevel: ref.read(talkToSamProvider.notifier).sampleVoice,
                        viewTop: 96,
                        viewHeight: 590,
                      ),
                    ),
                    Positioned(
                      left: 0,
                      right: 0,
                      bottom: 0,
                      height: 36,
                      child: IgnorePointer(
                        child: DecoratedBox(
                          decoration: BoxDecoration(
                            gradient: LinearGradient(
                              begin: Alignment.topCenter,
                              end: Alignment.bottomCenter,
                              colors: [bgBottom.withValues(alpha: 0), bgBottom],
                            ),
                          ),
                        ),
                      ),
                    ),
                  ],
                ),
              ),
              ConstrainedBox(
                constraints: BoxConstraints(maxHeight: constraints.maxHeight * 0.6),
                child: SingleChildScrollView(
                  child: _TalkToSamPanel(talkState: talkState, tutorSending: tutorState.sending, fallbackCaption: tutorState.sending ? (tutorState.approvedReply.isNotEmpty ? tutorState.approvedReply : tutorState.streamingReply) : lastAi?.text ?? ''),
                ),
              ),
            ],
          )),
        ),
      ),
    );
  }
}

/// Reply text shown simply at the bottom; follows the voice by scrolling in
/// step with the audio position so the spoken part stays in view.
class _SamCaption extends ConsumerStatefulWidget {
  final String text;
  final bool followVoice;

  const _SamCaption({required this.text, required this.followVoice});

  @override
  ConsumerState<_SamCaption> createState() => _SamCaptionState();
}

class _SamCaptionState extends ConsumerState<_SamCaption> {
  final _ctrl = ScrollController();
  late final ValueNotifier<double> _progress;

  @override
  void initState() {
    super.initState();
    _progress = ref.read(talkToSamProvider.notifier).voiceProgress;
    _progress.addListener(_follow);
  }

  void _follow() {
    if (!widget.followVoice || !_ctrl.hasClients) return;
    final target = _progress.value * _ctrl.position.maxScrollExtent;
    _ctrl.animateTo(target, duration: const Duration(milliseconds: 260), curve: Curves.linear);
  }

  @override
  void didUpdateWidget(covariant _SamCaption oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (oldWidget.text != widget.text) {
      WidgetsBinding.instance.addPostFrameCallback((_) {
        if (_ctrl.hasClients) _ctrl.jumpTo(0);
      });
    }
  }

  @override
  void dispose() {
    _progress.removeListener(_follow);
    _ctrl.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final maxHeight = math.min(120.0, MediaQuery.of(context).size.height * 0.17);
    return ConstrainedBox(
      constraints: BoxConstraints(maxHeight: maxHeight),
      child: Container(
        decoration: BoxDecoration(color: const Color(0x14FFFFFF), borderRadius: BorderRadius.circular(12)),
        child: SingleChildScrollView(
          controller: _ctrl,
          padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 8),
          child: Text(
            tutorDisplayText(widget.text),
            style: const TextStyle(color: Color(0xFFEEF1FF), fontSize: 13.5, height: 1.5),
          ),
        ),
      ),
    );
  }
}

/// Bottom panel of the full-screen Sam view: the reply caption (scrolls with
/// her voice), status line, errors and the single mic control.
class _TalkToSamPanel extends ConsumerWidget {
  final TalkToSamState talkState;
  final bool tutorSending;
  final String fallbackCaption;

  const _TalkToSamPanel({required this.talkState, required this.tutorSending, required this.fallbackCaption});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final thinking = talkState.busy || talkState.speaking || tutorSending;
    final micAction = talkState.recording ? 'Stop and send'
        : talkState.busy || tutorSending ? 'Stop Sam replying'
        : talkState.speaking ? 'Stop Sam speaking' : 'Ask by voice';
    final statusLabel = talkState.recording
        ? '🎙️ Listening... tap the mic again to send'
        : talkState.voicePlaying
            ? '🔊 Sam is talking...'
            : thinking
                ? '💭 Sam is thinking...'
                : '✨ Sam is ready';
    // Colors/animation speed per state — mirrors web's
    // `.eg-talk-sam-status-bar.recording/.speaking/.thinking` classes.
    final waveActive = talkState.recording || talkState.voicePlaying || thinking;
    final waveColors = talkState.recording
        ? const [Color(0xFFFF788C), Color(0xFFDC5064)]
        : talkState.voicePlaying
            ? const [Color(0xFF64DCA0), Color(0xFF3CB478)]
            : thinking
                ? const [Color(0x80C8B4FF)]
                : const [Color(0x59A0C0FF)];
    final waveDuration = talkState.busy ? const Duration(milliseconds: 800) : const Duration(milliseconds: 500);
    final labelColor = talkState.recording
        ? const Color(0xFFFFB4BE)
        : talkState.voicePlaying
            ? const Color(0xFF96FFBE)
            : Colors.white70;
    final caption = tutorSending ? fallbackCaption
        : talkState.caption.isNotEmpty ? talkState.caption : fallbackCaption;

    return Container(
      padding: const EdgeInsets.all(12),
      decoration: BoxDecoration(
        gradient: const LinearGradient(
          begin: Alignment.topLeft,
          end: Alignment.bottomRight,
          colors: [Color(0xF2121E55), Color(0xF50C1641)],
        ),
        border: Border.all(color: const Color(0x59788FFF)),
        borderRadius: BorderRadius.circular(18),
      ),
      margin: const EdgeInsets.fromLTRB(12, 0, 12, 12),
      child: Column(
        mainAxisSize: MainAxisSize.min,
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          if (caption.isNotEmpty) ...[
            _SamCaption(text: caption, followVoice: talkState.voicePlaying),
            const SizedBox(height: 8),
          ],
          Row(
            crossAxisAlignment: CrossAxisAlignment.center,
            children: [
              _Waveform(
                active: waveActive,
                barCount: 12,
                minHeight: 6,
                maxHeight: 20,
                barWidth: 3,
                spacing: 2,
                colors: waveColors,
                duration: waveDuration,
              ),
              const SizedBox(width: 10),
              Expanded(child: Text(statusLabel, style: TextStyle(color: labelColor, fontSize: 12, fontWeight: FontWeight.w500))),
            ],
          ),
          const SizedBox(height: 8),
          if (talkState.error?.isNotEmpty == true)
            Padding(
              padding: const EdgeInsets.only(top: 8),
              child: Text(talkState.error!, style: const TextStyle(color: Color(0xFFFFB0C0), fontSize: 12)),
            ),
          const SizedBox(height: 8),
          Center(
            child: IconButton.filled(
              tooltip: micAction,
              onPressed: () => unawaited(ref.read(talkToSamProvider.notifier).toggleRecording()),
              icon: Icon(talkState.recording || thinking ? Icons.stop_rounded : Icons.mic_rounded),
              iconSize: 28,
              padding: const EdgeInsets.all(14),
              style: IconButton.styleFrom(
                backgroundColor: talkState.recording ? const Color(0xFFDC5064) : const Color(0xFF5167DE),
                foregroundColor: Colors.white,
              ),
            ),
          ),
        ],
      ),
    );
  }
}
