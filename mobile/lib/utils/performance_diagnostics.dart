import 'dart:convert';

import 'package:flutter/foundation.dart';

enum PerformanceStage { apiResponse, samVoiceStartup }

enum PerformanceOutcome { success, error, cancelled }

/// Local, opt-in timings only; never records request bodies or user identities.
class PerformanceDiagnostics {
  final bool enabled;
  final void Function(String) _log;

  PerformanceDiagnostics({
    this.enabled = const bool.fromEnvironment('PERFORMANCE_LOGGING'),
    void Function(String)? log,
  }) : _log = log ?? ((message) => debugPrint(message));

  Stopwatch? start() => enabled ? (Stopwatch()..start()) : null;

  void finish(
    Stopwatch? timer, {
    required PerformanceStage stage,
    required PerformanceOutcome outcome,
    String? group,
    String? traceId,
    double? handlerMs,
  }) {
    if (timer == null || !timer.isRunning) return;
    timer.stop();
    _log(
      jsonEncode({
        'event': 'client_performance',
        'stage': stage.name,
        'outcome': outcome.name,
        'durationMs': timer.elapsedMicroseconds / 1000,
        'group': ?group,
        if (traceId != null && RegExp(r'^[0-9a-fA-F-]{36}$').hasMatch(traceId))
          'serverTraceId': traceId,
        if (handlerMs != null && handlerMs.isFinite && handlerMs >= 0)
          'handlerMs': handlerMs,
      }),
    );
  }

  static String apiGroup(String path) {
    const groups = {
      'chat',
      'dashboard',
      'homework',
      'tests',
      'curriculum',
      'teacher',
      'school',
      'progress',
      'rewards',
      'calendar',
      'library',
      'auth',
      'report-cards',
      'notifications',
      'orchard',
      'games',
      'settings',
    };
    final segments = (Uri.tryParse(path)?.path ?? '')
        .split('/')
        .where((part) => part.isNotEmpty);
    return segments.isNotEmpty && groups.contains(segments.first)
        ? segments.first
        : 'other';
  }
}
