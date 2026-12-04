import 'dart:convert';

import 'package:flutter/material.dart';

import 'section_card.dart';

class LeavePhotoButton extends StatefulWidget {
  const LeavePhotoButton({super.key, required this.loadPhoto});

  final Future<Map<String, dynamic>> Function() loadPhoto;

  @override
  State<LeavePhotoButton> createState() => _LeavePhotoButtonState();
}

class _LeavePhotoButtonState extends State<LeavePhotoButton> {
  bool _loading = false;
  String? _error;

  Future<void> _open() async {
    setState(() { _loading = true; _error = null; });
    try {
      final response = await widget.loadPhoto();
      final photo = response['photo'];
      if (photo is! Map || photo['dataUrl'] is! String) {
        throw const FormatException('The request photo could not be loaded.');
      }
      final bytes = base64Decode((photo['dataUrl'] as String).split(',').last);
      if (!mounted) return;
      await showDialog<void>(
        context: context,
        builder: (context) => Dialog.fullscreen(child: Scaffold(
          appBar: AppBar(
            title: const Text('Request photo'),
            leading: IconButton(tooltip: 'Close photo', icon: const Icon(Icons.close),
              onPressed: () => Navigator.pop(context)),
          ),
          body: Center(child: InteractiveViewer(
            minScale: 0.5, maxScale: 6,
            child: Image.memory(bytes, fit: BoxFit.contain, semanticLabel: 'Handwritten leave request',
              errorBuilder: (_, _, _) => const ErrorInline(message: 'This photo could not be displayed. Please try again or ask for a clearer photo.')),
          )),
        )),
      );
    } catch (error) {
      debugPrint('Leave photo could not be opened (${error.runtimeType}).');
      if (mounted) setState(() => _error = 'Could not open the request photo. Please try again.');
    } finally {
      if (mounted) setState(() => _loading = false);
    }
  }

  @override
  Widget build(BuildContext context) => Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
    OutlinedButton.icon(
      onPressed: _loading ? null : _open,
      icon: const Icon(Icons.photo_outlined),
      label: Text(_loading ? 'Opening photo…' : 'View request photo'),
    ),
    if (_error != null) ErrorInline(message: _error!),
  ]);
}
