import 'dart:math' as math;
import 'dart:typed_data';
import 'dart:ui' as ui;

import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:mobile/utils/tutor_text.dart';
import 'package:mobile/utils/voice_envelope.dart';
import 'package:mobile/widgets/sam_avatar.dart';

void main() {
  testWidgets('silent playback cannot gesture and speech end settles immediately without restarting in short gaps', (tester) async {
    var level = 0.0;
    await tester.pumpWidget(Directionality(
      textDirection: TextDirection.ltr,
      child: SamAvatar(mode: SamMode.speaking, getLevel: () => (level: level, bright: 0.4)),
    ));
    // Inspect the painter's actual rig without adding test-only avatar APIs.
    final dynamic painter = tester.widget<CustomPaint>(find.descendant(
      of: find.byType(SamAvatar),
      matching: find.byType(CustomPaint),
    )).painter;
    final dynamic rig = painter.rig;
    var time = 0.0;
    void elapse(double seconds) {
      for (var i = 0; i < (seconds / 0.02).round(); i++) {
        time += 0.02;
        rig.tick(time);
      }
    }

    for (var i = 0; i < 30; i++) {
      elapse(0.2);
      expect(rig.gesture, 'rest');
    }
    level = 0.35;
    elapse(0.9);
    expect(rig.gesture, 'wave');
    final double waving = rig.rForeDeg;
    rig.mode = SamMode.idle;
    elapse(0.02);
    expect(rig.gesture, 'rest');
    elapse(0.3);
    expect(rig.rForeDeg - waving, greaterThan(35));
    elapse(1.6);
    rig.mode = SamMode.speaking;
    for (var i = 0; i < 8; i++) {
      elapse(0.5);
      expect(rig.gesture, 'rest');
    }
  });

  testWidgets('continuous speech rests instead of changing pose; new audible phrases use only gentle gestures', (tester) async {
    var level = 0.35;
    await tester.pumpWidget(Directionality(
      textDirection: TextDirection.ltr,
      child: SamAvatar(mode: SamMode.speaking, getLevel: () => (level: level, bright: 0.4)),
    ));
    final dynamic painter = tester.widget<CustomPaint>(find.descendant(
      of: find.byType(SamAvatar),
      matching: find.byType(CustomPaint),
    )).painter;
    final dynamic rig = painter.rig;
    var time = 0.0;
    void elapse(double seconds) {
      for (var i = 0; i < (seconds / 0.02).round(); i++) {
        time += 0.02;
        rig.tick(time);
      }
    }

    elapse(4.5);
    for (var i = 0; i < 20; i++) {
      elapse(0.5);
      expect(rig.gesture, 'rest');
    }
    level = 0;
    elapse(1.2);
    level = 0.35;
    elapse(0.8);
    expect(rig.gesture, isIn(['frontBoth', 'offerR', 'offerL']));
    final double deadline = rig.gestureUntil;
    elapse(deadline - time - 0.2);
    level = 0;
    elapse(0.7);
    expect(rig.gesture, 'rest');
    expect(rig.gestureUntil, deadline);
    elapse(2);
    expect(rig.gesture, 'rest');
    rig.celebrate = true;
    elapse(0.02);
    expect(rig.gesture, 'celebrate');
    rig.celebrate = false;
    rig.mode = SamMode.thinking;
    elapse(0.02);
    expect(rig.gesture, 'think');
    rig.mode = SamMode.listening;
    elapse(0.02);
    expect(rig.gesture, 'listen');
  });

  testWidgets('unmeasured speech keeps the lips moving without invented phrase-length silences', (tester) async {
    SamVoiceLevel? measurement;
    await tester.pumpWidget(Directionality(
      textDirection: TextDirection.ltr,
      child: SamAvatar(mode: SamMode.speaking, getLevel: () => measurement),
    ));
    final dynamic painter = tester.widget<CustomPaint>(find.descendant(
      of: find.byType(SamAvatar),
      matching: find.byType(CustomPaint),
    )).painter;
    final dynamic rig = painter.rig;
    var time = 0.0;
    var closedMs = 0;
    var longestClosedMs = 0;
    final heights = <double>{};
    void elapse(int milliseconds) {
      for (var i = 0; i < milliseconds ~/ 16; i++) {
        time += 0.016;
        rig.tick(time);
      }
    }

    for (var i = 0; i < 1125; i++) {
      elapse(16);
      closedMs = rig.mouthIsOpen == true ? 0 : closedMs + 16;
      longestClosedMs = math.max(longestClosedMs, closedMs);
      heights.add(rig.mouthH);
    }
    expect(longestClosedMs, lessThan(160));
    expect(heights.length, greaterThan(100));
    measurement = (level: 0, bright: 0.4);
    elapse(400);
    expect(rig.mouthIsOpen, isFalse);
    measurement = (level: 0.35, bright: 0.4);
    elapse(160);
    expect(rig.mouthIsOpen, isTrue);
    measurement = null;
    rig.mode = SamMode.idle;
    elapse(160);
    expect(rig.mouthIsOpen, isFalse);
  });

  testWidgets('Sam’s thought cloud is visible inside the mobile crop only while thinking', (tester) async {
    const avatar = Key('cropped-avatar');
    Future<List<int>?> thoughtAlphas(SamMode mode) async {
      await tester.pumpWidget(Directionality(
        textDirection: TextDirection.ltr,
        child: Center(
          child: SizedBox(
            width: 520,
            child: RepaintBoundary(
              key: avatar,
              child: SamAvatar(mode: mode, viewTop: 96, viewHeight: 590),
            ),
          ),
        ),
      ));
      await tester.pump(const Duration(milliseconds: 100));
      final boundary = tester.renderObject<RenderRepaintBoundary>(find.byKey(avatar));
      return tester.runAsync(() async {
        final image = await boundary.toImage();
        try {
          final pixels = (await image.toByteData(format: ui.ImageByteFormat.rawRgba))!;
          return [
            for (final (x, y) in [(460, 35), (460, 66), (410, 69)])
              pixels.getUint8((image.width * y + x) * 4 + 3),
          ];
        } finally {
          image.dispose();
        }
      });
    }

    expect(await thoughtAlphas(SamMode.thinking), everyElement(greaterThan(140)));
    expect(await thoughtAlphas(SamMode.idle), everyElement(isZero));
  });

  testWidgets('SamAvatar paints in every mode without errors', (tester) async {
    for (final mode in SamMode.values) {
      await tester.pumpWidget(
        MaterialApp(
          home: Scaffold(
            body: Center(
              child: SizedBox(
                width: 360,
                height: 420,
                child: SamAvatar(mode: mode, schoolName: 'Nagarjuna model school', viewTop: 96, viewHeight: 590),
              ),
            ),
          ),
        ),
      );
      for (var i = 0; i < 20; i++) {
        await tester.pump(const Duration(milliseconds: 100));
      }
      expect(tester.takeException(), isNull);
    }
  });

  testWidgets('resting finger silhouettes stay slimmer than the wrist on both hands', (tester) async {
    const avatar = Key('resting-hands');
    await tester.pumpWidget(const Directionality(
      textDirection: TextDirection.ltr,
      child: Center(
        child: SizedBox(
          width: 520,
          child: RepaintBoundary(
            key: avatar,
            child: SamAvatar(viewTop: 96, viewHeight: 590),
          ),
        ),
      ),
    ));
    for (var i = 0; i < 40; i++) {
      await tester.pump(const Duration(milliseconds: 100));
    }
    final boundary = tester.renderObject<RenderRepaintBoundary>(find.byKey(avatar));
    await tester.runAsync(() async {
      final image = await boundary.toImage();
      try {
        final rgba = (await image.toByteData(format: ui.ImageByteFormat.rawRgba))!;
        double skinWidth(int left, int right, int top, int bottom) {
          final rows = <int>[];
          for (var y = top; y < bottom; y++) {
            var skin = 0;
            for (var x = left; x < right; x++) {
              final offset = (image.width * y + x) * 4;
              final r = rgba.getUint8(offset), g = rgba.getUint8(offset + 1), b = rgba.getUint8(offset + 2);
              if (r > 100 && r > g * 1.1 && g > b * 1.1 && rgba.getUint8(offset + 3) > 128) skin++;
            }
            if (skin > 0) rows.add(skin);
          }
          expect(rows.length, greaterThan(5));
          return rows.reduce((a, b) => a + b) / rows.length;
        }

        for (final (left, right) in [(110, 215), (305, 410)]) {
          final wrist = skinWidth(left, right, 428, 438);
          final fingers = skinWidth(left, right, 474, 492);
          expect(wrist, greaterThan(8));
          expect(fingers, lessThan(wrist * 0.75));
        }
      } finally {
        image.dispose();
      }
    });
  });

  testWidgets('Sam hides mouth details in silence and shows teeth during measured speech', (tester) async {
    const avatar = Key('mouth-avatar');
    var level = 0.0;
    Future<int?> mouthWhitePixels(SamMode mode) async {
      await tester.pumpWidget(Directionality(
        textDirection: TextDirection.ltr,
        child: Center(
          child: SizedBox(
            width: 520,
            child: RepaintBoundary(
              key: avatar,
              child: SamAvatar(
                mode: mode,
                getLevel: () => (level: level, bright: 0.4),
                viewTop: 96,
                viewHeight: 590,
              ),
            ),
          ),
        ),
      ));
      for (var i = 0; i < 8; i++) {
        await tester.pump(const Duration(milliseconds: 50));
      }
      final boundary = tester.renderObject<RenderRepaintBoundary>(find.byKey(avatar));
      return tester.runAsync(() async {
        final image = await boundary.toImage();
        try {
          final pixels = (await image.toByteData(format: ui.ImageByteFormat.rawRgba))!;
          var white = 0;
          for (var y = 178; y < 207; y++) {
            for (var x = 235; x < 287; x++) {
              final offset = (image.width * y + x) * 4;
              if (pixels.getUint8(offset) > 240 &&
                  pixels.getUint8(offset + 1) > 240 &&
                  pixels.getUint8(offset + 2) > 240 &&
                  pixels.getUint8(offset + 3) > 140) {
                white++;
              }
            }
          }
          return white;
        } finally {
          image.dispose();
        }
      });
    }

    expect(await mouthWhitePixels(SamMode.idle), isZero);
    level = 0.35;
    expect(await mouthWhitePixels(SamMode.speaking), greaterThan(15));
    level = 0;
    expect(await mouthWhitePixels(SamMode.speaking), isZero);
    level = 0.35;
    expect(await mouthWhitePixels(SamMode.listening), isZero);
    expect(await mouthWhitePixels(SamMode.thinking), isZero);
  });

  test('tutorDisplayText turns LaTeX into readable symbols', () {
    final out = tutorDisplayText(r'A number is \( \frac{p}{q} \), where \( q \neq 0 \). **Example**: x^2');
    expect(out.contains(r'\'), isFalse);
    expect(out, contains('p/q'));
    expect(out, contains('≠'));
    expect(out, contains('x²'));
    expect(out.contains('**'), isFalse);
  });

  test('tutorDisplayText cleans a typical tutor reply', () {
    final out = tutorDisplayText(r'Yes, \( \frac{4}{5} \) is a rational number! Use \( \frac{p}{q} \), where \( q = 5 \).');
    expect(out, 'Yes, 4/5 is a rational number! Use p/q, where q = 5.');
  });

  test('tutorSpeechText reads maths as words', () {
    final out = tutorSpeechText('- Concept:\n- \\( \\frac{p}{q} \\) where \\( q \\neq 0 \\)..');
    expect(out, contains('p over q'));
    expect(out, contains('not equal to'));
    expect(out.contains(r'\'), isFalse);
    expect(out.contains('..'), isFalse);
  });

  test('VoiceEnvelope follows loudness of a WAV clip', () {
    const rate = 24000;
    // 0.5s silence, then 0.5s of a loud 300 Hz tone.
    final samples = Int16List(rate);
    for (var i = rate ~/ 2; i < rate; i++) {
      samples[i] = (math.sin(2 * math.pi * 300 * i / rate) * 16000).round();
    }
    final header = ByteData(44)
      ..setUint32(4, 36 + samples.lengthInBytes, Endian.little)
      ..setUint32(16, 16, Endian.little)
      ..setUint16(20, 1, Endian.little)
      ..setUint16(22, 1, Endian.little)
      ..setUint32(24, rate, Endian.little)
      ..setUint32(28, rate * 2, Endian.little)
      ..setUint16(32, 2, Endian.little)
      ..setUint16(34, 16, Endian.little)
      ..setUint32(40, samples.lengthInBytes, Endian.little);
    final wav = Uint8List(44 + samples.lengthInBytes)
      ..setAll(0, header.buffer.asUint8List())
      ..setAll(0, 'RIFF'.codeUnits)
      ..setAll(8, 'WAVEfmt '.codeUnits)
      ..setAll(36, 'data'.codeUnits)
      ..setAll(44, samples.buffer.asUint8List());

    final env = VoiceEnvelope.fromWav(wav)!;
    expect(env.duration.inMilliseconds, closeTo(1000, 20));
    expect(env.at(const Duration(milliseconds: 250)).level, lessThan(0.01));
    expect(env.at(const Duration(milliseconds: 750)).level, inInclusiveRange(0.2, 0.32));
    expect(VoiceEnvelope.fromWav(Uint8List(100)), isNull);
  });
}
