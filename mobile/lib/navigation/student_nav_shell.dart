import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../screens/student/homework/homework_screen.dart';
import '../screens/student/student_ai_tutor_screen.dart';
import '../screens/student/student_announcements_screen.dart';
import '../screens/student/student_home_screen.dart';
import '../screens/student/student_more_screen.dart';
import '../screens/student/student_progress_screen.dart';
import '../screens/student/student_services_screen.dart';
import '../services/push_notification_service.dart';
import '../state/focus_lock_provider.dart';
import '../state/session_provider.dart';
import '../state/student_providers.dart';
import '../state/student_navigation_provider.dart';
import '../theme/app_colors.dart';

/// The site-wide "3D button" frame — a light-black ring border + soft drop
/// shadow, ported from `.eg-subject-hw-card button`/the Academics panel.
const Color _frame3dColor = Color(0xFF46464E);

Border _frame3dBorder({double alpha = 0.35, double width = 1.5}) => Border.all(
  color: _frame3dColor.withValues(alpha: alpha),
  width: width,
);

List<BoxShadow> _frame3dShadow({double alpha = 0.18, double blur = 10}) => [
  BoxShadow(
    color: Colors.black.withValues(alpha: alpha),
    blurRadius: blur,
    offset: const Offset(0, 4),
  ),
];

/// Student portal shell — native bottom navigation (NOT the desktop sidebar).
/// 3 primary destinations: Home / Services / More.
/// AI Tutor remains accessible through the Home Academics panel.
/// The nav bar is a floating rounded "pill" with the site's light-black 3D
/// frame, which shrinks (compacts) while the active tab's content is
/// scrolled down and expands back to full size once you scroll back up.
class StudentShell extends StatefulWidget {
  const StudentShell({super.key});

  @override
  State<StudentShell> createState() => _StudentShellState();
}

class _NavItem {
  final IconData icon;
  final IconData selectedIcon;
  final String label;

  const _NavItem({
    required this.icon,
    required this.selectedIcon,
    required this.label,
  });
}

class _StudentShellState extends State<StudentShell> {
  bool _compact = false;
  final _push = PushNotificationService.instance;
  Timer? _preload;

  @override
  void initState() {
    super.initState();
    _push.openedRoute.addListener(_openPushRoute);
    // A notification that cold-started the app is waiting already.
    WidgetsBinding.instance.addPostFrameCallback((_) => _openPushRoute());
    _preload = Timer(const Duration(milliseconds: 1500), _preloadPages);
  }

  @override
  void dispose() {
    _preload?.cancel();
    _push.openedRoute.removeListener(_openPushRoute);
    super.dispose();
  }

  // Quietly warms the slower pages after sign-in so their first open is
  // instant. Read-only page loads; failures are ignored and retried on open.
  void _preloadPages() {
    if (!mounted) return;
    final container = ProviderScope.containerOf(context, listen: false);
    final session = container.read(sessionProvider).value;
    if (session == null || session.role != 'student' || session.userId.isEmpty) return;
    container.read(orchardProvider.future).then((orchard) {
      if (!mounted || orchard.trees.isEmpty) return;
      container.read(orchardTreeProvider(orchard.trees.first.subjectKey).future).ignore();
    }, onError: (_) {});
    container.read(learningScoreProvider.future).ignore();
    container.read(gamesCatalogProvider.future).ignore();
  }

  void _openPushRoute() {
    final target = _push.openedRoute.value;
    if (target == null || !mounted) return;
    _push.openedRoute.value = null;
    final Widget? screen = switch (target.route) {
      'homework' => const HomeworkScreen(),
      'tests' => HomeworkScreen(showMockTests: true, initialSubject: target.subject),
      'ai_tutor' => const StudentAiTutorScreen(),
      'announcements' => const StudentAnnouncementsScreen(),
      'progress' => const StudentProgressScreen(),
      _ => null,
    };
    if (screen != null) Navigator.of(context).push(MaterialPageRoute(builder: (_) => screen));
  }

  static const _screens = [
    StudentHomeScreen(),
    StudentServicesScreen(),
    StudentMoreScreen(),
  ];

  static const _navItems = [
    _NavItem(
      icon: Icons.home_outlined,
      selectedIcon: Icons.home_rounded,
      label: 'Home',
    ),
    _NavItem(
      icon: Icons.grid_view_outlined,
      selectedIcon: Icons.grid_view_rounded,
      label: 'Services',
    ),
    _NavItem(
      icon: Icons.settings_outlined,
      selectedIcon: Icons.settings_rounded,
      label: 'More',
    ),
  ];

  // Any meaningful scroll-down compacts the pill; scrolling back up expands it —
  // mirrors the "shrink on scroll" pill nav pattern from the reference design.
  bool _onScrollNotification(ScrollNotification notification) {
    if (notification is ScrollUpdateNotification) {
      final delta = notification.scrollDelta ?? 0;
      if (delta > 6 && !_compact) {
        setState(() => _compact = true);
      } else if (delta < -6 && _compact) {
        setState(() => _compact = false);
      }
    }
    return false;
  }

  @override
  Widget build(BuildContext context) {
    return Consumer(
      builder: (context, ref, _) {
        final focusLock = ref.watch(focusLockProvider);
        final index = ref.watch(studentNavigationProvider);
        return PopScope(
          canPop: !focusLock.enabled,
          onPopInvokedWithResult: (didPop, result) async {
            if (didPop) return;
            final unlocked = await _requestFocusModePinToExit(context, ref);
            if (unlocked && context.mounted) SystemNavigator.pop();
          },
          child: Scaffold(
            body: NotificationListener<ScrollNotification>(
              onNotification: _onScrollNotification,
              child: IndexedStack(
                index: index,
                children: [
                  for (final (screenIndex, screen) in _screens.indexed)
                    TickerMode(enabled: screenIndex == index, child: screen),
                ],
              ),
            ),
            bottomNavigationBar: SafeArea(
              minimum: const EdgeInsets.fromLTRB(16, 0, 16, 10),
              child: _FloatingNavBar(
                compact: _compact,
                selectedIndex: index,
                items: _navItems,
                onSelected: (i) => ref.read(studentNavigationProvider.notifier).select(i),
              ),
            ),
          ),
        );
      },
    );
  }
}

/// While Focus Mode is on, the system/app back button is intercepted here —
/// entering the correct parent PIN both unlocks AND exits in one step.
Future<bool> _requestFocusModePinToExit(
  BuildContext context,
  WidgetRef ref,
) async {
  // Scheduled time already over — release without asking for the PIN.
  if (await ref.read(focusLockProvider.notifier).releaseIfExpired()) return true;
  if (!context.mounted) return false;
  final controller = TextEditingController();
  final pin = await showDialog<String>(
    context: context,
    builder: (ctx) => AlertDialog(
      title: const Text('Enter parent PIN to exit Focus Mode'),
      content: TextField(
        controller: controller,
        autofocus: true,
        obscureText: true,
        keyboardType: TextInputType.number,
        maxLength: 6,
        inputFormatters: [FilteringTextInputFormatter.digitsOnly],
        decoration: const InputDecoration(
          labelText: '6-digit PIN',
          border: OutlineInputBorder(),
          counterText: '',
        ),
      ),
      actions: [
        TextButton(
          onPressed: () => Navigator.of(ctx).pop(),
          child: const Text('Cancel'),
        ),
        ElevatedButton(
          onPressed: () => Navigator.of(ctx).pop(controller.text.trim()),
          child: const Text('Confirm'),
        ),
      ],
    ),
  );
  if (pin == null) return false;
  final correct = await ref.read(focusLockProvider.notifier).verifyPin(pin);
  if (!correct) {
    if (context.mounted) {
      ScaffoldMessenger.of(
        context,
      ).showSnackBar(const SnackBar(content: Text('Incorrect PIN.')));
    }
    return false;
  }
  await ref.read(focusLockProvider.notifier).disable();
  return true;
}

/// The floating pill frame — curvy borderRadius, light-black 3D ring border
/// (matching the Academics panel), and an `AnimatedContainer` height that
/// shrinks in compact mode.
class _FloatingNavBar extends StatelessWidget {
  final bool compact;
  final int selectedIndex;
  final List<_NavItem> items;
  final ValueChanged<int> onSelected;

  const _FloatingNavBar({
    required this.compact,
    required this.selectedIndex,
    required this.items,
    required this.onSelected,
  });

  @override
  Widget build(BuildContext context) {
    return AnimatedContainer(
      duration: const Duration(milliseconds: 220),
      curve: Curves.easeOut,
      height: compact ? 56 : 76,
      padding: EdgeInsets.symmetric(horizontal: compact ? 10 : 16),
      decoration: BoxDecoration(
        color: AppColors.of(context).card,
        borderRadius: BorderRadius.circular(999),
        border: _frame3dBorder(),
        boxShadow: _frame3dShadow(),
      ),
      child: Row(
        mainAxisAlignment: MainAxisAlignment.spaceEvenly,
        children: [
          for (var i = 0; i < items.length; i++)
            _NavIconButton(
              item: items[i],
              selected: i == selectedIndex,
              compact: compact,
              onTap: () => onSelected(i),
            ),
        ],
      ),
    );
  }
}

/// One nav destination — icon + label, with the site's press-down 3D frame
/// effect (dark ring border + shadow) layered on while the finger is down.
class _NavIconButton extends StatefulWidget {
  final _NavItem item;
  final bool selected;
  final bool compact;
  final VoidCallback onTap;

  const _NavIconButton({
    required this.item,
    required this.selected,
    required this.compact,
    required this.onTap,
  });

  @override
  State<_NavIconButton> createState() => _NavIconButtonState();
}

class _NavIconButtonState extends State<_NavIconButton> {
  bool _pressed = false;

  @override
  Widget build(BuildContext context) {
    final size = widget.compact ? 36.0 : 44.0;
    final iconSize = widget.compact ? 20.0 : 22.0;
    final color = widget.selected
        ? AppColors.of(context).accent
        : AppColors.of(context).muted;

    return GestureDetector(
      behavior: HitTestBehavior.opaque,
      onTapDown: (_) => setState(() => _pressed = true),
      onTapCancel: () => setState(() => _pressed = false),
      onTapUp: (_) => setState(() => _pressed = false),
      onTap: widget.onTap,
      child: AnimatedScale(
        scale: _pressed ? 0.92 : 1.0,
        duration: const Duration(milliseconds: 110),
        curve: Curves.easeOut,
        child: Column(
          mainAxisAlignment: MainAxisAlignment.center,
          mainAxisSize: MainAxisSize.min,
          children: [
            AnimatedContainer(
              duration: const Duration(milliseconds: 150),
              curve: Curves.easeOut,
              width: size,
              height: size,
              decoration: BoxDecoration(
                color: widget.selected
                    ? AppColors.of(context).brandSoft
                    : Colors.transparent,
                shape: BoxShape.circle,
                border: _pressed ? _frame3dBorder(alpha: 0.4) : null,
                boxShadow: _pressed ? _frame3dShadow(blur: 6) : null,
              ),
              alignment: Alignment.center,
              child: Icon(
                widget.selected ? widget.item.selectedIcon : widget.item.icon,
                size: iconSize,
                color: color,
              ),
            ),
            if (!widget.compact) ...[
              const SizedBox(height: 2),
              Text(
                widget.item.label,
                style: TextStyle(
                  fontSize: 10,
                  fontWeight: FontWeight.w600,
                  color: color,
                ),
              ),
            ],
          ],
        ),
      ),
    );
  }
}
