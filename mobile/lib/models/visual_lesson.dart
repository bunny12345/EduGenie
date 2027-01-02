/// Visual Learning — mirrors `/chat/visual-lessons` in `web/src/api.js`.
library;

import 'question_bank.dart';

int _int(Object? value) => value is num ? value.round() : int.tryParse('${value ?? ''}') ?? 0;
String _str(Object? value) => value?.toString() ?? '';

class VisualVideoSummary {
  final String id;
  final String title;
  final int durationMs;
  final int sceneCount;
  final int partCount;
  final int lastScene;
  final bool completed;

  const VisualVideoSummary({required this.id, required this.title, required this.durationMs, required this.sceneCount, required this.lastScene, required this.completed, this.partCount = 1});

  double get progress => completed ? 1 : sceneCount == 0 ? 0 : (lastScene / sceneCount).clamp(0, 1).toDouble();

  factory VisualVideoSummary.fromJson(Map<String, dynamic> json) => VisualVideoSummary(
        id: _str(json['id']),
        title: _str(json['title']),
        durationMs: _int(json['durationMs']),
        sceneCount: _int(json['sceneCount']),
        partCount: json['partCount'] == null ? 1 : _int(json['partCount']),
        lastScene: _int(json['lastScene']),
        completed: json['completed'] == true,
      );
}

class VisualUnit {
  final String lessonId;
  final String title;
  final String subject;
  final String className;
  final int orderIndex;
  final VisualVideoSummary? video;

  const VisualUnit({required this.lessonId, required this.title, required this.subject, required this.className, required this.orderIndex, this.video});

  factory VisualUnit.fromJson(Map<String, dynamic> json) => VisualUnit(
        lessonId: _str(json['lessonId']),
        title: _str(json['title']),
        subject: _str(json['subject']),
        className: _str(json['className']),
        orderIndex: _int(json['orderIndex']),
        video: json['video'] is Map ? VisualVideoSummary.fromJson(Map<String, dynamic>.from(json['video'] as Map)) : null,
      );
}

class VisualItem {
  final String title;
  final String text;
  final String math;
  final String emoji;
  final int at;

  const VisualItem({this.title = '', this.text = '', this.math = '', this.emoji = '', this.at = 0});

  String get label => text.isNotEmpty ? text : title;

  factory VisualItem.fromJson(Map<String, dynamic> json) => VisualItem(
        title: _str(json['title']),
        text: _str(json['text']),
        math: _str(json['math']),
        emoji: _str(json['emoji']),
        at: _int(json['at']),
      );
}

class VisualWord {
  final String word;
  final int start;
  final int end;
  const VisualWord(this.word, this.start, this.end);
}

class DiagramMark {
  final String shape;
  final List<double> coords;
  final int color;
  final String text;
  final int at;
  final int ms;
  /// Narration windows in which the mark is highlighted; [flash] marks show only then.
  final List<(int, int)> hi;
  final bool flash;

  const DiagramMark(this.shape, this.coords, this.color, this.text, this.at, this.ms, {this.hi = const [], this.flash = false});

  bool litAt(int t) => hi.any((window) => t >= window.$1 && t < window.$2);

  factory DiagramMark.fromJson(Map<String, dynamic> json) {
    final shape = _str(json['shape']);
    final raw = json['coords'];
    final color = _str(json['color']);
    final ms = _int(json['ms']);
    if (raw is! List || raw.any((n) => n is! num || !n.isFinite) || !RegExp(r'^#[0-9a-fA-F]{6}$').hasMatch(color) || ms < 1) {
      throw const FormatException('This Unit has invalid drawing data.');
    }
    final valid = switch (shape) {
      'label' || 'dot' => raw.length == 2,
      'circle' => raw.length == 3,
      'move' || 'ellipse' => raw.length == 4,
      'arc' || 'wedge' => raw.length == 5,
      'line' => raw.length >= 4 && raw.length.isEven,
      'polygon' || 'tip' => raw.length >= 6 && raw.length.isEven,
      _ => false,
    };
    if (!valid) throw const FormatException('This Unit has an unsupported drawing.');
    return DiagramMark(shape, [for (final n in raw) (n as num).toDouble()], int.parse('ff${color.substring(1)}', radix: 16),
        _str(json['text']), _int(json['at']), ms,
        hi: [
          for (final window in json['hi'] as List? ?? const [])
            if (window is List && window.length >= 2) (_int(window[0]), _int(window[1])),
        ],
        flash: json['flash'] == true);
  }
}

class VisualScene {
  final String type;
  final String heading;
  final List<VisualItem> items;
  final List<({double x, double y})> points;
  final String answer;
  final int? revealAt;
  final int durationMs;
  final String audioUrl;
  final List<VisualWord> words;
  final List<DiagramMark> diagram;
  /// Thinking time; the question is empty for the quiz.
  final List<({int start, int end, String question})> pauses;

  const VisualScene({
    required this.type,
    required this.heading,
    required this.items,
    this.points = const [],
    this.answer = '',
    this.revealAt,
    required this.durationMs,
    this.audioUrl = '',
    this.words = const [],
    this.diagram = const [],
    this.pauses = const [],
  });

  factory VisualScene.fromJson(Map<String, dynamic> json) => VisualScene(
        type: _str(json['type']),
        heading: _str(json['heading']),
        items: [for (final item in json['items'] as List? ?? const []) if (item is Map) VisualItem.fromJson(Map<String, dynamic>.from(item))],
        points: [
          for (final point in json['points'] as List? ?? const [])
            if (point is Map && point['x'] is num && point['y'] is num) (x: (point['x'] as num).toDouble(), y: (point['y'] as num).toDouble()),
        ],
        answer: _str(json['answer']),
        revealAt: json['revealAt'] is num ? (json['revealAt'] as num).round() : null,
        durationMs: _int(json['durationMs']),
        audioUrl: _str(json['audioUrl']),
        diagram: [
          for (final mark in json['diagram'] as List? ?? const []) DiagramMark.fromJson(Map<String, dynamic>.from(mark as Map)),
        ],
        pauses: [
          for (final pause in json['pauses'] as List? ?? const [])
            if (pause is List && pause.length >= 3) (start: _int(pause[0]), end: _int(pause[1]), question: _str(pause[2])),
        ],
        words: [
          for (final word in json['words'] as List? ?? const [])
            if (word is List && word.length >= 3) VisualWord(_str(word[0]), _int(word[1]), _int(word[2])),
        ],
      );
}

class VisualVideoPart {
  final String title;
  final int start;
  final int end;
  final int durationMs;
  const VisualVideoPart({required this.title, required this.start, required this.end, required this.durationMs});

  factory VisualVideoPart.fromJson(Map<String, dynamic> json) => VisualVideoPart(
        title: _str(json['title']), start: _int(json['start']), end: _int(json['end']), durationMs: _int(json['durationMs']),
      );
}

class VisualVideo {
  final String id;
  final String title;
  final String subtitle;
  final int lastScene;
  final List<VisualScene> scenes;
  final List<VisualVideoPart> parts;

  const VisualVideo({required this.id, required this.title, required this.subtitle, required this.lastScene, required this.scenes, this.parts = const []});

  int get durationMs => scenes.fold(0, (total, scene) => total + scene.durationMs);

  factory VisualVideo.fromJson(Map<String, dynamic> json) {
    final scenes = [for (final scene in json['scenes'] as List? ?? const []) if (scene is Map) VisualScene.fromJson(Map<String, dynamic>.from(scene))];
    final parts = [for (final part in json['parts'] as List? ?? const []) VisualVideoPart.fromJson(Map<String, dynamic>.from(part as Map))];
    var next = 0;
    for (final part in parts) {
      if (part.start != next || part.end <= part.start || part.end > scenes.length || part.durationMs <= 0 || part.durationMs >= 3600000) {
        throw const FormatException('This Unit has invalid video parts.');
      }
      next = part.end;
    }
    if (parts.isNotEmpty && next != scenes.length) throw const FormatException('This Unit has incomplete video parts.');
    return VisualVideo(id: _str(json['id']), title: _str(json['title']), subtitle: _str(json['subtitle']),
        lastScene: _int(json['lastScene']), scenes: scenes, parts: parts);
  }

  VisualVideo forPart(VisualVideoPart part) => VisualVideo(
        id: id, title: title, subtitle: subtitle, scenes: scenes.sublist(part.start, part.end),
        lastScene: lastScene >= part.start && lastScene < part.end ? lastScene - part.start : 0,
      );
}

String formatVisualDuration(int ms) {
  final seconds = (ms ~/ 1000).clamp(0, 1 << 30);
  final minutes = seconds ~/ 60;
  final prefix = minutes < 60 ? '$minutes' : '${minutes ~/ 60}:${(minutes % 60).toString().padLeft(2, '0')}';
  return '$prefix:${(seconds % 60).toString().padLeft(2, '0')}';
}

/// Mastery Path exam questions shown under the scene that teaches their concept
/// (`GET /chat/visual-lessons/:lessonId/questions`). Scenes count from the start
/// of the whole video, not the part.
class VisualQuestionGroup {
  final int scene;
  final String concept;
  final List<QuestionBankItem> items;
  const VisualQuestionGroup({required this.scene, required this.concept, required this.items});
}

class VisualQuestions {
  final List<VisualQuestionGroup> groups;
  final String message;
  final bool preparing;
  const VisualQuestions({this.groups = const [], this.message = '', this.preparing = false});

  factory VisualQuestions.fromJson(Map<String, dynamic> json) {
    final groups = <VisualQuestionGroup>[];
    for (final raw in json['groups'] as List? ?? const []) {
      if (raw is! Map) continue;
      final items = [
        for (final item in raw['items'] as List? ?? const []) ?QuestionBankItem.tryParse(item),
      ];
      final scene = raw['scene'];
      if (items.isEmpty || scene is! num || scene < 0) continue;
      groups.add(VisualQuestionGroup(scene: scene.round(), concept: _str(raw['concept']).trim(), items: List.unmodifiable(items)));
    }
    return VisualQuestions(groups: List.unmodifiable(groups), message: _str(json['message']).trim(), preparing: json['preparing'] == true);
  }

  /// The groups inside scenes [start, end), renumbered from that part's first scene.
  List<VisualQuestionGroup> forPart(int start, int end) => [
        for (final group in groups)
          if (group.scene >= start && group.scene < end)
            VisualQuestionGroup(scene: group.scene - start, concept: group.concept, items: group.items),
      ];
}
