import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { StudentTimetable, TeacherTimetable } from './Timetable';
import { getStudentTimetable, getTeacherTimetable, saveTeacherTimetable } from '../api';

jest.mock('../api');

const period = { startDate: '2026-01-01', endDate: '2026-12-31' };
const days = [
  { date: '2026-03-02', inPeriod: true, slots: [{ subject: 'Mathematics', start: '09:00', end: '10:00' }], scope: 'year' },
  { date: '2026-03-03', inPeriod: true, slots: [], scope: null },
];
const snapshot = { success: true, classes: ['Class 8'], className: 'Class 8', date: '2026-03-02', period, subjects: ['Mathematics', 'Science'], days, version: 3 };

beforeEach(() => {
  jest.clearAllMocks();
  getTeacherTimetable.mockResolvedValue(snapshot);
  getStudentTimetable.mockResolvedValue(snapshot);
  saveTeacherTimetable.mockResolvedValue({ success: true, version: 4 });
});

test('teacher adds a registered subject by drag and chooses a temporary duration before saving', async () => {
  render(<TeacherTimetable />);
  const tuesday = (await screen.findByText('Tuesday')).closest('section');
  fireEvent.drop(tuesday, { dataTransfer: { getData: () => 'Science' } });
  expect(screen.getByLabelText('Subject')).toHaveValue('Science');
  fireEvent.click(screen.getByRole('button', { name: 'Save schedule' }));
  expect(screen.getByRole('alert')).toHaveTextContent('Choose how long');
  fireEvent.change(screen.getByLabelText("Apply this day's schedule for"), { target: { value: 'week' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save schedule' }));
  await waitFor(() => expect(saveTeacherTimetable).toHaveBeenCalledWith({
    className: 'Class 8', date: '2026-03-03', scope: 'week', version: 3,
    slots: [{ subject: 'Science', start: '09:00', end: '10:00' }],
  }));
  expect(await screen.findByRole('status')).toHaveTextContent('Timetable saved');
});

test('student sees scheduled classes and can request another week', async () => {
  render(<StudentTimetable />);
  const monday = (await screen.findByText('Monday')).closest('section');
  expect(within(monday).getByText('Mathematics')).toBeInTheDocument();
  expect(within(monday).getByText('09:00 – 10:00')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Next week' }));
  await waitFor(() => expect(getStudentTimetable).toHaveBeenLastCalledWith('2026-03-09'));
});

test('a failed save stays editable and reports the error', async () => {
  const originalScroll = Element.prototype.scrollIntoView;
  Element.prototype.scrollIntoView = jest.fn();
  try {
    saveTeacherTimetable.mockRejectedValue(new Error('This timetable changed. Refresh before saving.'));
    render(<TeacherTimetable />);
    const monday = (await screen.findByText('Monday')).closest('section');
    fireEvent.click(within(monday).getByRole('button', { name: 'Edit day' }));
    fireEvent.change(screen.getByLabelText("Apply this day's schedule for"), { target: { value: 'day' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save schedule' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('This timetable changed');
    expect(screen.getByLabelText('Subject')).toHaveValue('Mathematics');
    const scrollCount = Element.prototype.scrollIntoView.mock.calls.length;
    fireEvent.change(screen.getByLabelText('Subject'), { target: { value: 'Science' } });
    expect(Element.prototype.scrollIntoView).toHaveBeenCalledTimes(scrollCount);
  } finally {
    Element.prototype.scrollIntoView = originalScroll;
  }
});

test('editing controls stay locked while a save is in flight', async () => {
  let finish;
  saveTeacherTimetable.mockReturnValue(new Promise((resolve) => { finish = resolve; }));
  render(<TeacherTimetable />);
  const monday = (await screen.findByText('Monday')).closest('section');
  fireEvent.click(within(monday).getByRole('button', { name: 'Edit day' }));
  fireEvent.change(screen.getByLabelText("Apply this day's schedule for"), { target: { value: 'year' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save schedule' }));
  expect(screen.getByLabelText('Subject')).toBeDisabled();
  expect(screen.getByRole('button', { name: 'Refresh schedule' })).toBeDisabled();
  finish({ success: true });
  expect(await screen.findByRole('status')).toHaveTextContent('Timetable saved');
});

test('new classes follow the start time for one hour until the teacher changes the end', async () => {
  render(<TeacherTimetable />);
  const tuesday = (await screen.findByText('Tuesday')).closest('section');
  fireEvent.drop(tuesday, { dataTransfer: { getData: () => 'Science' } });
  fireEvent.change(screen.getByLabelText('From'), { target: { value: '16:00' } });
  expect(screen.getByLabelText('To')).toHaveValue('17:00');
  fireEvent.change(screen.getByLabelText('To'), { target: { value: '16:30' } });
  fireEvent.change(screen.getByLabelText('From'), { target: { value: '15:00' } });
  expect(screen.getByLabelText('To')).toHaveValue('16:30');
  fireEvent.change(screen.getByLabelText("Apply this day's schedule for"), { target: { value: 'month' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save schedule' }));
  await waitFor(() => expect(saveTeacherTimetable).toHaveBeenCalledWith(expect.objectContaining({
    slots: [{ subject: 'Science', start: '15:00', end: '16:30' }],
  })));
});

test('invalid end and overlapping lessons direct focus to the relevant field', async () => {
  render(<TeacherTimetable />);
  const monday = (await screen.findByText('Monday')).closest('section');
  fireEvent.click(within(monday).getByRole('button', { name: 'Edit day' }));
  fireEvent.change(screen.getByLabelText("Apply this day's schedule for"), { target: { value: 'day' } });
  fireEvent.change(screen.getByLabelText('To'), { target: { value: '08:00' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save schedule' }));
  expect(screen.getByLabelText('To')).toHaveFocus();
  expect(screen.getByRole('alert')).toHaveTextContent('end time after the start');
  expect(saveTeacherTimetable).not.toHaveBeenCalled();
  fireEvent.change(screen.getByLabelText('To'), { target: { value: '10:00' } });
  fireEvent.click(screen.getByRole('button', { name: '+ Add class or break' }));
  fireEvent.change(screen.getAllByLabelText('Subject')[1], { target: { value: 'Science' } });
  fireEvent.change(screen.getAllByLabelText('From')[1], { target: { value: '09:30' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save schedule' }));
  expect(screen.getAllByLabelText('From')[1]).toHaveFocus();
  expect(screen.getByRole('alert')).toHaveTextContent('overlaps Mathematics');
  expect(saveTeacherTimetable).not.toHaveBeenCalled();
});

test('missing duration and new subject guide the teacher to the next control', async () => {
  render(<TeacherTimetable />);
  const tuesday = (await screen.findByText('Tuesday')).closest('section');
  fireEvent.click(within(tuesday).getByRole('button', { name: 'Edit day' }));
  fireEvent.click(screen.getByRole('button', { name: 'Save schedule' }));
  expect(screen.getByLabelText("Apply this day's schedule for")).toHaveFocus();
  expect(screen.getByRole('alert')).toHaveTextContent('Choose how long');
  fireEvent.click(screen.getByRole('button', { name: '+ Add class or break' }));
  expect(screen.getByLabelText('Subject')).toHaveFocus();
  fireEvent.change(screen.getByLabelText("Apply this day's schedule for"), { target: { value: 'day' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save schedule' }));
  expect(screen.getByLabelText('Subject')).toHaveFocus();
  expect(screen.getByRole('alert')).toHaveTextContent('Enter a subject or break name');
  expect(saveTeacherTimetable).not.toHaveBeenCalled();
});

test('late starts explain the same-day limit and allow an edited end', async () => {
  render(<TeacherTimetable />);
  const tuesday = (await screen.findByText('Tuesday')).closest('section');
  fireEvent.drop(tuesday, { dataTransfer: { getData: () => 'Science' } });
  fireEvent.change(screen.getByLabelText('From'), { target: { value: '23:30' } });
  expect(screen.getByLabelText('To')).toHaveFocus();
  expect(screen.getByRole('alert')).toHaveTextContent('cannot end after midnight');
  fireEvent.change(screen.getByLabelText('To'), { target: { value: '23:45' } });
  fireEvent.change(screen.getByLabelText("Apply this day's schedule for"), { target: { value: 'day' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save schedule' }));
  await waitFor(() => expect(saveTeacherTimetable).toHaveBeenCalledWith(expect.objectContaining({
    slots: [{ subject: 'Science', start: '23:30', end: '23:45' }],
  })));
});
