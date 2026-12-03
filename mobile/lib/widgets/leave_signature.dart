import 'package:flutter/material.dart';

List<List<Offset>> parseLeaveSignature(Object? value) {
  final strokes = value as List;
  return [
    for (final stroke in strokes)
      [
        for (final point in stroke as List)
          Offset(((point as Map)['x'] as num).toDouble(), (point['y'] as num).toDouble()),
      ],
  ];
}

class LeaveSignature extends StatelessWidget {
  final List<List<Offset>> strokes;
  final double height;
  const LeaveSignature({super.key, required this.strokes, this.height = 75});

  @override
  Widget build(BuildContext context) => Semantics(
    label: 'Drawn signature, not independently verified',
    child: Container(
      height: height,
      width: double.infinity,
      decoration: BoxDecoration(color: Colors.white, borderRadius: BorderRadius.circular(10)),
      child: CustomPaint(painter: _SignaturePainter(strokes)),
    ),
  );
}

class _SignaturePainter extends CustomPainter {
  final List<List<Offset>> strokes;
  _SignaturePainter(this.strokes);

  @override
  void paint(Canvas canvas, Size size) {
    final paint = Paint()..color = const Color(0xFF282044)
      ..strokeWidth = 2.5..strokeCap = StrokeCap.round..strokeJoin = StrokeJoin.round
      ..style = PaintingStyle.stroke;
    for (final stroke in strokes) {
      if (stroke.isEmpty) continue;
      final path = Path()..moveTo(stroke.first.dx * size.width, stroke.first.dy * size.height);
      for (final point in stroke.skip(1)) {
        path.lineTo(point.dx * size.width, point.dy * size.height);
      }
      canvas.drawPath(path, paint);
    }
  }

  @override
  bool shouldRepaint(covariant _SignaturePainter oldDelegate) => oldDelegate.strokes != strokes;
}
