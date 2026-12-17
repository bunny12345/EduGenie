import 'package:mobile/models/dashboard.dart';
import 'package:mobile/utils/subject_order.dart';
import 'package:flutter_test/flutter_test.dart';

void main() {
  test('subjects follow school order regardless of registration order', () {
    expect(
      sortSubjects(['Biology', 'Social Studies', 'English', 'Computer Science', 'Hindi', 'Mathematics', 'Science', 'Telugu']),
      ['Telugu', 'Hindi', 'English', 'Mathematics', 'Science', 'Biology', 'Computer Science', 'Social Studies'],
    );
  });

  test('unknown subjects sit between the sciences and social studies', () {
    expect(
      sortSubjects(['Social Science', 'Art', 'Physics', 'History', 'Sanskrit', 'Chemistry']),
      ['Sanskrit', 'Physics', 'Chemistry', 'Art', 'History', 'Social Science'],
    );
  });

  test('published curriculum subjects appear without a teacher and merge with teacher subjects', () {
    final dashboard = DashboardData.fromJson({
      'curriculumSubjects': ['Information Technology', 'Mathematics', 42],
      'classTeachers': [
        {'id': 't1', 'name': 'A', 'subject': 'mathematics'},
        {'id': 't2', 'name': 'B', 'subject': 'English'},
        {'id': 't3', 'name': 'C', 'subject': 'General'},
      ],
    });
    expect(sortSubjects(dashboard.subjects), ['English', 'Mathematics', 'Information Technology']);
    expect(DashboardData.fromJson({'curriculumSubjects': ['Science']}).subjects, ['Science']);
  });
}
