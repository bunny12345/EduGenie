import 'dart:async';
import 'dart:math' as math;

import 'package:flutter/material.dart';

const _steps = [
  'A and B are on the circle. O is the centre, and P is on the other arc.',
  'The highlighted arc AB is subtended by the angle at the centre.',
  'The angle APB at the circumference subtends the same highlighted arc.',
  'The angle at the circumference is half the angle at the centre.',
];

@visibleForTesting
({Offset a, Offset b, Offset p}) circleAngleGeometry(int angle) {
  const o = Offset(160, 140);
  const r = 90.0;
  final half = angle * math.pi / 360;
  return (
    a: o + Offset(r * math.sin(half), r * math.cos(half)),
    b: o + Offset(-r * math.sin(half), r * math.cos(half)),
    p: const Offset(160, 50),
  );
}

class CircleAnglePilot extends StatefulWidget {
  const CircleAnglePilot({super.key, required this.centralAngle});

  final Object? centralAngle;

  @override
  State<CircleAnglePilot> createState() => _CircleAnglePilotState();
}

class _CircleAnglePilotState extends State<CircleAnglePilot> {
  Timer? _timer;
  int _step = 0;
  bool _playing = false;

  bool get _valid => widget.centralAngle is int &&
      (widget.centralAngle as int) >= 40 && (widget.centralAngle as int) <= 320 &&
      (widget.centralAngle as int) % 10 == 0;

  @override
  void didUpdateWidget(CircleAnglePilot oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (oldWidget.centralAngle != widget.centralAngle) {
      _timer?.cancel();
      _playing = false;
      _step = 0;
    }
  }

  void _pause() {
    _timer?.cancel();
    _playing = false;
  }

  void _play() {
    if (_playing) {
      setState(_pause);
      return;
    }
    setState(() {
      if (_step == _steps.length - 1) _step = 0;
      _playing = true;
    });
    _timer = Timer.periodic(const Duration(milliseconds: 2500), (timer) {
      if (!mounted) {
        timer.cancel();
        return;
      }
      setState(() {
        if (_step < _steps.length - 1) _step++;
        if (_step == _steps.length - 1) _pause();
      });
    });
  }

  @override
  void dispose() {
    _timer?.cancel();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    if (!_valid) return const SizedBox.shrink();
    final angle = widget.centralAngle as int;
    return Container(
      padding: const EdgeInsets.all(14),
      decoration: BoxDecoration(color: const Color(0xff1d2c70), borderRadius: BorderRadius.circular(14)),
      child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
        const Text('Circle angles: an interactive example', style: TextStyle(color: Color(0xffc7bfff), fontWeight: FontWeight.bold)),
        const SizedBox(height: 8),
        const Text('This is a new example, not a copy of the question’s diagram.'),
        const SizedBox(height: 8),
        Semantics(
          image: true,
          label: 'Circle with centre O, points A and B on the highlighted arc, and point P on the other arc. Central angle $angle degrees.',
          child: SizedBox(height: 250, child: CustomPaint(painter: _CirclePainter(angle, _step))),
        ),
        Semantics(liveRegion: true, child: Text('Step ${_step + 1} of ${_steps.length}: ${_steps[_step]}')),
        if (_step >= 1) Padding(
          padding: const EdgeInsets.only(top: 8),
          child: Text('Centre ∠AOB = $angle°${_step >= 2 ? ' · Circumference ∠APB = ${angle ~/ 2}°' : ''}'),
        ),
        if (_step == 3) Padding(
          padding: const EdgeInsets.only(top: 8),
          child: Text('$angle° ÷ 2 = ${angle ~/ 2}°', style: const TextStyle(fontWeight: FontWeight.bold)),
        ),
        const SizedBox(height: 8),
        Wrap(spacing: 8, runSpacing: 4, children: [
          OutlinedButton(onPressed: _play, child: Text(_playing ? 'Pause' : _step == _steps.length - 1 ? 'Replay' : 'Play')),
          OutlinedButton(onPressed: _step == 0 ? null : () => setState(() { _pause(); _step--; }), child: const Text('Previous step')),
          OutlinedButton(onPressed: _step == _steps.length - 1 ? null : () => setState(() { _pause(); _step++; }), child: const Text('Next step')),
        ]),
      ]),
    );
  }
}

class _CirclePainter extends CustomPainter {
  const _CirclePainter(this.angle, this.step);
  final int angle;
  final int step;

  @override
  void paint(Canvas canvas, Size size) {
    final scale = math.min(size.width / 320, size.height / 250);
    canvas.save();
    canvas.translate((size.width - 320 * scale) / 2, (size.height - 250 * scale) / 2);
    canvas.scale(scale);
    const o = Offset(160, 140);
    const r = 90.0;
    final half = angle * math.pi / 360;
    final geometry = circleAngleGeometry(angle);
    final a = geometry.a;
    final b = geometry.b;
    final p = geometry.p;
    final outline = Paint()..color = const Color(0xffddd8ff)..style = PaintingStyle.stroke..strokeWidth = 2;
    final central = Paint()..color = const Color(0xffffca78)..style = PaintingStyle.stroke..strokeWidth = 2;
    final inscribed = Paint()..color = const Color(0xff83e5ba)..style = PaintingStyle.stroke..strokeWidth = 2;
    canvas.drawCircle(o, r, outline);
    if (step >= 1) {
      canvas.drawArc(Rect.fromCircle(center: o, radius: r), math.pi / 2 - half, 2 * half, false,
        Paint()..color = const Color(0xffffca78)..style = PaintingStyle.stroke..strokeWidth = 5);
      canvas.drawLine(o, a, central);
      canvas.drawLine(o, b, central);
      canvas.drawArc(Rect.fromCircle(center: o, radius: 24), math.pi / 2 - half, 2 * half, true,
        Paint()..color = const Color(0x59ffca78));
    }
    if (step >= 2) {
      canvas.drawLine(p, a, inscribed);
      canvas.drawLine(p, b, inscribed);
      final start = math.atan2(a.dy - p.dy, a.dx - p.dx);
      final end = math.atan2(b.dy - p.dy, b.dx - p.dx);
      canvas.drawArc(Rect.fromCircle(center: p, radius: 24), start, end - start, true,
        Paint()..color = const Color(0x8c83e5ba));
    }
    void point(String label, Offset at, Offset delta) {
      canvas.drawCircle(at, 3, Paint()..color = Colors.white);
      final text = TextPainter(text: TextSpan(text: label, style: const TextStyle(color: Colors.white, fontSize: 14)),
        textDirection: TextDirection.ltr)..layout();
      text.paint(canvas, at + delta);
    }
    point('A', a, const Offset(10, -7));
    point('B', b, const Offset(-17, -7));
    point('P', p, const Offset(-4, -23));
    point('O', o, const Offset(7, -18));
    canvas.restore();
  }

  @override
  bool shouldRepaint(_CirclePainter oldDelegate) => oldDelegate.angle != angle || oldDelegate.step != step;
}
