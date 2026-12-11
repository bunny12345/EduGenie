import 'package:flutter/material.dart';

import '../../models/report_card.dart';
import '../../theme/report_card_theme.dart';

String _ordinal(int rank) {
  final lastTwo = rank % 100;
  final suffix = lastTwo >= 11 && lastTwo <= 13
      ? 'th'
      : switch (rank % 10) {
          1 => 'st',
          2 => 'nd',
          3 => 'rd',
          _ => 'th',
        };
  return '$rank$suffix';
}

class StudentLeaderboard extends StatelessWidget {
  final ReportCardsData data;

  const StudentLeaderboard({super.key, required this.data});

  @override
  Widget build(BuildContext context) {
    if (data.leaderboardError.isNotEmpty) {
      return Text(
        data.leaderboardError,
        style: TextStyle(color: Theme.of(context).colorScheme.error),
      );
    }
    final board = data.leaderboard;
    if (board == null) {
      return Padding(
        padding: const EdgeInsets.symmetric(vertical: 45, horizontal: 16),
        child: Column(
          children: [
            const Icon(
              Icons.emoji_events_outlined,
              size: 52,
              color: Color(0xFF7054D5),
            ),
            const SizedBox(height: 12),
            Text(
              'Leaderboard not ready yet',
              style: Theme.of(context).textTheme.titleLarge,
            ),
            const SizedBox(height: 8),
            Text(
              data.leaderboardPending
                  ? 'Class results are still being entered. Rankings appear when every student has results for every subject.'
                  : 'The leaderboard appears when a complete class exam is available.',
              textAlign: TextAlign.center,
            ),
          ],
        ),
      );
    }
    return Container(
      clipBehavior: Clip.antiAlias,
      decoration: BoxDecoration(
        color: Colors.white,
        borderRadius: BorderRadius.circular(26),
        boxShadow: const [
          BoxShadow(
            color: Color(0x26362870),
            blurRadius: 24,
            offset: Offset(0, 10),
          ),
        ],
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Container(
            padding: const EdgeInsets.fromLTRB(20, 24, 20, 0),
            decoration: const BoxDecoration(
              gradient: LinearGradient(
                begin: Alignment.topLeft,
                end: Alignment.bottomRight,
                colors: [
                  Color(0xFF39358C),
                  Color(0xFF7051D8),
                  Color(0xFF536BDC),
                ],
              ),
            ),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(
                  'YOUR CLASS · ${board.className.toUpperCase()}',
                  style: const TextStyle(
                    color: Color(0xFFE6DFFF),
                    fontSize: 11,
                    letterSpacing: 1.2,
                    fontWeight: FontWeight.w800,
                  ),
                ),
                const SizedBox(height: 6),
                const Row(
                  children: [
                    Expanded(
                      child: Text(
                        'Class Leaderboard',
                        style: TextStyle(
                          color: Colors.white,
                          fontSize: 25,
                          fontWeight: FontWeight.w900,
                        ),
                      ),
                    ),
                    Icon(
                      Icons.emoji_events_rounded,
                      color: Color(0xFFFFDB77),
                      size: 38,
                    ),
                  ],
                ),
                const SizedBox(height: 4),
                Text(
                  '${board.examName} · Celebrating everyone’s progress',
                  style: const TextStyle(
                    color: Color(0xFFECE8FF),
                    fontSize: 12,
                  ),
                ),
                if (data.leaderboardPending) ...[
                  const SizedBox(height: 12),
                  Container(
                    padding: const EdgeInsets.all(10),
                    decoration: BoxDecoration(
                      color: Colors.white24,
                      borderRadius: BorderRadius.circular(10),
                    ),
                    child: const Text(
                      'A newer exam is still being completed. Showing the latest complete class results.',
                      style: TextStyle(color: Colors.white, fontSize: 12),
                    ),
                  ),
                ],
                const SizedBox(height: 24),
                Row(
                  crossAxisAlignment: CrossAxisAlignment.end,
                  children: [
                    for (final rank in [2, 1, 3])
                      Expanded(
                        child: _PodiumPlace(
                          rank: rank,
                          entries: board.entries
                              .where((e) => e.rank == rank)
                              .toList(),
                        ),
                      ),
                  ],
                ),
              ],
            ),
          ),
          Padding(
            padding: const EdgeInsets.all(18),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Row(
                  children: [
                    Expanded(
                      child: _OwnStat(
                        label: 'YOUR POSITION',
                        value:
                            '${_ordinal(board.ownRank)} of ${board.classSize}',
                      ),
                    ),
                    const SizedBox(width: 10),
                    Expanded(
                      child: _OwnStat(
                        label: 'YOUR EXAM SCORE',
                        value: '${formatMarks(board.ownPercentage)}%',
                      ),
                    ),
                  ],
                ),
                const SizedBox(height: 22),
                Row(
                  children: [
                    const Expanded(
                      child: Text(
                        'Class standings',
                        style: TextStyle(
                          color: Color(0xFF292451),
                          fontSize: 18,
                          fontWeight: FontWeight.w900,
                        ),
                      ),
                    ),
                    Text(
                      '${board.classSize} ${board.classSize == 1 ? 'student' : 'students'}',
                      style: const TextStyle(
                        color: Color(0xFF746E92),
                        fontSize: 12,
                      ),
                    ),
                  ],
                ),
                const SizedBox(height: 5),
                const Text(
                  'Only your own percentage is visible. Equal totals share a rank.',
                  style: TextStyle(color: Color(0xFF746E92), fontSize: 12),
                ),
                const SizedBox(height: 14),
                for (final entry in board.entries)
                  _StandingRow(
                    entry: entry,
                    ownPercentage: board.ownPercentage,
                  ),
              ],
            ),
          ),
        ],
      ),
    );
  }
}

class _PodiumPlace extends StatelessWidget {
  final int rank;
  final List<LeaderboardEntry> entries;
  const _PodiumPlace({required this.rank, required this.entries});

  @override
  Widget build(BuildContext context) => Padding(
    padding: const EdgeInsets.symmetric(horizontal: 3),
    child: Column(
      children: [
        CircleAvatar(
          radius: rank == 1 ? 29 : 24,
          backgroundColor: rank == 1 ? const Color(0xFFFFD86A) : Colors.white24,
          child: Icon(
            rank == 1
                ? Icons.emoji_events_rounded
                : rank == 2
                ? Icons.workspace_premium
                : Icons.star_rounded,
            color: Colors.white,
            size: 28,
          ),
        ),
        const SizedBox(height: 7),
        if (entries.isEmpty)
          const Text('—', style: TextStyle(color: Colors.white))
        else
          for (final entry in entries)
            Text(
              '${entry.name.isEmpty ? 'Student' : entry.name}${entry.isSelf ? ' (You)' : ''}',
              textAlign: TextAlign.center,
              style: const TextStyle(
                color: Colors.white,
                fontSize: 11,
                fontWeight: FontWeight.w700,
              ),
            ),
        const SizedBox(height: 8),
        Container(
          height: rank == 1
              ? 106
              : rank == 2
              ? 76
              : 60,
          width: double.infinity,
          decoration: BoxDecoration(
            color: rank == 1 ? const Color(0xFFFFC45C) : Colors.white24,
            borderRadius: const BorderRadius.vertical(top: Radius.circular(15)),
          ),
          child: Column(
            mainAxisAlignment: MainAxisAlignment.start,
            children: [
              const SizedBox(height: 10),
              Text(
                _ordinal(rank),
                style: TextStyle(
                  color: rank == 1 ? const Color(0xFF51356B) : Colors.white,
                  fontSize: 22,
                  fontWeight: FontWeight.w900,
                ),
              ),
              Text(
                'place',
                style: TextStyle(
                  color: rank == 1 ? const Color(0xFF51356B) : Colors.white,
                  fontSize: 10,
                ),
              ),
            ],
          ),
        ),
      ],
    ),
  );
}

class _OwnStat extends StatelessWidget {
  final String label;
  final String value;
  const _OwnStat({required this.label, required this.value});

  @override
  Widget build(BuildContext context) => Container(
    padding: const EdgeInsets.all(13),
    decoration: BoxDecoration(
      color: const Color(0xFFF2EFFF),
      borderRadius: BorderRadius.circular(15),
    ),
    child: Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Text(
          label,
          style: const TextStyle(
            color: Color(0xFF6D6299),
            fontSize: 10,
            fontWeight: FontWeight.w800,
          ),
        ),
        const SizedBox(height: 5),
        Text(
          value,
          style: const TextStyle(
            color: Color(0xFF543AB0),
            fontSize: 18,
            fontWeight: FontWeight.w900,
          ),
        ),
      ],
    ),
  );
}

class _StandingRow extends StatelessWidget {
  final LeaderboardEntry entry;
  final num ownPercentage;
  const _StandingRow({required this.entry, required this.ownPercentage});

  @override
  Widget build(BuildContext context) => Container(
    margin: const EdgeInsets.only(bottom: 8),
    padding: const EdgeInsets.all(10),
    decoration: BoxDecoration(
      color: entry.isSelf ? const Color(0xFFF1EDFF) : const Color(0xFFFAF9FF),
      border: Border.all(
        color: entry.isSelf ? const Color(0xFF9C88EF) : const Color(0xFFEFEDF7),
      ),
      borderRadius: BorderRadius.circular(14),
    ),
    child: Row(
      children: [
        SizedBox(
          width: 40,
          child: Text(
            _ordinal(entry.rank),
            style: const TextStyle(
              color: Color(0xFF6C5AAB),
              fontWeight: FontWeight.w800,
            ),
          ),
        ),
        CircleAvatar(
          radius: 17,
          backgroundColor: const Color(0xFFE7E0FF),
          child: Text(
            entry.name.trim().isEmpty
                ? 'S'
                : entry.name.trim().substring(0, 1).toUpperCase(),
            style: const TextStyle(
              color: Color(0xFF5E49A5),
              fontWeight: FontWeight.w800,
            ),
          ),
        ),
        const SizedBox(width: 10),
        Expanded(
          child: Text(
            '${entry.name.isEmpty ? 'Student' : entry.name}${entry.isSelf ? ' · You' : ''}',
            style: const TextStyle(
              color: Color(0xFF292451),
              fontWeight: FontWeight.w700,
            ),
          ),
        ),
        if (entry.isSelf)
          Text(
            '${formatMarks(ownPercentage)}%',
            style: const TextStyle(
              color: Color(0xFF543AB0),
              fontWeight: FontWeight.w800,
            ),
          ),
      ],
    ),
  );
}
