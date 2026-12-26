// Mastery Path "Question Bank" models — mirror `path.questionBank` and the
// `{"action":"story"}` response from `backend/src/chat/`. Parsing is defensive:
// anything unreadable is dropped so it can never block the lesson.

const questionBankMaxItems = 12;
const _maxSteps = 8;
const _maxKeywords = 8;
const _maxDiagrams = 3;

String? _text(Object? value) =>
    value is String && value.trim().isNotEmpty ? value.trim() : null;

List<String> _texts(Object? value, int limit) => value is List
    ? value.map(_text).whereType<String>().take(limit).toList(growable: false)
    : const [];

class QuestionBankDiagram {
  const QuestionBankDiagram({
    required this.id,
    required this.pageNumber,
    required this.description,
    required this.imageDataUrl,
  });

  final String id;
  final int pageNumber;
  final String description;
  final String imageDataUrl;

  static QuestionBankDiagram? tryParse(Object? raw) {
    if (raw is! Map) return null;
    final id = _text(raw['id']);
    final data = raw['imageDataUrl'];
    final page = raw['pageNumber'];
    if (id == null ||
        data is! String ||
        data.length > 3_000_000 ||
        !RegExp(
          r'^data:image/png;base64,[A-Za-z0-9+/]+={0,2}$',
        ).hasMatch(data) ||
        page is! num ||
        !page.isFinite ||
        page < 1)
      return null;
    return QuestionBankDiagram(
      id: id,
      pageNumber: page.round(),
      description: _text(raw['description']) ?? '',
      imageDataUrl: data,
    );
  }
}

enum QuestionBankStatus { ready, preparing, withheld }

class QuestionBankItem {
  const QuestionBankItem({
    required this.id,
    required this.question,
    required this.answer,
    this.marks,
    this.steps = const [],
    this.remember = '',
    this.keywords = const [],
    this.diagrams = const [],
  });

  final String id;
  final String question;
  final int? marks;
  final List<String> steps;
  final String answer;
  final String remember;
  final List<String> keywords;
  final List<QuestionBankDiagram> diagrams;

  /// Returns null when the item has no usable id, question or answer.
  static QuestionBankItem? tryParse(Object? raw) {
    if (raw is! Map) return null;
    final id = _text(raw['id']);
    final answer = _text(raw['answer']);
    final question = raw['question'];
    if (id == null ||
        answer == null ||
        question is! String ||
        question.trim().isEmpty)
      return null;
    final marks = raw['marks'];
    return QuestionBankItem(
      id: id,
      // Keep inner line breaks (MCQ options) and drop only the outer whitespace.
      question: question.trim(),
      answer: answer,
      marks: marks is num && marks.isFinite && marks > 0 ? marks.round() : null,
      steps: _texts(raw['steps'], _maxSteps),
      remember: _text(raw['remember']) ?? '',
      keywords: _texts(raw['keywords'], _maxKeywords),
      diagrams: raw['diagrams'] is List
          ? (raw['diagrams'] as List)
                .map(QuestionBankDiagram.tryParse)
                .whereType<QuestionBankDiagram>()
                .take(_maxDiagrams)
                .toList(growable: false)
          : const [],
    );
  }
}

class QuestionBank {
  const QuestionBank({
    required this.status,
    this.concept = '',
    this.message = '',
    this.items = const [],
  });

  final QuestionBankStatus status;
  final String concept;
  final String message;
  final List<QuestionBankItem> items;

  /// Returns null when no panel should be shown: an absent or unreadable
  /// field, an unknown status, or a ready bank without a single valid item.
  static QuestionBank? tryParse(Object? raw) {
    if (raw is! Map) return null;
    final status = switch (raw['status']) {
      'ready' => QuestionBankStatus.ready,
      'preparing' => QuestionBankStatus.preparing,
      'withheld' => QuestionBankStatus.withheld,
      _ => null,
    };
    if (status == null) return null;
    final concept = _text(raw['concept']) ?? '';
    final message = _text(raw['message']) ?? '';
    if (status != QuestionBankStatus.ready) {
      return QuestionBank(status: status, concept: concept, message: message);
    }
    final items = <QuestionBankItem>[];
    final seen = <String>{};
    final rawItems = raw['items'];
    if (rawItems is List) {
      for (final value in rawItems) {
        final item = QuestionBankItem.tryParse(value);
        if (item == null || !seen.add(item.id)) continue;
        items.add(item);
        if (items.length == questionBankMaxItems) break;
      }
    }
    if (items.isEmpty) return null;
    return QuestionBank(
      status: status,
      concept: concept,
      message: message,
      items: List.unmodifiable(items),
    );
  }
}

class QuestionBankStory {
  const QuestionBankStory({
    required this.itemId,
    required this.title,
    required this.paragraphs,
    this.takeaway = '',
  });

  final String itemId;
  final String title;
  final List<String> paragraphs;
  final String takeaway;

  /// Returns null unless the story answers [itemId] and has something to read.
  static QuestionBankStory? tryParse(Object? raw, String itemId) {
    if (raw is! Map) return null;
    final id = _text(raw['itemId']);
    if (id != null && id != itemId) return null;
    final paragraphs = _texts(raw['paragraphs'], 20);
    if (paragraphs.isEmpty) return null;
    return QuestionBankStory(
      itemId: itemId,
      title: _text(raw['title']) ?? 'Story',
      paragraphs: paragraphs,
      takeaway: _text(raw['takeaway']) ?? '',
    );
  }
}
