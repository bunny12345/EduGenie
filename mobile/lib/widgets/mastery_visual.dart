import 'dart:convert';
import 'dart:math' as math;

import 'package:flutter/material.dart';

import '../utils/mastery_formula.dart';

const _accent = Color(0xffc7bfff);
const _success = Color(0xff83e5ba);
const _card = Color(0xff17245b);
const _panel = Color(0xff1d2c70);
const _track = Color(0xff313d76);

String _withUnit(String value, String? unit) => unit == null ? value : '$value $unit';

double? _number(Object? value) => value is num && value.isFinite ? value.toDouble() : null;
String? _text(Object? value) => value is String && value.trim().isNotEmpty ? value.trim() : null;

/// Interactive extra for a Mastery Path concept: either a formula explorer
/// with sliders or a tap-to-explore diagram. An unreadable visual renders
/// nothing so it can never block the lesson.
class MasteryVisualView extends StatelessWidget {
  const MasteryVisualView({super.key, required this.visual});

  final Map<String, dynamic> visual;

  @override
  Widget build(BuildContext context) {
    final body = switch (visual['type']) {
      'formula' => _FormulaExplorer(visual: visual),
      'explore' => _ExploreVisual(visual: visual),
      _ => null,
    };
    if (body == null) return const SizedBox.shrink();
    return DefaultTextStyle.merge(style: const TextStyle(color: Colors.white), child: body);
  }
}

class _Caption extends StatelessWidget {
  const _Caption(this.text);
  final String text;

  @override
  Widget build(BuildContext context) => Text(text,
    style: const TextStyle(color: _accent, fontSize: 11, fontWeight: FontWeight.bold, letterSpacing: 1));
}

BoxDecoration _panelDecoration() => BoxDecoration(color: _panel, borderRadius: BorderRadius.circular(14));

// ---------------------------------------------------------------- formula

class _Variable {
  const _Variable(this.name, this.label, this.min, this.max, this.step, this.value, this.unit);
  final String name;
  final String label;
  final double min;
  final double max;
  final double step;
  final double value;
  final String? unit;
}

class _FormulaSpec {
  const _FormulaSpec({
    required this.title, required this.display, required this.result, required this.unit,
    required this.expression, required this.node, required this.variables, required this.view,
    required this.xVar, required this.scaleMin, required this.scaleMax,
  });

  final String title;
  final String display;
  final String result;
  final String? unit;
  final String expression;
  final FormulaNode node;
  final List<_Variable> variables;
  final String view;
  final _Variable xVar;
  final double? scaleMin;
  final double? scaleMax;

  static _FormulaSpec? tryParse(Map<String, dynamic> raw) {
    final title = _text(raw['title']);
    final display = _text(raw['display']);
    final result = _text(raw['result']);
    final expression = _text(raw['expression']);
    final rawVariables = raw['variables'];
    if (title == null || display == null || result == null || expression == null || rawVariables is! List) return null;
    final variables = <_Variable>[];
    for (final item in rawVariables) {
      if (item is! Map) return null;
      final name = _text(item['name']);
      final label = _text(item['label']);
      final min = _number(item['min']);
      final max = _number(item['max']);
      final step = _number(item['step']);
      final value = _number(item['value']);
      if (name == null || label == null || min == null || max == null || step == null || value == null ||
          min >= max || step <= 0 || variables.any((v) => v.name == name)) {
        return null;
      }
      variables.add(_Variable(name, label, min, max, step, value.clamp(min, max).toDouble(), _text(item['unit'])));
    }
    if (variables.isEmpty) return null;
    final FormulaNode node;
    try {
      node = parseFormula(expression, variables.map((v) => v.name));
    } on FormulaException {
      return null;
    }
    final xVar = variables.firstWhere((v) => v.name == raw['xVar'], orElse: () => variables.first);
    final scaleMin = _number(raw['scaleMin']);
    final scaleMax = _number(raw['scaleMax']);
    final view = switch (raw['view']) {
      'line' when scaleMin != null && scaleMax != null && scaleMin < scaleMax => 'line',
      'dots' => 'dots',
      _ => 'graph',
    };
    return _FormulaSpec(
      title: title, display: display, result: result, unit: _text(raw['unit']), expression: expression,
      node: node, variables: variables, view: view, xVar: xVar, scaleMin: scaleMin, scaleMax: scaleMax,
    );
  }
}

/// Evenly spaced samples of the expression over [min]..[max] for [xVar]; other
/// variables keep their current [values]. Undefined results are NaN.
List<Offset> sampleGraph(FormulaNode node, Map<String, double> values, String xVar, double min, double max, {int samples = 48}) {
  final scratch = {...values};
  return [
    for (var i = 0; i < samples; i++)
      () {
        final x = min + (max - min) * i / (samples - 1);
        scratch[xVar] = x;
        final y = evaluate(node, scratch);
        return Offset(x, y.isFinite ? y : double.nan);
      }(),
  ];
}

/// Discrete samples at min + k * step, thinned with a stride to at most [maxDots].
List<Offset> sampleDots(FormulaNode node, Map<String, double> values, String xVar, double min, double max, double step, {int maxDots = 40}) {
  final count = ((max - min) / step + 1e-9).floor() + 1;
  final stride = math.max(1, (count / maxDots).ceil());
  final scratch = {...values};
  return [
    for (var k = 0; k < count; k += stride)
      () {
        final x = min + k * step;
        scratch[xVar] = x;
        final y = evaluate(node, scratch);
        return Offset(x, y.isFinite ? y : double.nan);
      }(),
  ];
}

/// Y bounds for [ys]: 8% padding, or +/-1 around a flat series.
({double min, double max}) paddedRange(Iterable<double> ys) {
  final finite = ys.where((y) => y.isFinite);
  if (finite.isEmpty) return (min: -1, max: 1);
  final low = finite.reduce(math.min);
  final high = finite.reduce(math.max);
  if (high - low < 1e-12) return (min: low - 1, max: high + 1);
  final pad = (high - low) * 0.08;
  return (min: low - pad, max: high + pad);
}

/// Roughly ten 1/2/5 x 10^n ticks across [min]..[max].
List<double> numberLineTicks(double min, double max) {
  final rough = (max - min) / 10;
  final power = math.pow(10, (math.log(rough == 0 ? 1 : rough) / math.ln10).floor()).toDouble();
  final unit = rough / power;
  final step = (unit <= 1 ? 1 : unit <= 2 ? 2 : unit <= 5 ? 5 : 10) * power;
  final ticks = <double>[];
  for (var k = (min / step).ceil(); k * step <= max + step * 1e-9; k++) {
    ticks.add(double.parse((k * step).toStringAsFixed(10)));
  }
  return ticks;
}

class _FormulaExplorer extends StatefulWidget {
  const _FormulaExplorer({required this.visual});
  final Map<String, dynamic> visual;

  @override
  State<_FormulaExplorer> createState() => _FormulaExplorerState();
}

class _FormulaExplorerState extends State<_FormulaExplorer> {
  _FormulaSpec? _spec;
  Map<String, double> _values = {};

  @override
  void initState() {
    super.initState();
    _load();
  }

  @override
  void didUpdateWidget(_FormulaExplorer oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (!identical(oldWidget.visual, widget.visual) && jsonEncode(oldWidget.visual) != jsonEncode(widget.visual)) _load();
  }

  void _load() {
    _spec = _FormulaSpec.tryParse(widget.visual);
    _values = {for (final v in _spec?.variables ?? const <_Variable>[]) v.name: v.value};
  }

  double _snap(_Variable v, double raw) {
    final snapped = v.min + ((raw - v.min) / v.step).round() * v.step;
    return double.parse(snapped.clamp(v.min, v.max).toStringAsFixed(10));
  }

  String _spoken(String text) => text.replaceAll('×', 'times').replaceAll('÷', 'divided by').replaceAll('−', 'minus');

  @override
  Widget build(BuildContext context) {
    final spec = _spec;
    if (spec == null) return const SizedBox.shrink();
    final value = evaluate(spec.node, _values);
    final line = '${spec.result} = ${substituteExpression(spec.expression, _values)} = '
        '${value.isFinite ? _withUnit(formatNumber(value), spec.unit) : '—'}';
    return Container(
      padding: const EdgeInsets.all(14),
      decoration: _panelDecoration(),
      child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
        const _Caption('TRY IT · move the sliders'),
        const SizedBox(height: 6),
        Text(spec.title, style: const TextStyle(fontWeight: FontWeight.bold, fontSize: 16)),
        const SizedBox(height: 6),
        Text(spec.display, style: const TextStyle(fontSize: 24, fontWeight: FontWeight.w800, height: 1.25)),
        const SizedBox(height: 10),
        Semantics(
          liveRegion: true, container: true, label: _spoken(line), excludeSemantics: true,
          child: Container(
            padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 10),
            decoration: BoxDecoration(color: _card, borderRadius: BorderRadius.circular(10)),
            child: Text(line, style: const TextStyle(color: _success, fontSize: 16, fontWeight: FontWeight.bold)),
          ),
        ),
        const SizedBox(height: 8),
        for (final v in spec.variables) _slider(v),
        const SizedBox(height: 4),
        _view(spec, value),
      ]),
    );
  }

  Widget _slider(_Variable v) {
    final current = _values[v.name]!;
    final shown = _withUnit(formatNumber(current), v.unit);
    return Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
      Row(children: [
        Expanded(child: Text(v.label, style: const TextStyle(fontSize: 14))),
        Text(shown, style: const TextStyle(fontWeight: FontWeight.bold, fontSize: 14)),
      ]),
      Semantics(
        label: v.label,
        child: SliderTheme(
          data: SliderTheme.of(context).copyWith(
            activeTrackColor: _accent, inactiveTrackColor: _track, thumbColor: _accent,
            overlayColor: _accent.withValues(alpha: .18), trackHeight: 6,
          ),
          child: Slider(
            value: current, min: v.min, max: v.max,
            divisions: ((v.max - v.min) / v.step).round().clamp(1, 1000),
            semanticFormatterCallback: (x) => _withUnit(formatNumber(_snap(v, x)), v.unit),
            onChanged: (x) => setState(() => _values = {..._values, v.name: _snap(v, x)}),
          ),
        ),
      ),
    ]);
  }

  Widget _view(_FormulaSpec spec, double result) {
    final x = _values[spec.xVar.name]!;
    final CustomPainter painter;
    final double height;
    final String label;
    switch (spec.view) {
      case 'line':
        height = 84;
        painter = _NumberLinePainter(spec.scaleMin!, spec.scaleMax!, result);
        label = 'Number line from ${formatNumber(spec.scaleMin!)} to ${formatNumber(spec.scaleMax!)}. '
            '${spec.result} is ${formatNumber(result)}.';
      case 'dots':
        height = 150;
        final points = sampleDots(spec.node, _values, spec.xVar.name, spec.xVar.min, spec.xVar.max, spec.xVar.step);
        final finite = points.where((p) => p.dy.isFinite);
        final nearest = finite.isEmpty ? null : finite.reduce((a, b) => (a.dx - x).abs() <= (b.dx - x).abs() ? a : b);
        painter = _PlotPainter(points, nearest, spec.xVar.min, spec.xVar.max, dots: true);
        label = 'Dot plot of ${spec.result} for different ${spec.xVar.label}. '
            'At ${formatNumber(x)} it is ${formatNumber(result)}.';
      default:
        height = 150;
        final points = sampleGraph(spec.node, _values, spec.xVar.name, spec.xVar.min, spec.xVar.max);
        painter = _PlotPainter(points, result.isFinite ? Offset(x, result) : null, spec.xVar.min, spec.xVar.max, dots: false);
        label = 'Graph of ${spec.result} against ${spec.xVar.label}. '
            'At ${formatNumber(x)} it is ${formatNumber(result)}.';
    }
    return Semantics(
      label: _spoken(label), image: true, excludeSemantics: true,
      child: SizedBox(height: height, child: CustomPaint(painter: painter, size: Size.infinite)),
    );
  }
}

void _paintLabel(Canvas canvas, String text, Offset anchor, {bool rightAligned = false, bool centered = false, double? maxX}) {
  final painter = TextPainter(
    text: TextSpan(text: text, style: const TextStyle(color: Colors.white70, fontSize: 10)),
    textDirection: TextDirection.ltr,
  )..layout();
  var dx = centered ? anchor.dx - painter.width / 2 : rightAligned ? anchor.dx - painter.width : anchor.dx;
  if (maxX != null) dx = math.min(dx, maxX - painter.width);
  painter.paint(canvas, Offset(math.max(0, dx), anchor.dy));
}

class _PlotPainter extends CustomPainter {
  const _PlotPainter(this.points, this.marker, this.xMin, this.xMax, {required this.dots});

  final List<Offset> points;
  final Offset? marker;
  final double xMin;
  final double xMax;
  final bool dots;

  @override
  void paint(Canvas canvas, Size size) {
    final rect = Rect.fromLTRB(44, 8, size.width - 10, size.height - 22);
    if (rect.width <= 0 || rect.height <= 0) return;
    final range = paddedRange([...points.map((p) => p.dy), if (marker != null) marker!.dy]);
    Offset map(double x, double y) => Offset(
      rect.left + (x - xMin) / (xMax - xMin) * rect.width,
      rect.bottom - (y - range.min) / (range.max - range.min) * rect.height,
    );

    final grid = Paint()..color = Colors.white12..strokeWidth = 1;
    for (var i = 0; i <= 4; i++) {
      final dy = rect.top + rect.height * i / 4;
      final dx = rect.left + rect.width * i / 4;
      canvas.drawLine(Offset(rect.left, dy), Offset(rect.right, dy), grid);
      canvas.drawLine(Offset(dx, rect.top), Offset(dx, rect.bottom), grid);
    }
    final axis = Paint()..color = Colors.white54..strokeWidth = 1.5;
    final xAxisY = range.min <= 0 && range.max >= 0 ? map(xMin, 0).dy : rect.bottom;
    final yAxisX = xMin <= 0 && xMax >= 0 ? map(0, range.min).dx : rect.left;
    canvas.drawLine(Offset(rect.left, xAxisY), Offset(rect.right, xAxisY), axis);
    canvas.drawLine(Offset(yAxisX, rect.top), Offset(yAxisX, rect.bottom), axis);
    _paintLabel(canvas, formatNumber(xMin), Offset(rect.left, rect.bottom + 4));
    _paintLabel(canvas, formatNumber(xMax), Offset(rect.right, rect.bottom + 4), rightAligned: true);
    _paintLabel(canvas, formatNumber(range.max), Offset(rect.left - 4, rect.top), rightAligned: true);
    _paintLabel(canvas, formatNumber(range.min), Offset(rect.left - 4, rect.bottom - 12), rightAligned: true);

    if (dots) {
      for (final p in points.where((p) => p.dy.isFinite)) {
        canvas.drawCircle(map(p.dx, p.dy), 3.5, Paint()..color = _accent);
      }
    } else {
      final path = Path();
      var drawing = false;
      for (final p in points) {
        if (!p.dy.isFinite) {
          drawing = false;
          continue;
        }
        final at = map(p.dx, p.dy);
        drawing ? path.lineTo(at.dx, at.dy) : path.moveTo(at.dx, at.dy);
        drawing = true;
      }
      final stroke = Paint()..color = _accent..strokeWidth = 2.5..style = PaintingStyle.stroke..strokeJoin = StrokeJoin.round;
      canvas.drawPath(path, stroke);
    }

    final current = marker;
    if (current != null) {
      final at = map(current.dx, current.dy);
      canvas.drawLine(at, Offset(at.dx, rect.bottom), Paint()..color = _success.withValues(alpha: .5)..strokeWidth = 1);
      canvas.drawCircle(at, 7, Paint()..color = Colors.white);
      canvas.drawCircle(at, 5, Paint()..color = _success);
    }
  }

  @override
  bool shouldRepaint(_PlotPainter old) => true;
}

class _NumberLinePainter extends CustomPainter {
  const _NumberLinePainter(this.min, this.max, this.value);

  final double min;
  final double max;
  final double value;

  @override
  void paint(Canvas canvas, Size size) {
    const inset = 16.0;
    final left = inset;
    final right = size.width - inset;
    const y = 44.0;
    double at(double v) => left + (v - min) / (max - min) * (right - left);
    canvas.drawLine(Offset(left, y), Offset(right, y), Paint()..color = Colors.white54..strokeWidth = 2..strokeCap = StrokeCap.round);
    final tickPaint = Paint()..color = Colors.white54..strokeWidth = 1.5;
    var lastRight = -double.infinity;
    for (final tick in numberLineTicks(min, max)) {
      final dx = at(tick);
      canvas.drawLine(Offset(dx, y - 5), Offset(dx, y + 5), tickPaint);
      final label = formatNumber(tick);
      final width = label.length * 6.0;
      if (dx - width / 2 > lastRight + 4) {
        _paintLabel(canvas, label, Offset(dx, y + 10), centered: true, maxX: size.width);
        lastRight = dx + width / 2;
      }
    }
    if (!value.isFinite) return;
    final markerX = at(value.clamp(min, max).toDouble());
    canvas.drawLine(Offset(markerX, y), Offset(markerX, y - 14), Paint()..color = _success..strokeWidth = 2);
    canvas.drawCircle(Offset(markerX, y), 8, Paint()..color = Colors.white);
    canvas.drawCircle(Offset(markerX, y), 6, Paint()..color = _success);
    final label = TextPainter(
      text: TextSpan(text: formatNumber(value), style: const TextStyle(color: _success, fontSize: 13, fontWeight: FontWeight.bold)),
      textDirection: TextDirection.ltr,
    )..layout();
    label.paint(canvas, Offset((markerX - label.width / 2).clamp(0, math.max(0, size.width - label.width)).toDouble(), y - 34));
  }

  @override
  bool shouldRepaint(_NumberLinePainter old) => true;
}

// ---------------------------------------------------------------- explore

class _ExploreItem {
  const _ExploreItem(this.label, this.detail, this.tag);
  final String label;
  final String detail;
  final String? tag;
}

class _ExploreVisual extends StatefulWidget {
  const _ExploreVisual({required this.visual});
  final Map<String, dynamic> visual;

  @override
  State<_ExploreVisual> createState() => _ExploreVisualState();
}

class _ExploreVisualState extends State<_ExploreVisual> {
  int? _selected;

  List<_ExploreItem>? _items() {
    final raw = widget.visual['items'];
    if (raw is! List) return null;
    final items = <_ExploreItem>[];
    for (final item in raw) {
      if (item is! Map) return null;
      final label = _text(item['label']);
      final detail = _text(item['detail']);
      if (label == null || detail == null) return null;
      items.add(_ExploreItem(label, detail, _text(item['tag'])));
    }
    return items.isEmpty ? null : items;
  }

  @override
  Widget build(BuildContext context) {
    final items = _items();
    final title = _text(widget.visual['title']);
    if (items == null || title == null) return const SizedBox.shrink();
    final selected = _selected;
    final layout = widget.visual['layout'];
    Widget tile(int i) => _ExploreTile(
      item: items[i], selected: selected == i, showTag: layout == 'grid',
      onTap: () => setState(() => _selected = i),
    );
    final Widget body = switch (layout) {
      'timeline' => Column(children: [for (var i = 0; i < items.length; i++) _timelineRow(items, i, tile(i), selected == i)]),
      'grid' => LayoutBuilder(builder: (context, constraints) {
        final width = (constraints.maxWidth - 8) / 2;
        return Wrap(spacing: 8, runSpacing: 8, children: [
          for (var i = 0; i < items.length; i++) SizedBox(width: width, child: tile(i)),
        ]);
      }),
      _ => Wrap(spacing: 6, runSpacing: 8, crossAxisAlignment: WrapCrossAlignment.center, children: [
        for (var i = 0; i < items.length; i++) ...[
          tile(i),
          if (i < items.length - 1) const ExcludeSemantics(child: Icon(Icons.arrow_forward_rounded, size: 18, color: _accent)),
        ],
      ]),
    };
    return Container(
      padding: const EdgeInsets.all(14),
      decoration: _panelDecoration(),
      child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
        const _Caption('TAP TO EXPLORE'),
        const SizedBox(height: 6),
        Text(title, style: const TextStyle(fontWeight: FontWeight.bold, fontSize: 16)),
        const SizedBox(height: 10),
        body,
        const SizedBox(height: 10),
        Container(
          padding: const EdgeInsets.all(12),
          constraints: const BoxConstraints(minHeight: 44),
          decoration: BoxDecoration(
            color: _card, borderRadius: BorderRadius.circular(10),
            border: selected == null ? null : Border.all(color: _accent.withValues(alpha: .6)),
          ),
          child: Semantics(
            liveRegion: true,
            child: Text(
              selected == null ? 'Tap an item' : items[selected].detail,
              style: TextStyle(height: 1.4, color: selected == null ? Colors.white60 : Colors.white,
                fontStyle: selected == null ? FontStyle.italic : FontStyle.normal),
            ),
          ),
        ),
      ]),
    );
  }

  Widget _timelineRow(List<_ExploreItem> items, int i, Widget tile, bool selected) {
    const tagWidth = 60.0;
    final hasTags = items.any((item) => item.tag != null);
    final lineX = (hasTags ? tagWidth : 0.0) + 11;
    return Stack(children: [
      if (items.length > 1) Positioned(
        left: lineX, width: 2,
        top: i == 0 ? 22 : 0,
        height: i == items.length - 1 ? 22 : null,
        bottom: i == items.length - 1 ? null : 0,
        child: const ColoredBox(color: _track),
      ),
      Padding(
        padding: const EdgeInsets.symmetric(vertical: 4),
        child: Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
          if (hasTags) SizedBox(
            width: tagWidth,
            child: Padding(
              padding: const EdgeInsets.only(top: 13, right: 6),
              child: Text(items[i].tag ?? '', textAlign: TextAlign.right, maxLines: 2, overflow: TextOverflow.ellipsis,
                style: const TextStyle(color: _accent, fontSize: 12, fontWeight: FontWeight.bold)),
            ),
          ),
          SizedBox(width: 24, height: 44, child: Center(child: Container(
            width: 12, height: 12,
            decoration: BoxDecoration(shape: BoxShape.circle, color: selected ? _success : _accent),
          ))),
          Expanded(child: tile),
        ]),
      ),
    ]);
  }
}

class _ExploreTile extends StatelessWidget {
  const _ExploreTile({required this.item, required this.selected, required this.showTag, required this.onTap});

  final _ExploreItem item;
  final bool selected;
  final bool showTag;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final tag = showTag ? item.tag : null;
    return Semantics(
      button: true, selected: selected, excludeSemantics: true,
      label: tag == null ? item.label : '${item.label}, $tag',
      onTap: onTap,
      child: Material(
        color: selected ? _accent.withValues(alpha: .24) : _card,
        shape: RoundedRectangleBorder(
          borderRadius: BorderRadius.circular(12),
          side: BorderSide(color: selected ? _accent : Colors.white24, width: selected ? 1.5 : 1),
        ),
        child: InkWell(
          borderRadius: BorderRadius.circular(12),
          onTap: onTap,
          child: ConstrainedBox(
            constraints: const BoxConstraints(minHeight: 44),
            child: Padding(
              padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 10),
              child: Column(
                mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  if (tag != null) Text(tag, style: const TextStyle(color: _accent, fontSize: 11, fontWeight: FontWeight.bold)),
                  Text(item.label, style: const TextStyle(fontWeight: FontWeight.w600, fontSize: 14)),
                ],
              ),
            ),
          ),
        ),
      ),
    );
  }
}
