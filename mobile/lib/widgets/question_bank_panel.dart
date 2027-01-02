import 'package:flutter/material.dart';

import '../models/question_bank.dart';
import '../services/chat_api_service.dart';

const _accent = Color(0xffc7bfff);
const _success = Color(0xff83e5ba);
const _cardColor = Color(0xff17245b);
const _panel = Color(0xff1d2c70);
const _ink = Color(0xff141e51);
const _problem = Color(0xffffb9bd);
const _readingText = TextStyle(color: Colors.white);

const _defaultPreparing = 'Sam is preparing exam questions for this concept…';
const _defaultWithheld = 'Exam questions are hidden for now. They will be back when your homework is unlocked.';
const _storyFailed = 'Sam could not write this story right now. Please try again.';

/// "Questions you may get on this concept" for a Mastery Path LEARN step.
///
/// Reveal and story state is keyed by item id and cleared whenever [scopeKey]
/// (the concept's session key and index) changes, so nothing leaks between
/// concepts. A story answer that arrives after that, or after dispose, is
/// ignored.
class QuestionBankPanel extends StatefulWidget {
  const QuestionBankPanel({
    super.key,
    required this.bank,
    required this.scopeKey,
    this.loadStory,
    this.onCheckAgain,
    this.title = 'Questions you may get on this concept',
  });

  final QuestionBank bank;
  final String scopeKey;
  /// Offers "Teach me as a story" when set.
  final Future<QuestionBankStory> Function(String itemId)? loadStory;
  final String title;

  /// Shown for a still-preparing bank once silent refreshing has given up.
  final VoidCallback? onCheckAgain;

  @override
  State<QuestionBankPanel> createState() => _QuestionBankPanelState();
}

class _QuestionBankPanelState extends State<QuestionBankPanel> {
  // Steps revealed per item id; an absent id means "Show me how" was not used.
  final _revealed = <String, int>{};
  final _everything = <String>{};
  final _stories = <String, QuestionBankStory>{};
  final _storyOpen = <String>{};
  final _storyLoading = <String>{};
  final _storyErrors = <String, String>{};
  int _generation = 0;

  @override
  void didUpdateWidget(QuestionBankPanel oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (oldWidget.scopeKey != widget.scopeKey) {
      _generation++;
      _revealed.clear();
      _everything.clear();
      _stories.clear();
      _storyOpen.clear();
      _storyLoading.clear();
      _storyErrors.clear();
    }
  }

  bool _complete(QuestionBankItem item) =>
      _everything.contains(item.id) || (_revealed[item.id] ?? -1) >= item.steps.length;

  int _stepsShown(QuestionBankItem item) =>
      _everything.contains(item.id) ? item.steps.length : _revealed[item.id] ?? 0;

  void _showHow(QuestionBankItem item) => setState(() => _revealed[item.id] = item.steps.isEmpty ? 0 : 1);

  void _nextStep(QuestionBankItem item) =>
      setState(() => _revealed[item.id] = ((_revealed[item.id] ?? 0) + 1).clamp(0, item.steps.length));

  void _showEverything(QuestionBankItem item) => setState(() => _everything.add(item.id));

  Future<void> _teach(QuestionBankItem item) async {
    final id = item.id;
    if (_storyLoading.contains(id)) return;
    if (_stories.containsKey(id)) {
      setState(() => _storyOpen.add(id));
      return;
    }
    final generation = _generation;
    setState(() {
      _storyLoading.add(id);
      _storyErrors.remove(id);
    });
    try {
      final story = await widget.loadStory!(id);
      if (!mounted || generation != _generation) return;
      setState(() {
        _storyLoading.remove(id);
        _stories[id] = story;
        _storyOpen.add(id);
      });
    } catch (error) {
      if (!mounted || generation != _generation) return;
      setState(() {
        _storyLoading.remove(id);
        _storyErrors[id] = error is MasteryPathRequestError && error.message.trim().isNotEmpty
            ? error.message
            : _storyFailed;
      });
    }
  }

  ButtonStyle get _primary => FilledButton.styleFrom(
    backgroundColor: _accent, foregroundColor: _ink, minimumSize: const Size.fromHeight(48),
  );

  ButtonStyle get _secondary => OutlinedButton.styleFrom(
    foregroundColor: _accent, minimumSize: const Size(48, 48),
    side: BorderSide(color: _accent.withValues(alpha: .55)),
  );

  ButtonStyle get _quiet => TextButton.styleFrom(foregroundColor: _accent, minimumSize: const Size(48, 48));

  Widget _pill(String text, {Color color = _accent, double size = 12}) => Container(
    padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 4),
    decoration: BoxDecoration(color: color.withValues(alpha: .16), borderRadius: BorderRadius.circular(20)),
    child: Text(text, style: TextStyle(color: color, fontSize: size, fontWeight: FontWeight.bold)),
  );

  Widget _labelled(String label, String semantics, VoidCallback? onTap, Widget button) => Semantics(
    button: true, enabled: onTap != null, excludeSemantics: true, label: '$label, $semantics', onTap: onTap,
    child: button,
  );

  Widget _block(Color color, List<Widget> children) => Semantics(
    liveRegion: true, container: true,
    child: Container(
      margin: const EdgeInsets.only(top: 10),
      padding: const EdgeInsets.all(12),
      decoration: BoxDecoration(
        color: color.withValues(alpha: .1), borderRadius: BorderRadius.circular(14),
        border: Border.all(color: color.withValues(alpha: .35)),
      ),
      child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: children),
    ),
  );

  Widget _caption(String text, Color color) =>
      Text(text, style: TextStyle(color: color, fontWeight: FontWeight.bold, fontSize: 13));

  Widget _item(int index, QuestionBankItem item) {
    final number = index + 1;
    final n = item.steps.length;
    final shown = _stepsShown(item);
    final started = _everything.contains(item.id) || _revealed.containsKey(item.id);
    final complete = _complete(item);
    final id = item.id;
    final story = _stories[id];
    final loading = _storyLoading.contains(id);
    final storyError = _storyErrors[id];
    final storyOpen = story != null && _storyOpen.contains(id);
    final hasMemory = item.remember.isNotEmpty || item.keywords.isNotEmpty;
    final marks = item.marks;
    final VoidCallback advance = started ? () => _nextStep(item) : () => _showHow(item);
    return Container(
      key: ValueKey('question-bank-item-$id'),
      margin: const EdgeInsets.only(top: 12),
      padding: const EdgeInsets.all(14),
      decoration: BoxDecoration(
        color: _panel, borderRadius: BorderRadius.circular(14),
        border: Border.all(color: _accent.withValues(alpha: .2)),
      ),
      child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
        Wrap(spacing: 8, runSpacing: 4, crossAxisAlignment: WrapCrossAlignment.center, children: [
          _pill('Q$number', size: 13),
          if (marks != null) _pill('$marks ${marks == 1 ? 'mark' : 'marks'}', color: _success),
        ]),
        const SizedBox(height: 8),
        SelectableText(item.question, style: _readingText.copyWith(fontSize: 16, fontWeight: FontWeight.w600, height: 1.4)),
        for (var i = 0; i < shown; i++) _block(_accent, [
          _caption('Step ${i + 1} of $n', _accent),
          const SizedBox(height: 4),
          SelectableText(item.steps[i], style: _readingText),
        ]),
        if (started && complete) _block(_success, [
          _caption('Exam-ready answer', _success),
          const SizedBox(height: 4),
          SelectableText(item.answer, style: _readingText),
        ]),
        if (started && complete && hasMemory) _block(_accent, [
          _caption('Remember it', _accent),
          if (item.remember.isNotEmpty) ...[
            const SizedBox(height: 4),
            SelectableText(item.remember, style: _readingText),
          ],
          if (item.keywords.isNotEmpty) Padding(
            padding: const EdgeInsets.only(top: 8),
            child: Wrap(spacing: 6, runSpacing: 6, children: [
              for (final keyword in item.keywords) _pill(keyword),
            ]),
          ),
        ]),
        if (!complete) ...[
          const SizedBox(height: 12),
          _labelled(started ? 'Next step' : 'Show me how', 'question $number', advance,
            FilledButton(style: _primary, onPressed: advance, child: Text(started ? 'Next step' : 'Show me how'))),
        ],
        const SizedBox(height: 8),
        Wrap(spacing: 8, runSpacing: 4, crossAxisAlignment: WrapCrossAlignment.center, children: [
          if (!complete) _labelled('Show everything', 'question $number', () => _showEverything(item),
            TextButton(style: _quiet, onPressed: () => _showEverything(item), child: const Text('Show everything'))),
          if (storyError != null && !loading) _labelled('Try again', 'story for question $number', () => _teach(item),
            OutlinedButton.icon(
              style: _secondary, onPressed: () => _teach(item),
              icon: const Icon(Icons.refresh, size: 18), label: const Text('Try again'),
            ))
          else if (story != null) _labelled(
            storyOpen ? 'Hide story' : 'Show story', 'question $number',
            () => setState(() => storyOpen ? _storyOpen.remove(id) : _storyOpen.add(id)),
            OutlinedButton.icon(
              style: _secondary,
              onPressed: () => setState(() => storyOpen ? _storyOpen.remove(id) : _storyOpen.add(id)),
              icon: const Icon(Icons.auto_stories_outlined, size: 18),
              label: Text(storyOpen ? 'Hide story' : 'Show story'),
            ))
          else if (widget.loadStory != null) _labelled('Teach me as a story', 'question $number', loading ? null : () => _teach(item),
            OutlinedButton.icon(
              style: _secondary, onPressed: loading ? null : () => _teach(item),
              icon: const Icon(Icons.auto_stories_outlined, size: 18), label: const Text('Teach me as a story'),
            )),
        ]),
        if (loading) Semantics(
          liveRegion: true,
          child: Padding(
            padding: const EdgeInsets.only(top: 8),
            child: Row(children: [
              const SizedBox(width: 18, height: 18, child: CircularProgressIndicator(strokeWidth: 2, color: _accent)),
              const SizedBox(width: 10),
              const Expanded(child: Text('Sam is writing your story…', style: TextStyle(color: Colors.white70))),
            ]),
          ),
        ),
        if (storyError != null && !loading) Semantics(
          liveRegion: true,
          child: Padding(
            padding: const EdgeInsets.only(top: 8),
            child: Text(storyError, style: const TextStyle(color: _problem)),
          ),
        ),
        if (storyOpen) _storyCard(story),
      ]),
    );
  }

  Widget _storyCard(QuestionBankStory story) => _block(_accent, [
    Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
      const Padding(padding: EdgeInsets.only(top: 2, right: 8), child: Icon(Icons.auto_stories, color: _accent, size: 20)),
      Expanded(child: Text(story.title, style: const TextStyle(fontSize: 16, fontWeight: FontWeight.bold))),
    ]),
    for (final paragraph in story.paragraphs) Padding(
      padding: const EdgeInsets.only(top: 8),
      child: SelectableText(paragraph, style: const TextStyle(height: 1.5)),
    ),
    if (story.takeaway.isNotEmpty) Padding(
      padding: const EdgeInsets.only(top: 10),
      child: Text.rich(TextSpan(children: [
        const TextSpan(text: 'Remember: ', style: TextStyle(color: _success, fontWeight: FontWeight.bold)),
        TextSpan(text: story.takeaway),
      ])),
    ),
  ]);

  Widget _note(IconData icon, String message, {Widget? action}) => Semantics(
    liveRegion: true, container: true,
    child: Container(
      margin: const EdgeInsets.only(top: 10),
      padding: const EdgeInsets.all(12),
      decoration: BoxDecoration(
        color: _accent.withValues(alpha: .12), borderRadius: BorderRadius.circular(14),
        border: Border.all(color: _accent.withValues(alpha: .3)),
      ),
      child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
        Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
          Padding(padding: const EdgeInsets.only(top: 2, right: 10), child: Icon(icon, color: _accent, size: 20)),
          Expanded(child: Text(message)),
        ]),
        ?action,
      ]),
    ),
  );

  @override
  Widget build(BuildContext context) {
    final bank = widget.bank;
    final body = switch (bank.status) {
      QuestionBankStatus.preparing => [
        _note(Icons.hourglass_top_rounded, bank.message.isEmpty ? _defaultPreparing : bank.message,
          action: widget.onCheckAgain == null ? null : Align(
            alignment: Alignment.centerLeft,
            child: TextButton(style: _quiet, onPressed: widget.onCheckAgain, child: const Text('Check again')),
          )),
      ],
      QuestionBankStatus.withheld => [
        _note(Icons.info_outline, bank.message.isEmpty ? _defaultWithheld : bank.message),
      ],
      QuestionBankStatus.ready => [
        for (var i = 0; i < bank.items.length; i++) _item(i, bank.items[i]),
      ],
    };
    return DefaultTextStyle.merge(
      style: const TextStyle(color: Colors.white, fontSize: 15, height: 1.4),
      child: Card(
        margin: const EdgeInsets.only(bottom: 12),
        color: _cardColor,
        child: Padding(
          padding: const EdgeInsets.all(16),
          child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
            Semantics(
              header: true,
              child: Text(widget.title, style: const TextStyle(fontSize: 18, fontWeight: FontWeight.bold)),
            ),
            ...body,
          ]),
        ),
      ),
    );
  }
}
