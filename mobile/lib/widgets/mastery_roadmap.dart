import 'package:flutter/material.dart';

enum MasteryLandmark { house, checkpoint, orchard }

typedef MasteryStop = ({
  String title,
  String caption,
  MasteryLandmark landmark,
  bool complete,
  bool enabled,
});

class MasteryRoadmap extends StatefulWidget {
  const MasteryRoadmap({
    super.key,
    required this.stops,
    required this.current,
    required this.selected,
    required this.done,
    required this.concepts,
    required this.onSelect,
  });

  final List<MasteryStop> stops;
  final int current, selected, done, concepts;
  final ValueChanged<int> onSelect;

  @override
  State<MasteryRoadmap> createState() => _MasteryRoadmapState();
}

class _MasteryRoadmapState extends State<MasteryRoadmap> {
  static const _width = 134.0;
  final _trail = ScrollController();

  @override
  void initState() {
    super.initState();
    _centerCurrent();
  }

  @override
  void didUpdateWidget(MasteryRoadmap oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (oldWidget.current != widget.current ||
        oldWidget.stops.length != widget.stops.length) {
      _centerCurrent();
    }
  }

  void _centerCurrent() {
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (!mounted || !_trail.hasClients) return;
      final center =
          widget.current * _width +
          _width / 2 -
          _trail.position.viewportDimension / 2;
      _trail.jumpTo(center.clamp(0.0, _trail.position.maxScrollExtent));
    });
  }

  void _move(int direction) {
    if (!_trail.hasClients) return;
    final next =
        _trail.offset + direction * _trail.position.viewportDimension * .8;
    final offset = next.clamp(0.0, _trail.position.maxScrollExtent);
    if (MediaQuery.disableAnimationsOf(context)) {
      _trail.jumpTo(offset);
    } else {
      _trail.animateTo(
        offset,
        duration: const Duration(milliseconds: 220),
        curve: Curves.easeOut,
      );
    }
  }

  @override
  void dispose() {
    _trail.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) => Container(
    margin: const EdgeInsets.only(bottom: 12),
    padding: const EdgeInsets.fromLTRB(12, 14, 12, 12),
    decoration: BoxDecoration(
      gradient: const LinearGradient(
        colors: [Color(0xff213961), Color(0xff152a43)],
      ),
      border: Border.all(color: const Color(0xff435a89)),
      borderRadius: BorderRadius.circular(20),
    ),
    child: Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        const Text(
          'CONCEPT TRAIL',
          style: TextStyle(
            color: Color(0xff97e9c7),
            fontSize: 11,
            fontWeight: FontWeight.bold,
            letterSpacing: 1,
          ),
        ),
        const Text(
          'Your Unit roadmap',
          style: TextStyle(fontSize: 20, fontWeight: FontWeight.w800),
        ),
        Row(
          children: [
            Expanded(
              child: Text(
                '${widget.done} of ${widget.concepts} houses complete',
                style: const TextStyle(color: Colors.white70, fontSize: 12),
              ),
            ),
            IconButton(
              onPressed: () => _move(-1),
              tooltip: 'Show earlier stops',
              color: Colors.white,
              icon: const Icon(Icons.chevron_left),
            ),
            IconButton(
              onPressed: () => _move(1),
              tooltip: 'Show later stops',
              color: Colors.white,
              icon: const Icon(Icons.chevron_right),
            ),
          ],
        ),
        Scrollbar(
          controller: _trail,
          child: SingleChildScrollView(
            controller: _trail,
            scrollDirection: Axis.horizontal,
            padding: const EdgeInsets.only(bottom: 8),
            child: Row(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                for (final (index, stop) in widget.stops.indexed)
                  SizedBox(
                    width: _width,
                    child: Semantics(
                      selected: index == widget.selected,
                      child: InkWell(
                        borderRadius: BorderRadius.circular(12),
                        onTap: stop.enabled
                            ? () => widget.onSelect(index)
                            : null,
                        child: Column(
                          children: [
                            MasteryRoadArtwork(
                              landmark: stop.landmark,
                              variant: index,
                              muted: !stop.enabled && !stop.complete,
                              fruit:
                                  stop.landmark == MasteryLandmark.orchard &&
                                  stop.complete,
                            ),
                            Stack(
                              alignment: Alignment.center,
                              children: [
                                Positioned.fill(
                                  child: Padding(
                                    padding: EdgeInsets.only(
                                      left: index == 0 ? _width / 2 : 0,
                                      right: index == widget.stops.length - 1
                                          ? _width / 2
                                          : 0,
                                    ),
                                    child: const CustomPaint(
                                      painter: _RoadPainter(),
                                    ),
                                  ),
                                ),
                                Container(
                                  width: 23,
                                  height: 23,
                                  decoration: BoxDecoration(
                                    shape: BoxShape.circle,
                                    color: stop.complete
                                        ? const Color(0xffa9ead0)
                                        : index == widget.current
                                        ? const Color(0xffffd58b)
                                        : const Color(0xff233952),
                                  ),
                                  child: Icon(
                                    stop.complete
                                        ? Icons.check
                                        : index == widget.current
                                        ? Icons.circle
                                        : Icons.lock_outline,
                                    size: 12,
                                    color:
                                        stop.complete || index == widget.current
                                        ? const Color(0xff17324a)
                                        : Colors.white70,
                                  ),
                                ),
                              ],
                            ),
                            Container(
                              width: double.infinity,
                              margin: const EdgeInsets.fromLTRB(3, 5, 3, 0),
                              padding: const EdgeInsets.symmetric(
                                horizontal: 6,
                                vertical: 8,
                              ),
                              decoration: BoxDecoration(
                                color: index == widget.selected
                                    ? const Color(0xff304e78)
                                    : const Color(0xff192c48),
                                border: Border.all(
                                  color: index == widget.selected
                                      ? const Color(0xffa6c9ff)
                                      : const Color(0xff496486),
                                ),
                                borderRadius: BorderRadius.circular(12),
                              ),
                              child: Column(
                                children: [
                                  Text(
                                    stop.caption,
                                    textAlign: TextAlign.center,
                                    style: const TextStyle(
                                      color: Colors.white70,
                                      fontSize: 11,
                                    ),
                                  ),
                                  Text(
                                    stop.title,
                                    textAlign: TextAlign.center,
                                    style: const TextStyle(
                                      color: Colors.white,
                                      fontSize: 13,
                                      fontWeight: FontWeight.bold,
                                    ),
                                  ),
                                  Text(
                                    stop.complete
                                        ? (stop.landmark ==
                                                  MasteryLandmark.orchard
                                              ? 'Credit earned'
                                              : 'Complete')
                                        : index == widget.current
                                        ? 'Current stop'
                                        : 'Locked',
                                    style: TextStyle(
                                      color: index == widget.current
                                          ? const Color(0xffffd58b)
                                          : Colors.white70,
                                      fontSize: 11,
                                    ),
                                  ),
                                ],
                              ),
                            ),
                          ],
                        ),
                      ),
                    ),
                  ),
              ],
            ),
          ),
        ),
      ],
    ),
  );
}

class _RoadPainter extends CustomPainter {
  const _RoadPainter();

  @override
  void paint(Canvas canvas, Size size) {
    final middle = size.height / 2;
    canvas.drawRect(
      Rect.fromLTWH(0, middle - 9, size.width, 18),
      Paint()..color = const Color(0xff586f8a),
    );
    final dash = Paint()
      ..color = const Color(0xffbdcbe4)
      ..strokeWidth = 1.5;
    for (var x = 0.0; x < size.width; x += 14) {
      canvas.drawLine(
        Offset(x, middle),
        Offset((x + 7).clamp(0.0, size.width), middle),
        dash,
      );
    }
  }

  @override
  bool shouldRepaint(_RoadPainter oldDelegate) => false;
}

class MasteryRoadArtwork extends StatelessWidget {
  const MasteryRoadArtwork({
    super.key,
    required this.landmark,
    this.fruit = false,
    this.variant = 0,
    this.muted = false,
    this.large = false,
  });
  final MasteryLandmark landmark;
  final bool fruit, muted, large;
  final int variant;

  @override
  Widget build(BuildContext context) => Opacity(
    opacity: muted ? .55 : 1,
    child: CustomPaint(
      size: large ? const Size(132, 96) : const Size(88, 64),
      painter: _LandmarkPainter(landmark, fruit, variant % 3),
    ),
  );
}

class _LandmarkPainter extends CustomPainter {
  const _LandmarkPainter(this.landmark, this.fruit, this.variant);
  final MasteryLandmark landmark;
  final bool fruit;
  final int variant;

  @override
  void paint(Canvas canvas, Size size) {
    canvas.save();
    canvas.scale(size.width / 88, size.height / 64);
    final ink = Paint();
    void shape(Path path, Color color) =>
        canvas.drawPath(path, ink..color = color);
    void rect(double x, double y, double w, double h, Color color) =>
        canvas.drawRRect(
          RRect.fromRectAndRadius(
            Rect.fromLTWH(x, y, w, h),
            const Radius.circular(2),
          ),
          ink..color = color,
        );
    void dot(double x, double y, double r, Color color) =>
        canvas.drawCircle(Offset(x, y), r, ink..color = color);
    const cream = Color(0xffffe9a0);
    canvas.drawOval(
      const Rect.fromLTWH(10, 54, 68, 8),
      ink..color = const Color(0xff142440),
    );
    switch (landmark) {
      case MasteryLandmark.house:
        final roof = [
          const Color(0xff9c89ee),
          const Color(0xff62c5af),
          const Color(0xffe59a76),
        ][variant];
        final wall = [
          const Color(0xffbbbdfd),
          const Color(0xffafe6d8),
          const Color(0xffffcfaa),
        ][variant];
        rect(58, 13, 8, 20, roof);
        rect(21, 28, 46, 28, wall);
        shape(
          Path()
            ..moveTo(15, 32)
            ..lineTo(43, 7)
            ..lineTo(73, 32)
            ..close(),
          roof,
        );
        dot(43, 23, 4, cream);
        rect(38, 40, 12, 16, const Color(0xff354367));
        dot(47, 49, 1, cream);
        rect(26, 38, 8, 8, cream);
        rect(54, 38, 8, 8, cream);
        dot(16, 54, 4, const Color(0xff72d4ad));
        dot(70, 54, 4, const Color(0xff72d4ad));
      case MasteryLandmark.checkpoint:
        rect(25, 51, 37, 6, const Color(0xffb9adea));
        rect(33, 12, 4, 42, const Color(0xffd3dffa));
        dot(35, 11, 3, cream);
        shape(
          Path()
            ..moveTo(37, 16)
            ..quadraticBezierTo(55, 10, 70, 17)
            ..lineTo(64, 24)
            ..lineTo(70, 33)
            ..quadraticBezierTo(54, 26, 37, 33)
            ..close(),
          const Color(0xffa895f2),
        );
        dot(52, 23, 3, cream);
      case MasteryLandmark.orchard:
        rect(39, 27, 10, 31, const Color(0xffbd8262));
        const leaf = Color(0xff318f75);
        dot(28, 34, 14, leaf);
        dot(44, 31, 19, leaf);
        dot(61, 32, 14, leaf);
        dot(43, 23, 15, const Color(0xff58b996));
        if (fruit) {
          for (final (x, y) in const [
            (27.0, 34.0),
            (44.0, 19.0),
            (61.0, 29.0),
            (40.0, 39.0),
            (54.0, 40.0),
          ]) {
            dot(x, y, 3.6, const Color(0xffffc465));
            dot(x + 1.5, y - 3, 1.5, const Color(0xffd6ffab));
          }
        }
    }
    canvas.restore();
  }

  @override
  bool shouldRepaint(_LandmarkPainter oldDelegate) =>
      oldDelegate.landmark != landmark ||
      oldDelegate.fruit != fruit ||
      oldDelegate.variant != variant;
}
