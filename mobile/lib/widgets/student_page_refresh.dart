import 'package:flutter/widgets.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

void refreshStudentPageProviders(
  WidgetRef ref,
  List<FutureProvider<Object?>> providers,
  bool Function() isMounted,
) {
  final retained = providers.where((provider) {
    final previous = ref.read(provider);
    return !previous.isLoading && (previous.hasValue || previous.hasError);
  }).toList();
  WidgetsBinding.instance.addPostFrameCallback((_) {
    if (!isMounted()) return;
    for (final provider in retained) {
      final previous = ref.read(provider);
      if (!previous.isLoading && (previous.hasValue || previous.hasError)) {
        ref.invalidate(provider);
      }
    }
  });
}

/// Revalidates retained page data on opening, without replacing it with a loader.
class StudentPageRefresh extends ConsumerStatefulWidget {
  final List<FutureProvider<Object?>> providers;
  final Widget child;

  const StudentPageRefresh({
    super.key,
    required this.providers,
    required this.child,
  });

  @override
  ConsumerState<StudentPageRefresh> createState() => _StudentPageRefreshState();
}

class _StudentPageRefreshState extends ConsumerState<StudentPageRefresh> {
  @override
  void initState() {
    super.initState();
    refreshStudentPageProviders(ref, widget.providers, () => mounted);
  }

  @override
  Widget build(BuildContext context) => widget.child;
}
