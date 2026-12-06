import 'sam_voice_stream.dart';

/// Platforms without `dart:io` cannot serve a local stream to the player.
SamVoiceStreamServer? createSamVoiceStreamServer() => null;
