import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { StudentAttendance, TeacherAttendance } from './Attendance';
import { getLeaveRequestPhoto, getStudentAttendance, getTeacherAttendance, saveTeacherAttendance } from '../api';
import { createStudentPageCache, StudentPageCacheContext } from '../studentPageCache';

jest.mock('../api');

const period = { startDate: '2026-04-01', endDate: '2026-12-01' };

test('student attendance revisit displays its snapshot while checking for new roll calls', async () => {
  const cache = createStudentPageCache();
  getStudentAttendance.mockResolvedValue({
    period, percentage: 50, recordedDays: 2, presentDays: 1, absentDays: 1, records: [],
  });
  const page = () => <StudentPageCacheContext.Provider value={cache}><StudentAttendance /></StudentPageCacheContext.Provider>;
  const { unmount } = render(page());
  expect(await screen.findByText('50%')).toBeInTheDocument();
  unmount();
  let finish;
  getStudentAttendance.mockReturnValue(new Promise((resolve) => { finish = resolve; }));
  render(page());
  expect(screen.getByText('50%')).toBeInTheDocument();
  await act(async () => finish({
    period, percentage: 75, recordedDays: 4, presentDays: 3, absentDays: 1, records: [],
  }));
  expect(screen.getByText('75%')).toBeInTheDocument();
});

test('teacher can clear and reselect all, then correct a student and save', async () => {
  getTeacherAttendance.mockResolvedValue({
    classes: ['Class 8'], className: 'Class 8', date: '2026-06-02', today: '2026-06-02', period, saved: false,
    students: [
      { id: 'a', name: 'Alex', present: true, recorded: false },
      { id: 'b', name: 'Blair', present: true, recorded: false },
    ],
  });
  saveTeacherAttendance.mockResolvedValue({ success: true });
  render(<TeacherAttendance />);
  const all = await screen.findByRole('checkbox', { name: 'Select all present' });
  expect(all).toBeChecked();
  fireEvent.click(all);
  expect(screen.getByText('0 present · 2 absent')).toBeInTheDocument();
  fireEvent.click(all);
  fireEvent.click(screen.getByRole('button', { name: 'View attendance for Blair' }));
  fireEvent.click(screen.getByRole('button', { name: 'Mark absent' }));
  expect(all).toBePartiallyChecked();
  fireEvent.click(screen.getByRole('button', { name: 'Save attendance' }));
  await waitFor(() => expect(saveTeacherAttendance).toHaveBeenCalledWith({
    className: 'Class 8', date: '2026-06-02', saved: false, leaveIds: [], entries: [
      { studentId: 'a', present: true }, { studentId: 'b', present: false },
    ],
  }));
  expect(await screen.findByRole('status')).toHaveTextContent('Attendance saved.');
});

test('student sees a real zero and only recorded roll-call days', async () => {
  getStudentAttendance.mockResolvedValue({
    period, percentage: 0, recordedDays: 1, presentDays: 0, absentDays: 1,
    records: [{ date: '2026-06-02', present: false }],
  });

  render(<StudentAttendance />);
  expect(await screen.findByText('0%')).toBeInTheDocument();
  expect(screen.getByText('0 present · 1 absent · 1 recorded days')).toBeInTheDocument();
  expect(screen.getByText('Only saved roll-call days count.')).toBeInTheDocument();
});

test('student calendar marks saved days, leaves other days unrecorded, and navigates within the period', async () => {
  getStudentAttendance.mockResolvedValue({
    period, percentage: 50, recordedDays: 2, presentDays: 1, absentDays: 1,
    records: [{ date: '2026-06-02', present: false }, { date: '2026-06-01', present: true }],
  });
  render(<StudentAttendance />);
  expect(await screen.findByText('June 2026')).toBeInTheDocument();
  expect(screen.getByRole('img', { name: '1 Jun 2026: Present' })).toHaveTextContent('✓');
  expect(screen.getByRole('img', { name: '2 Jun 2026: Absent' })).toHaveTextContent('✕');
  expect(screen.getByRole('img', { name: '3 Jun 2026: Not recorded' })).not.toHaveTextContent(/[✓✕]/);
  fireEvent.click(screen.getByRole('button', { name: 'Previous attendance month' }));
  expect(screen.getByText('May 2026')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Previous attendance month' }));
  expect(screen.getByText('April 2026')).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Previous attendance month' })).toBeDisabled();
  fireEvent.click(screen.getByRole('button', { name: 'Next attendance month' }));
  expect(screen.getByText('May 2026')).toBeInTheDocument();
});

test('student calendar distinguishes no recorded attendance from absence', async () => {
  getStudentAttendance.mockResolvedValue({
    period, percentage: null, recordedDays: 0, presentDays: 0, absentDays: 0, records: [],
  });
  render(<StudentAttendance />);
  expect(await screen.findByText('No saved attendance for you in this period yet.')).toBeInTheDocument();
  expect(screen.getByText('Attendance history')).toBeInTheDocument();
  expect(screen.queryAllByRole('img', { name: /: Absent$/ })).toHaveLength(0);
});

test('multiple classes require choosing a register before students are shown', async () => {
  getTeacherAttendance.mockImplementation(async (className) => ({
    classes: ['Class 8', 'Class 9'], className: className || 'Class 8',
    date: '2026-06-02', today: '2026-06-02', period, saved: false,
    students: [{ id: 'a', name: className === 'Class 9' ? 'Blair' : 'Alex', present: true, recorded: false }],
  }));
  render(<TeacherAttendance />);
  expect(await screen.findByText('Select a class to view its register.')).toBeInTheDocument();
  expect(screen.queryByText('Alex')).not.toBeInTheDocument();
  fireEvent.change(screen.getByLabelText('Class'), { target: { value: 'Class 9' } });
  expect(await screen.findByText('Blair')).toBeInTheDocument();
  expect(getTeacherAttendance).toHaveBeenLastCalledWith('Class 9', '2026-06-02');
});

test('teacher sees current and upcoming leave notices and can review the signature', async () => {
  getTeacherAttendance.mockResolvedValue({
    classes: ['Class 8'], className: 'Class 8', date: '2026-06-02', today: '2026-06-02',
    period, saved: false, leaveIds: ['leave-1'],
    students: [{ id: 'a', name: 'Alex', present: false, recorded: false, leaveRequests: [
      { id: 'leave-1', date: '2026-06-02', message: 'Please excuse my absence', hasPhoto: true, signature: [[{ x: 0.1, y: 0.2 }, { x: 0.7, y: 0.8 }]] },
      { id: 'leave-2', date: '2026-06-04', message: 'Upcoming absence', signature: [[{ x: 0.1, y: 0.2 }, { x: 0.7, y: 0.8 }]] },
    ] }],
  });

  saveTeacherAttendance.mockResolvedValue({ success: true });
  render(<TeacherAttendance />);
  expect(await screen.findByRole('checkbox', { name: 'Present: Alex' })).not.toBeChecked();
  fireEvent.click(screen.getByRole('button', { name: 'View attendance for Alex' }));
  expect(screen.getByText('Please excuse my absence')).toBeInTheDocument();
  expect(screen.getByText('Upcoming absence')).toBeInTheDocument();
  expect(screen.getAllByRole('img', { name: /not independently verified/ })).toHaveLength(2);
  getLeaveRequestPhoto.mockRejectedValueOnce(new Error('Photo could not be loaded.'))
    .mockResolvedValueOnce({ photo: { fileName: 'paper.png', dataUrl: 'data:image/png;base64,iVBORw0KGgo=' } });
  fireEvent.click(screen.getByRole('button', { name: 'View request photo' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('Photo could not be loaded.');
  fireEvent.click(screen.getByRole('button', { name: 'View request photo' }));
  expect(await screen.findByRole('img', { name: 'Handwritten leave request' })).toBeVisible();
  expect(getLeaveRequestPhoto).toHaveBeenLastCalledWith('leave-1', true);
  fireEvent.click(screen.getByRole('button', { name: 'Enlarge photo' }));
  expect(screen.getByRole('button', { name: 'Fit photo' })).toHaveAttribute('aria-expanded', 'true');
  expect(screen.getByRole('checkbox', { name: 'Present: Alex' })).not.toBeChecked();
  fireEvent.click(screen.getByRole('button', { name: 'Save attendance' }));
  await waitFor(() => expect(saveTeacherAttendance).toHaveBeenCalledWith(expect.objectContaining({ leaveIds: ['leave-1'] })));
});

test('teacher can select and correct a previously saved day', async () => {
  getTeacherAttendance.mockImplementation(async (className, date) => ({
    classes: ['Class 8'], className: 'Class 8', date: date || '2026-06-02',
    today: '2026-06-02', period, saved: !!date, leaveIds: [],
    students: [{ id: 'a', name: 'Alex', present: true, recorded: !!date }],
  }));
  saveTeacherAttendance.mockResolvedValue({ success: true });
  render(<TeacherAttendance />);
  const picker = await screen.findByLabelText('Roll-call date');
  expect(picker).toHaveAttribute('min', '2026-04-01');
  expect(picker).toHaveAttribute('max', '2026-06-02');
  fireEvent.change(picker, { target: { value: '2026-06-01' } });
  await waitFor(() => expect(getTeacherAttendance).toHaveBeenLastCalledWith('Class 8', '2026-06-01'));
  fireEvent.click(await screen.findByRole('checkbox', { name: 'Present: Alex' }));
  fireEvent.click(screen.getByRole('button', { name: 'Save corrections' }));
  await waitFor(() => expect(saveTeacherAttendance).toHaveBeenLastCalledWith({
    className: 'Class 8', date: '2026-06-01', saved: true, leaveIds: [],
    entries: [{ studentId: 'a', present: false }],
  }));
});

test('notifications remain through the following day but disappear afterwards', async () => {
  getTeacherAttendance.mockResolvedValue({
    classes: ['Class 8'], className: 'Class 8', date: '2026-06-01', today: '2026-06-03',
    period, saved: true, leaveIds: ['old'],
    students: [
      { id: 'a', name: 'Alex', present: false, recorded: true, leaveRequests: [
        { id: 'old', date: '2026-06-01', message: 'Old request', signature: [[{ x: 0, y: 0 }, { x: 1, y: 1 }]] },
      ] },
      { id: 'b', name: 'Blair', present: true, recorded: true, leaveRequests: [
        { id: 'recent', date: '2026-06-02', message: 'Recent request', signature: [[{ x: 0, y: 0 }, { x: 1, y: 1 }]] },
      ] },
    ],
  });

  render(<TeacherAttendance />);
  expect(await screen.findByRole('button', { name: 'View attendance for Alex' })).toHaveTextContent('Alex');
  expect(screen.getByRole('button', { name: 'View attendance for Alex' })).not.toHaveTextContent('✉');
  expect(screen.getByRole('button', { name: 'View attendance for Blair' })).toHaveTextContent('✉ 1');
  fireEvent.click(screen.getByRole('button', { name: 'View attendance for Alex' }));
  expect(screen.getByText('Old request')).toBeInTheDocument();
});

test('notification disappears at school midnight even when the page stays open', async () => {
  jest.useFakeTimers();
  jest.setSystemTime(new Date('2026-06-03T18:29:59.500Z'));
  getTeacherAttendance.mockResolvedValue({
    classes: ['Class 8'], className: 'Class 8', date: '2026-06-03', today: '2026-06-03',
    period, saved: true, leaveIds: [],
    students: [{ id: 'a', name: 'Alex', present: true, recorded: true, leaveRequests: [
      { id: 'one', date: '2026-06-02', message: 'Recent', signature: [[{ x: 0, y: 0 }, { x: 1, y: 1 }]] },
    ] }],
  });
  let view;
  try {
    await act(async () => { view = render(<TeacherAttendance />); });
    expect(screen.getByRole('button', { name: 'View attendance for Alex' })).toHaveTextContent('✉');
    act(() => { jest.advanceTimersByTime(500); });
    expect(screen.getByRole('button', { name: 'View attendance for Alex' })).not.toHaveTextContent('✉');
  } finally {
    view?.unmount();
    jest.useRealTimers();
  }
});
