import React from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import SchoolDashboard from './SchoolDashboard';
import {
  getSchoolProgressStudents, getSchoolStudentLearningScore, getSchoolStudentReportCards,
  getSchoolProgressPeriod, saveSchoolProgressPeriod,
  schoolDashboard, schoolTeachers, schoolStudents, schoolDeduplicateTeachers, listCurriculumSubjects,
  listCurriculumLessons, listCurriculumLessonDocuments, previewCurriculumPdfImport, publishCurriculumPdfImport,
  createCurriculumLesson, uploadCurriculumLessonDocument, saveCurriculumLessonText, deleteCurriculumLesson,
  requestRegistrationPhoneCode, verifyRegistrationPhoneCode, requestRegistrationEmailCode, verifyRegistrationEmailCode,
  schoolRegisterTeacher, schoolRegisterStudent, schoolUpdateTeacher, schoolUpdateStudent
} from '../api';

jest.mock('../api', () => ({
  schoolDashboard: jest.fn().mockResolvedValue({ summary: { students: 14, teachers: 2, activeInvites: 0 } }),
  schoolTeachers: jest.fn().mockResolvedValue({ teachers: [], pagination: null }),
  schoolStudents: jest.fn().mockResolvedValue({ students: [], pagination: null }),
  schoolDeduplicateTeachers: jest.fn().mockResolvedValue({ success: true }),
  listCurriculumSubjects: jest.fn().mockResolvedValue({ classes: [] }),
  listCurriculumLessons: jest.fn(),
  listCurriculumLessonDocuments: jest.fn(),
  previewCurriculumPdfImport: jest.fn(),
  publishCurriculumPdfImport: jest.fn(),
  createCurriculumLesson: jest.fn(),
  uploadCurriculumLessonDocument: jest.fn(),
  saveCurriculumLessonText: jest.fn(),
  deleteCurriculumLesson: jest.fn(),
  requestRegistrationPhoneCode: jest.fn(),
  verifyRegistrationPhoneCode: jest.fn(),
  requestRegistrationEmailCode: jest.fn(),
  verifyRegistrationEmailCode: jest.fn(),
  schoolRegisterTeacher: jest.fn(),
  schoolRegisterStudent: jest.fn(),
  schoolUpdateTeacher: jest.fn(),
  schoolUpdateStudent: jest.fn(),
  getSchoolProgressStudents: jest.fn(),
  getSchoolProgressPeriod: jest.fn(),
  saveSchoolProgressPeriod: jest.fn(),
  getSchoolStudentLearningScore: jest.fn(),
  getSchoolStudentReportCards: jest.fn()
}));
jest.mock('./SupportBubble', () => () => <div data-testid="school-support" />);
jest.mock('./StudentProgress', () => function Progress({ studentId, greetingName, fetchFn }) {
  require('react').useEffect(() => { fetchFn(studentId); }, [studentId, fetchFn]);
  return <div data-testid="learning-report">{greetingName} learning report</div>;
});
jest.mock('./StudentReportCard', () => function ReportCard({ studentId, greetingName, fetchFn, embedded }) {
  require('react').useEffect(() => { fetchFn(); }, [studentId]);
  return <div data-testid="report-card">{greetingName} {embedded ? 'embedded' : ''} report card</div>;
});

const students = [
  { id: 'asha', name: 'Asha', className: 'Class 8' },
  { id: 'banu', name: 'Banu', className: 'Class 9' },
  ...Array.from({ length: 12 }, (_, i) => ({ id: `learner-${i}`, name: `Learner ${String(i).padStart(2, '0')}`, className: 'Class 10' }))
];
const session = { schoolId: 'school-a', schoolName: 'Test School' };
const pdfPreview = {
  previewId: 'preview-a', fileName: 'English part one.pdf', pageCount: 10, excludedPages: [1, 2, 10],
  lessons: [
    { title: 'The River', startPage: 3, endPage: 5, lessonNumber: 1 },
    { title: 'The Garden', startPage: 6, endPage: 7, lessonNumber: 2 },
    { title: 'The Bridge', startPage: 8, endPage: 9, lessonNumber: 3 }
  ]
};

function curriculumFixture() {
  window.location.hash = '#curriculum';
  listCurriculumSubjects.mockResolvedValue({ classes: [
    { className: 'Class 7', subjects: [
      { subject: 'English', teacherId: 'english', teacherName: 'Teacher', canUpload: true },
      { subject: 'Mathematics', teacherId: 'math', teacherName: 'Math teacher', canUpload: true }
    ] }
  ], allSubjects: [] });
  listCurriculumLessons.mockResolvedValue({ lessons: [] });
  listCurriculumLessonDocuments.mockResolvedValue({ documents: [] });
  previewCurriculumPdfImport.mockResolvedValue(pdfPreview);
  URL.createObjectURL = jest.fn(() => 'blob:curriculum');
  URL.revokeObjectURL = jest.fn();
}
beforeEach(() => {
  jest.clearAllMocks();
  window.location.hash = '#progress';
  schoolDashboard.mockResolvedValue({ summary: { students: 14, teachers: 2, activeInvites: 0 } });
  schoolTeachers.mockResolvedValue({ teachers: [], pagination: null });
  schoolStudents.mockResolvedValue({ students: [], pagination: null });
  schoolDeduplicateTeachers.mockResolvedValue({ success: true });
  listCurriculumSubjects.mockResolvedValue({ classes: [] });
  getSchoolProgressStudents.mockResolvedValue({ students, classes: ['Class 8', 'Class 9', 'Class 10'] });
  getSchoolProgressPeriod.mockResolvedValue({ success: true, period: null });
  saveSchoolProgressPeriod.mockResolvedValue({ success: true, period: { startDate: '2026-06-15', endDate: '2027-03-20' } });
  getSchoolStudentLearningScore.mockResolvedValue({ success: true });
  getSchoolStudentReportCards.mockResolvedValue({ success: true });
  requestRegistrationPhoneCode.mockResolvedValue({ success: true, challengeId: 'phone-challenge', resendAfter: 60 });
  verifyRegistrationPhoneCode.mockResolvedValue({
    success: true, verificationId: 'phone-proof', phone: '+919876543210', expiresAt: new Date(Date.now() + 600000).toISOString()
  });
  requestRegistrationEmailCode.mockResolvedValue({ success: true, challengeId: 'email-challenge', resendAfter: 60 });
  verifyRegistrationEmailCode.mockResolvedValue({
    success: true, verificationId: 'email-proof', email: 'person@example.test', expiresAt: new Date(Date.now() + 600000).toISOString()
  });
});
afterEach(() => { window.location.hash = ''; });

test.each(['teacher', 'student'])('%s profile editing requires separate OTPs for changed contacts and saves all profile fields', async (role) => {
  const isTeacher = role === 'teacher';
  const label = isTeacher ? 'Teacher' : 'Student';
  const account = {
    id: 'edit-account', name: `${label} profile`, subject: 'English', grades: ['Class 7'], className: 'Class 7',
    phone: '+919123456789', email: 'old@example.test', gender: 'male', dateOfBirth: '2000-06-15'
  };
  window.location.hash = isTeacher ? '#teachers' : '#studentRegistration';
  schoolTeachers.mockResolvedValue({ teachers: isTeacher ? [account] : [], pagination: null });
  schoolStudents.mockResolvedValue({ students: isTeacher ? [] : [account], pagination: null });
  const update = isTeacher ? schoolUpdateTeacher : schoolUpdateStudent;
  update.mockResolvedValue({ success: true });
  render(<SchoolDashboard session={session} onLogout={jest.fn()} />);
  fireEvent.click(await screen.findByTitle(`Edit ${role}`));
  const editor = screen.getByRole('group', { name: 'Contact & personal details' });
  const fields = within(editor);
  expect(fields.getByLabelText(`${label} mobile number`)).toHaveValue('9123456789');
  expect(fields.getByLabelText(`${label} email address`)).toHaveValue('old@example.test');
  expect(fields.getByLabelText(`${label} gender`)).toHaveValue('male');
  expect(fields.getByLabelText(`${label} date of birth`)).toHaveValue('2000-06-15');
  expect(fields.queryByRole('button', { name: 'Send SMS code' })).not.toBeInTheDocument();
  fireEvent.change(fields.getByLabelText(`${label} mobile number`), { target: { value: '9876543210' } });
  fireEvent.change(fields.getByLabelText(`${label} email address`), { target: { value: 'person@example.test' } });
  fireEvent.change(fields.getByLabelText(`${label} gender`), { target: { value: 'female' } });
  fireEvent.change(fields.getByLabelText(`${label} date of birth`), { target: { value: '2001-02-28' } });
  const save = screen.getByRole('button', { name: 'Save' });
  expect(save).toBeDisabled();
  fireEvent.click(fields.getByRole('button', { name: 'Send SMS code' }));
  fireEvent.change(await fields.findByLabelText('SMS verification code'), { target: { value: '123456' } });
  fireEvent.click(fields.getByRole('button', { name: 'Verify number' }));
  await fields.findByText('Verified +919876543210');
  expect(requestRegistrationPhoneCode).toHaveBeenLastCalledWith({
    role, accountId: account.id, phone: '+919876543210', country: 'IN'
  });
  expect(save).toBeDisabled();
  fireEvent.click(fields.getByRole('button', { name: 'Send email code' }));
  fireEvent.change(await fields.findByLabelText('Email verification code'), { target: { value: '654321' } });
  fireEvent.click(fields.getByRole('button', { name: 'Verify email' }));
  await fields.findByText('Verified person@example.test');
  expect(requestRegistrationEmailCode).toHaveBeenLastCalledWith({ role, accountId: account.id, email: 'person@example.test' });
  expect(save).toBeEnabled();
  fireEvent.click(save);
  await waitFor(() => expect(update).toHaveBeenCalledWith(account.id, expect.objectContaining({
    phone: '+919876543210', country: 'IN', phoneVerificationId: 'phone-proof',
    email: 'person@example.test', emailVerificationId: 'email-proof', gender: 'female', dateOfBirth: '2001-02-28'
  })));
});

test('legacy accounts can update personal details without adding or verifying absent contacts', async () => {
  window.location.hash = '#teachers';
  schoolTeachers.mockResolvedValue({ teachers: [{ id: 'legacy-teacher', name: 'Legacy', subject: 'English', grades: ['Class 7'] }], pagination: null });
  schoolUpdateTeacher.mockRejectedValueOnce(new Error('Could not save teacher profile. Check the profile migrations and try again.'));
  render(<SchoolDashboard session={session} onLogout={jest.fn()} />);
  fireEvent.click(await screen.findByTitle('Edit teacher'));
  fireEvent.change(screen.getByLabelText('Teacher gender'), { target: { value: 'other' } });
  fireEvent.change(screen.getByLabelText('Teacher date of birth'), { target: { value: '1980-02-28' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save' }));
  await waitFor(() => expect(schoolUpdateTeacher).toHaveBeenCalledWith('legacy-teacher', {
    name: 'Legacy', subject: 'English', grades: ['Class 7'], gender: 'other', dateOfBirth: '1980-02-28'
  }));
  expect(await screen.findByText(/Could not save teacher profile/)).toBeInTheDocument();
  expect(screen.getByLabelText('Teacher date of birth')).toHaveValue('1980-02-28');
  expect(requestRegistrationPhoneCode).not.toHaveBeenCalled();
  expect(requestRegistrationEmailCode).not.toHaveBeenCalled();
});

test('teacher registration can retry a duplicate subject with the same SMS proof and no email', async () => {
  window.location.hash = '#teachers';
  schoolRegisterTeacher.mockImplementation(async (payload) => {
    const teacher = { id: 'new-teacher', ...payload };
    schoolTeachers.mockResolvedValue({ teachers: [teacher], pagination: null });
    return { success: true, teacher };
  });
  render(<SchoolDashboard session={session} onLogout={jest.fn()} />);
  const country = await screen.findByLabelText('Teacher country code');
  const phone = screen.getByLabelText('Teacher mobile number');
  const create = screen.getByRole('button', { name: 'Create Teacher Account' });
  expect(country).toHaveValue('IN');
  expect(phone).toBeRequired();
  expect(screen.getByLabelText('Teacher email address')).not.toBeRequired();
  expect(create).toBeDisabled();
  fireEvent.change(phone, { target: { value: '123' } });
  fireEvent.click(screen.getByRole('button', { name: 'Send SMS code' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('Enter a valid mobile number');
  expect(requestRegistrationPhoneCode).not.toHaveBeenCalled();
  fireEvent.change(phone, { target: { value: '9876543210' } });
  fireEvent.click(screen.getByRole('button', { name: 'Send SMS code' }));
  const code = await screen.findByLabelText('SMS verification code');
  expect(requestRegistrationPhoneCode).toHaveBeenCalledWith({ role: 'teacher', country: 'IN', phone: '+919876543210' });
  expect(create).toBeDisabled();
  verifyRegistrationPhoneCode.mockRejectedValueOnce(new Error('Incorrect verification code.'));
  fireEvent.change(code, { target: { value: '111111' } });
  fireEvent.click(screen.getByRole('button', { name: 'Verify number' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('Incorrect verification code.');
  expect(create).toBeDisabled();
  fireEvent.change(code, { target: { value: '123456' } });
  fireEvent.click(screen.getByRole('button', { name: 'Verify number' }));
  expect(await screen.findByRole('status')).toHaveTextContent('Verified +919876543210');
  expect(verifyRegistrationPhoneCode).toHaveBeenLastCalledWith({
    role: 'teacher', country: 'IN', phone: '+919876543210', challengeId: 'phone-challenge', code: '123456'
  });
  expect(create).toBeEnabled();
  fireEvent.change(screen.getByPlaceholderText('Teacher name'), { target: { value: 'Teacher' } });
  const subject = screen.getByLabelText('Subject');
  const suggestions = document.getElementById(subject.getAttribute('list'));
  expect(suggestions.querySelector('option[value="Physics"]')).not.toBeNull();
  fireEvent.change(subject, { target: { value: 'Physics' } });
  fireEvent.change(screen.getByPlaceholderText('Teacher login ID'), { target: { value: 'teacher-test' } });
  fireEvent.change(screen.getByPlaceholderText('Strong password'), { target: { value: 'fixture-password' } });
  const dob = screen.getByLabelText('Date of Birth (optional)');
  expect(dob).not.toBeRequired();
  fireEvent.change(dob, { target: { value: '1988-02-29' } });
  fireEvent.click(screen.getByRole('button', { name: 'Select classes this teacher handles' }));
  fireEvent.click(screen.getByRole('checkbox', { name: 'Class 7' }));
  schoolRegisterTeacher.mockRejectedValueOnce(
    new Error('Physics already has a teacher for Class 7. Choose a different subject or class.')
  );
  fireEvent.click(create);
  expect(await screen.findByRole('alert')).toHaveTextContent('Physics already has a teacher for Class 7.');
  expect(screen.getByRole('alert')).not.toHaveTextContent(/verify.*again/i);
  expect(create).toBeEnabled();
  fireEvent.change(subject, { target: { value: 'Chemistry' } });
  fireEvent.click(create);
  await waitFor(() => expect(schoolRegisterTeacher).toHaveBeenLastCalledWith(expect.objectContaining({
    phone: '+919876543210', country: 'IN', phoneVerificationId: 'phone-proof', dateOfBirth: '1988-02-29', subject: 'Chemistry', email: undefined
  })));
  await waitFor(() => expect(phone).toHaveValue(''));
  expect(create).toBeDisabled();
  await waitFor(() => expect(screen.queryByLabelText('SMS verification code')).not.toBeInTheDocument());
  expect(dob).toHaveValue('');
  fireEvent.click(await screen.findByTitle('Edit teacher'));
  expect(screen.getByLabelText('Teacher date of birth')).toHaveValue('1988-02-29');
});

test('changing the mobile number or country invalidates verification and supports other country codes', async () => {
  window.location.hash = '#teachers';
  render(<SchoolDashboard session={session} onLogout={jest.fn()} />);
  const phone = await screen.findByLabelText('Teacher mobile number');
  fireEvent.change(phone, { target: { value: '9876543210' } });
  fireEvent.click(screen.getByRole('button', { name: 'Send SMS code' }));
  fireEvent.change(await screen.findByLabelText('SMS verification code'), { target: { value: '123456' } });
  fireEvent.click(screen.getByRole('button', { name: 'Verify number' }));
  await screen.findByRole('status');
  fireEvent.change(phone, { target: { value: '9123456789' } });
  expect(screen.queryByRole('status')).not.toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Create Teacher Account' })).toBeDisabled();
  fireEvent.change(screen.getByLabelText('Teacher country code'), { target: { value: 'US' } });
  fireEvent.change(phone, { target: { value: '2025550123' } });
  fireEvent.click(screen.getByRole('button', { name: 'Send SMS code' }));
  await waitFor(() => expect(requestRegistrationPhoneCode).toHaveBeenLastCalledWith({ role: 'teacher', country: 'US', phone: '+12025550123' }));
});

test('student registration requires date of birth and verified mobile while email remains optional', async () => {
  window.location.hash = '#studentRegistration';
  schoolRegisterStudent.mockResolvedValue({ success: true, student: { id: 'new-student', name: 'Student', phone: '+919876543210' } });
  render(<SchoolDashboard session={session} onLogout={jest.fn()} />);
  const dob = await screen.findByLabelText('Date of Birth');
  expect(dob).toBeRequired();
  const phone = screen.getByLabelText('Student mobile number');
  expect(phone).toBeRequired();
  expect(screen.getByLabelText('Student country code')).toHaveValue('IN');
  expect(screen.queryByText('Date of Birth (optional)')).not.toBeInTheDocument();
  expect(screen.queryByText('Mobile Number (optional)')).not.toBeInTheDocument();
  expect(screen.getByText('Email Address (optional)')).toBeInTheDocument();
  const create = screen.getByRole('button', { name: 'Create Student Account' });
  expect(create).toBeDisabled();
  fireEvent.change(phone, { target: { value: '9876543210' } });
  fireEvent.click(screen.getByRole('button', { name: 'Send SMS code' }));
  fireEvent.change(await screen.findByLabelText('SMS verification code'), { target: { value: '123456' } });
  fireEvent.click(screen.getByRole('button', { name: 'Verify number' }));
  await screen.findByRole('status');
  fireEvent.click(create);
  expect(schoolRegisterStudent).not.toHaveBeenCalled();
  fireEvent.change(dob, { target: { value: '2014-06-15' } });
  fireEvent.change(screen.getByPlaceholderText('Student name'), { target: { value: 'Student' } });
  fireEvent.change(screen.getByPlaceholderText('Student login ID'), { target: { value: 'student-test' } });
  fireEvent.change(screen.getByPlaceholderText('Strong password (min 8 characters)'), { target: { value: 'fixture-password' } });
  fireEvent.change(screen.getByLabelText('Class'), { target: { value: 'Class 7' } });
  schoolRegisterStudent.mockRejectedValueOnce(Object.assign(
    new Error('This student login ID is already in use. Choose a different login ID.'),
    { code: 'REGISTRATION_CONFLICT' }
  ));
  fireEvent.click(create);
  expect(await screen.findByRole('alert')).toHaveTextContent('This student login ID is already in use.');
  expect(screen.getByRole('alert')).not.toHaveTextContent(/verify.*again/i);
  expect(create).toBeEnabled();
  fireEvent.change(screen.getByPlaceholderText('Student login ID'), { target: { value: 'student-corrected' } });
  fireEvent.click(create);
  await waitFor(() => expect(schoolRegisterStudent).toHaveBeenLastCalledWith(expect.objectContaining({
    phone: '+919876543210', country: 'IN', phoneVerificationId: 'phone-proof', dateOfBirth: '2014-06-15', loginId: 'student-corrected'
  })));
  await waitFor(() => expect(phone).toHaveValue(''));
  expect(create).toBeDisabled();
});

test('SMS delivery errors stay visible and do not enable account registration', async () => {
  window.location.hash = '#teachers';
  requestRegistrationPhoneCode.mockRejectedValueOnce(new Error('SMS verification is not configured.'));
  render(<SchoolDashboard session={session} onLogout={jest.fn()} />);
  fireEvent.change(await screen.findByLabelText('Teacher mobile number'), { target: { value: '9876543210' } });
  fireEvent.click(screen.getByRole('button', { name: 'Send SMS code' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('SMS verification is not configured.');
  expect(screen.getByRole('button', { name: 'Create Teacher Account' })).toBeDisabled();
  expect(schoolRegisterTeacher).not.toHaveBeenCalled();
});

test('expired mobile verification disables registration and asks for a new code', async () => {
  jest.useFakeTimers();
  try {
    window.location.hash = '#teachers';
    verifyRegistrationPhoneCode.mockResolvedValue({
      success: true, verificationId: 'short-proof', phone: '+919876543210', expiresAt: new Date(Date.now() + 2000).toISOString()
    });
    render(<SchoolDashboard session={session} onLogout={jest.fn()} />);
    fireEvent.change(await screen.findByLabelText('Teacher mobile number'), { target: { value: '9876543210' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send SMS code' }));
    fireEvent.change(await screen.findByLabelText('SMS verification code'), { target: { value: '123456' } });
    fireEvent.click(screen.getByRole('button', { name: 'Verify number' }));
    await screen.findByRole('status');
    expect(screen.getByRole('button', { name: 'Create Teacher Account' })).toBeEnabled();
    act(() => { jest.advanceTimersByTime(2001); });
    expect(screen.getByRole('button', { name: 'Create Teacher Account' })).toBeDisabled();
    expect(screen.getByRole('alert')).toHaveTextContent('Mobile verification expired');
    expect(schoolRegisterTeacher).not.toHaveBeenCalled();
  } finally { jest.useRealTimers(); }
});

test.each(['teacher', 'student'])('%s can register with email verification, while a valid mobile number is still required', async (role) => {
  const isTeacher = role === 'teacher';
  const label = isTeacher ? 'Teacher' : 'Student';
  window.location.hash = isTeacher ? '#teachers' : '#studentRegistration';
  schoolRegisterTeacher.mockResolvedValue({ success: true, teacher: { id: 'email-teacher', name: 'Teacher' } });
  schoolRegisterStudent.mockResolvedValue({ success: true, student: { id: 'email-student', name: 'Student' } });
  render(<SchoolDashboard session={session} onLogout={jest.fn()} />);
  const email = await screen.findByLabelText(`${label} email address`);
  const phone = screen.getByLabelText(`${label} mobile number`);
  const create = screen.getByRole('button', { name: `Create ${label} Account` });
  expect(create).toBeDisabled();
  fireEvent.change(email, { target: { value: 'Person@Example.test' } });
  fireEvent.click(screen.getByRole('button', { name: 'Send email code' }));
  const code = await screen.findByLabelText('Email verification code');
  expect(requestRegistrationEmailCode).toHaveBeenCalledWith({ role, email: 'person@example.test' });
  verifyRegistrationEmailCode.mockRejectedValueOnce(new Error('Incorrect email verification code.'));
  fireEvent.change(code, { target: { value: '000000' } });
  fireEvent.click(screen.getByRole('button', { name: 'Verify email' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('Incorrect email verification code');
  expect(create).toBeDisabled();
  fireEvent.change(code, { target: { value: '123456' } });
  fireEvent.click(screen.getByRole('button', { name: 'Verify email' }));
  expect(await screen.findByRole('status')).toHaveTextContent('Verified person@example.test');
  expect(phone).toBeRequired();
  fireEvent.change(screen.getByPlaceholderText(`${label} name`), { target: { value: label } });
  fireEvent.change(screen.getByPlaceholderText(`${label} login ID`), { target: { value: `${role}-email-test` } });
  fireEvent.change(screen.getByPlaceholderText(isTeacher ? 'Strong password' : 'Strong password (min 8 characters)'), { target: { value: 'fixture-password' } });
  if (isTeacher) {
    fireEvent.click(screen.getByRole('button', { name: 'Select classes this teacher handles' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Class 7' }));
  } else {
    fireEvent.change(screen.getByLabelText('Class'), { target: { value: 'Class 7' } });
    fireEvent.change(screen.getByLabelText('Date of Birth'), { target: { value: '2014-06-15' } });
  }
  const register = isTeacher ? schoolRegisterTeacher : schoolRegisterStudent;
  fireEvent.click(create);
  expect(register).not.toHaveBeenCalled();
  fireEvent.change(phone, { target: { value: '123' } });
  fireEvent.click(create);
  expect(await screen.findByText(new RegExp(`Enter a valid ${role} mobile number`))).toBeInTheDocument();
  expect(register).not.toHaveBeenCalled();
  fireEvent.change(phone, { target: { value: '9876543210' } });
  fireEvent.click(create);
  await waitFor(() => expect(register).toHaveBeenCalledWith(expect.objectContaining({
    phone: '+919876543210', country: 'IN', email: 'person@example.test', emailVerificationId: 'email-proof'
  })));
  expect(register.mock.calls[0][0]).not.toHaveProperty('phoneVerificationId');
  expect(requestRegistrationPhoneCode).not.toHaveBeenCalled();
  expect(verifyRegistrationPhoneCode).not.toHaveBeenCalled();
});

test('changing email invalidates email verification, and SMS remains available after SMTP failure', async () => {
  window.location.hash = '#teachers';
  render(<SchoolDashboard session={session} onLogout={jest.fn()} />);
  const email = await screen.findByLabelText('Teacher email address');
  fireEvent.change(email, { target: { value: 'person@example.test' } });
  fireEvent.click(screen.getByRole('button', { name: 'Send email code' }));
  fireEvent.change(await screen.findByLabelText('Email verification code'), { target: { value: '123456' } });
  fireEvent.click(screen.getByRole('button', { name: 'Verify email' }));
  await screen.findByRole('status');
  fireEvent.change(email, { target: { value: 'other@example.test' } });
  expect(screen.queryByRole('status')).not.toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Create Teacher Account' })).toBeDisabled();
  requestRegistrationEmailCode.mockRejectedValueOnce(new Error('Email verification is not configured.'));
  fireEvent.click(screen.getByRole('button', { name: 'Send email code' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('Email verification is not configured.');
  expect(screen.getByRole('button', { name: 'Create Teacher Account' })).toBeDisabled();
  fireEvent.change(screen.getByLabelText('Teacher mobile number'), { target: { value: '9876543210' } });
  fireEvent.click(screen.getByRole('button', { name: 'Send SMS code' }));
  fireEvent.change(await screen.findByLabelText('SMS verification code'), { target: { value: '123456' } });
  fireEvent.click(screen.getByRole('button', { name: 'Verify number' }));
  expect(await screen.findByRole('status')).toHaveTextContent('Verified +919876543210');
  expect(screen.getByRole('button', { name: 'Create Teacher Account' })).toBeEnabled();
});

test('manual lesson creation accepts pasted content without a PDF and can also attach PDFs', async () => {
  curriculumFixture();
  createCurriculumLesson.mockResolvedValue({ success: true, lesson: { id: 'pasted-lesson', order_index: 1 } });
  saveCurriculumLessonText.mockResolvedValue({ success: true, chunkCount: 2 });
  uploadCurriculumLessonDocument.mockResolvedValue({ success: true });
  render(<SchoolDashboard session={session} onLogout={jest.fn()} />);
  const title = await screen.findByLabelText('Unit name');
  const content = screen.getByLabelText(/Or paste unit content/);
  fireEvent.change(title, { target: { value: 'The River' } });
  expect(screen.getByRole('button', { name: 'Add Unit' })).toBeDisabled();
  fireEvent.change(content, { target: { value: ' \n Rivers carry water to the sea. \n ' } });
  fireEvent.click(screen.getByRole('button', { name: 'Add Unit' }));
  await waitFor(() => expect(saveCurriculumLessonText).toHaveBeenCalledWith('pasted-lesson', 'Rivers carry water to the sea.'));
  await waitFor(() => expect(content).toHaveValue(''));
  expect(createCurriculumLesson).toHaveBeenCalledWith(expect.objectContaining({ teacherId: 'english', subject: 'English', className: 'Class 7', title: 'The River' }));
  expect(uploadCurriculumLessonDocument).not.toHaveBeenCalled();

  fireEvent.change(title, { target: { value: 'The Garden' } });
  fireEvent.change(content, { target: { value: 'Plants need sunlight.' } });
  fireEvent.change(screen.getByLabelText(/Unit PDFs/), { target: { files: [new File(['%PDF-fixture'], 'garden.pdf', { type: 'application/pdf' })] } });
  fireEvent.click(screen.getByRole('button', { name: 'Add Unit' }));
  await waitFor(() => expect(uploadCurriculumLessonDocument).toHaveBeenCalledWith('pasted-lesson', expect.objectContaining({ fileName: 'garden.pdf' })));
  await waitFor(() => expect(content).toHaveValue(''));

  fireEvent.change(title, { target: { value: 'The Bridge' } });
  fireEvent.change(screen.getByLabelText(/Unit PDFs/), { target: { files: [new File(['%PDF-fixture'], 'bridge.pdf', { type: 'application/pdf' })] } });
  fireEvent.click(screen.getByRole('button', { name: 'Add Unit' }));
  await waitFor(() => expect(uploadCurriculumLessonDocument).toHaveBeenCalledWith('pasted-lesson', expect.objectContaining({ fileName: 'bridge.pdf' })));
  await waitFor(() => expect(title).toHaveValue(''));
  expect(saveCurriculumLessonText).toHaveBeenCalledTimes(2);
});

test('pasted-content indexing failures remove the empty lesson and keep the draft', async () => {
  curriculumFixture();
  createCurriculumLesson.mockResolvedValue({ success: true, lesson: { id: 'failed-lesson', order_index: 1 } });
  saveCurriculumLessonText.mockRejectedValue(new Error('Lesson indexing failed'));
  deleteCurriculumLesson.mockResolvedValue({ success: true });
  render(<SchoolDashboard session={session} onLogout={jest.fn()} />);
  fireEvent.change(await screen.findByLabelText('Unit name'), { target: { value: 'The River' } });
  const content = screen.getByLabelText(/Or paste unit content/);
  fireEvent.change(content, { target: { value: 'Rivers carry water.' } });
  fireEvent.click(screen.getByRole('button', { name: 'Add Unit' }));
  await waitFor(() => expect(deleteCurriculumLesson).toHaveBeenCalledWith('failed-lesson'));
  expect(await screen.findByText('Lesson indexing failed')).toBeInTheDocument();
  expect(content).toHaveValue('Rivers carry water.');
  expect(screen.getByLabelText('Unit name')).toHaveValue('The River');
  deleteCurriculumLesson.mockResolvedValue({ success: false, error: 'Cleanup write failed' });
  fireEvent.click(screen.getByRole('button', { name: 'Add Unit' }));
  expect(await screen.findByText(/Cleanup failed for lesson failed-lesson/)).toHaveTextContent('Remove that lesson before retrying');
});

test('pasted content is not silently truncated and does not carry over to another subject', async () => {
  curriculumFixture();
  render(<SchoolDashboard session={session} onLogout={jest.fn()} />);
  fireEvent.change(await screen.findByLabelText('Unit name'), { target: { value: 'The River' } });
  const content = screen.getByLabelText(/Or paste unit content/);
  const tooLong = 'x'.repeat(200001);
  fireEvent.change(content, { target: { value: tooLong } });
  expect(content).toHaveValue(tooLong);
  expect(screen.getByRole('alert')).toHaveTextContent('Nothing has been truncated');
  expect(screen.getByRole('button', { name: 'Add Unit' })).toBeDisabled();
  expect(createCurriculumLesson).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('tab', { name: /Mathematics/ }));
  expect(content).toHaveValue('');
});

test('multi-lesson upload previews units and requires review before creating separate lessons', async () => {
  curriculumFixture();
  let published = false;
  const lessons = pdfPreview.lessons.map((lesson) => ({
    id: `lesson-${lesson.lessonNumber}`, teacher_id: 'english', subject: 'English',
    class_name: 'Class 7', title: lesson.title, order_index: lesson.lessonNumber, visibleClassNames: ['Class 7']
  }));
  listCurriculumLessons.mockImplementation(async () => ({ lessons: published ? lessons : [] }));
  publishCurriculumPdfImport.mockImplementation(async () => { published = true; return { lessonCount: 3, lessons }; });
  render(<SchoolDashboard session={session} onLogout={jest.fn()} />);
  fireEvent.click(await screen.findByRole('button', { name: /Upload Multi-Unit PDF/ }));
  const file = new File(['%PDF-fixture'], 'English part one.pdf', { type: 'application/pdf' });
  fireEvent.change(screen.getByLabelText('Multi-unit PDF (up to 100 MB)'), { target: { files: [file] } });
  fireEvent.click(screen.getByRole('button', { name: 'Detect units' }));
  expect(await screen.findByText('3 units detected · 10 PDF pages')).toBeInTheDocument();
  expect(previewCurriculumPdfImport).toHaveBeenCalledWith({
    teacherId: 'english', subject: 'English', className: 'Class 7', fileName: file.name, file
  });
  const preview = screen.getByLabelText('Detected units');
  expect(within(preview).getByText('Unit 1')).toBeInTheDocument();
  expect(within(preview).getByText('The River')).toBeInTheDocument();
  expect(within(preview).getAllByRole('link', { name: 'Open first page' })[0]).toHaveAttribute('href', 'blob:curriculum#page=3');
  expect(within(preview).getAllByRole('link', { name: 'Last page' })[0]).toHaveAttribute('href', 'blob:curriculum#page=5');
  const create = screen.getByRole('button', { name: 'Create 3 units' });
  expect(create).toBeDisabled();
  expect(publishCurriculumPdfImport).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('checkbox', { name: /I checked the unit names/ }));
  fireEvent.click(create);
  await waitFor(() => expect(publishCurriculumPdfImport).toHaveBeenCalledWith('preview-a'));
  expect(await screen.findByText('The River')).toBeInTheDocument();
  expect(screen.queryByLabelText('Detected units')).not.toBeInTheDocument();
  expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:curriculum');
  expect(screen.getByRole('button', { name: /Curriculum Upload/ })).toHaveClass('active');
});

test('uncertain split errors stay visible and the manual lesson draft is preserved', async () => {
  curriculumFixture();
  previewCurriculumPdfImport.mockRejectedValue(new Error('Two units start on page 4. No lessons were created.'));
  render(<SchoolDashboard session={session} onLogout={jest.fn()} />);
  await screen.findByRole('button', { name: /Upload Multi-Unit PDF/ });
  fireEvent.change(screen.getByLabelText('Unit name'), { target: { value: 'My manual lesson draft' } });
  fireEvent.click(screen.getByRole('button', { name: /Upload Multi-Unit PDF/ }));
  fireEvent.change(screen.getByLabelText('Multi-unit PDF (up to 100 MB)'), { target: { files: [new File(['%PDF-fixture'], 'book.pdf', { type: 'application/pdf' })] } });
  fireEvent.click(screen.getByRole('button', { name: 'Detect units' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('Two units start on page 4');
  expect(publishCurriculumPdfImport).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Add one unit manually' }));
  expect(screen.getByLabelText('Unit name')).toHaveValue('My manual lesson draft');
});

test('school PDF selectors accept 100 MiB and reject larger files before creating units', async () => {
  curriculumFixture();
  render(<SchoolDashboard session={session} onLogout={jest.fn()} />);
  await screen.findByLabelText('Unit name');
  const file = new File(['%PDF-fixture'], 'large.pdf', { type: 'application/pdf' });
  Object.defineProperty(file, 'size', { value: 100 * 1024 * 1024 + 1, configurable: true });
  fireEvent.change(screen.getByLabelText(/Unit PDFs/), { target: { files: [file] } });
  expect(await screen.findByText('Choose PDFs no larger than 100 MB each.')).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Add Unit' })).toBeDisabled();
  fireEvent.click(screen.getByRole('button', { name: /Upload Multi-Unit PDF/ }));
  const input = screen.getByLabelText('Multi-unit PDF (up to 100 MB)');
  fireEvent.change(input, { target: { files: [file] } });
  expect(await screen.findByRole('alert')).toHaveTextContent('100 MB');
  expect(screen.getByRole('button', { name: 'Detect units' })).toBeDisabled();
  Object.defineProperty(file, 'size', { value: 100 * 1024 * 1024 });
  fireEvent.change(input, { target: { files: [file] } });
  expect(screen.getByRole('button', { name: 'Detect units' })).toBeEnabled();
  expect(createCurriculumLesson).not.toHaveBeenCalled();
});

test('an interrupted PDF response never deletes a possibly indexed unit or discards its draft', async () => {
  curriculumFixture();
  createCurriculumLesson.mockResolvedValue({ success: true, lesson: { id: 'pending-pdf' } });
  const error = new Error('PDF processing was interrupted.');
  error.curriculumStatusUnknown = true;
  uploadCurriculumLessonDocument.mockRejectedValue(error);
  render(<SchoolDashboard session={session} onLogout={jest.fn()} />);
  fireEvent.change(await screen.findByLabelText('Unit name'), { target: { value: 'Diagram draft' } });
  fireEvent.change(screen.getByLabelText(/Unit PDFs/), {
    target: { files: [new File(['%PDF-fixture'], 'diagram.pdf', { type: 'application/pdf' })] }
  });
  fireEvent.click(screen.getByRole('button', { name: 'Add Unit' }));
  expect(await screen.findByText(/Processing status is unknown/)).toBeInTheDocument();
  expect(deleteCurriculumLesson).not.toHaveBeenCalled();
  expect(screen.getByLabelText('Unit name')).toHaveValue('Diagram draft');
});

test('changing subjects discards the previous PDF preview and cannot publish it to another subject', async () => {
  curriculumFixture();
  render(<SchoolDashboard session={session} onLogout={jest.fn()} />);
  fireEvent.click(await screen.findByRole('button', { name: /Upload Multi-Unit PDF/ }));
  fireEvent.change(screen.getByLabelText('Multi-unit PDF (up to 100 MB)'), { target: { files: [new File(['%PDF-fixture'], 'book.pdf', { type: 'application/pdf' })] } });
  fireEvent.click(screen.getByRole('button', { name: 'Detect units' }));
  await screen.findByText('3 units detected · 10 PDF pages');
  fireEvent.click(screen.getByRole('tab', { name: /Mathematics/ }));
  expect(screen.queryByLabelText('Detected units')).not.toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Detect units' })).toBeDisabled();
  expect(publishCurriculumPdfImport).not.toHaveBeenCalled();
  expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:curriculum');
});

test('school account dropdown shows registered details, dismisses and preserves logout', async () => {
  const onLogout = jest.fn();
  render(<SchoolDashboard session={{ ...session, email: 'admin@example.test', branch: 'Main campus', location: 'Hyderabad' }} onLogout={onLogout} />);
  await screen.findByTestId('learning-report');
  const trigger = screen.getByRole('button', { name: 'School account details' });
  expect(within(screen.getByRole('navigation')).getByRole('button', { name: 'School account details' })).toBe(trigger);
  expect(document.querySelector('.td-topbar')).not.toContainElement(trigger);
  expect(trigger).toHaveAttribute('aria-expanded', 'false');
  fireEvent.click(trigger);
  const card = screen.getByRole('region', { name: 'School account' });
  for (const value of ['Test School', 'admin@example.test', 'Main campus', 'Hyderabad']) {
    expect(within(card).getByText(value)).toBeInTheDocument();
  }
  expect(within(card).queryByText('School ID')).not.toBeInTheDocument();
  expect(within(card).queryByText('school-a')).not.toBeInTheDocument();
  expect(within(card).queryByRole('button', { name: 'Logout' })).not.toBeInTheDocument();
  fireEvent.keyDown(document, { key: 'Escape' });
  expect(screen.queryByRole('region', { name: 'School account' })).not.toBeInTheDocument();
  expect(trigger).toHaveFocus();
  fireEvent.click(trigger);
  fireEvent.mouseDown(document.body);
  expect(trigger).toHaveAttribute('aria-expanded', 'false');
  fireEvent.click(trigger);
  fireEvent.click(screen.getByRole('button', { name: /Logout/ }));
  expect(onLogout).toHaveBeenCalledTimes(1);
});

test('school account keeps missing fields explicit and closes when focus leaves', async () => {
  render(<SchoolDashboard session={session} onLogout={jest.fn()} />);
  await screen.findByTestId('learning-report');
  const trigger = screen.getByRole('button', { name: 'School account details' });
  fireEvent.click(trigger);
  expect(within(screen.getByRole('region', { name: 'School account' })).getAllByText('Not available')).toHaveLength(3);
  fireEvent.blur(trigger, { relatedTarget: screen.getByRole('button', { name: /Export/ }) });
  expect(trigger).toHaveAttribute('aria-expanded', 'false');
});

test('school sidebar restores progress from the hash and reuses both student reports', async () => {
  render(<SchoolDashboard session={session} onLogout={jest.fn()} />);
  expect(screen.getByRole('button', { name: /Student Progress/ })).toHaveClass('active');
  expect(await screen.findByTestId('learning-report')).toHaveTextContent('Asha');
  expect(screen.getByTestId('report-card')).toHaveTextContent('Asha embedded report card');
  expect(getSchoolStudentLearningScore).toHaveBeenCalledWith('asha');
  expect(getSchoolStudentReportCards).toHaveBeenCalledWith('asha');
  expect(screen.queryByTestId('school-support')).not.toBeInTheDocument();
});

test('a renewed session does not reload school progress or reset the selected student', async () => {
  const { rerender } = render(<SchoolDashboard session={{ ...session, token: 'old' }} onLogout={() => {}} />);
  await screen.findByTestId('learning-report');
  fireEvent.click(screen.getByRole('button', { name: /Banu Class 9/ }));
  expect(screen.getByTestId('learning-report')).toHaveTextContent('Banu');
  const rosterRequests = getSchoolProgressStudents.mock.calls.length;
  const scoreRequests = getSchoolStudentLearningScore.mock.calls.length;
  const reportRequests = getSchoolStudentReportCards.mock.calls.length;
  await act(async () => rerender(<SchoolDashboard session={{ ...session, token: 'new' }} onLogout={() => {}} />));
  expect(screen.getByTestId('learning-report')).toHaveTextContent('Banu');
  expect(getSchoolProgressStudents).toHaveBeenCalledTimes(rosterRequests);
  expect(getSchoolStudentLearningScore).toHaveBeenCalledTimes(scoreRequests);
  expect(getSchoolStudentReportCards).toHaveBeenCalledTimes(reportRequests);
});

test('school graph dates sit at the top and saving refreshes the selected student report', async () => {
  render(<SchoolDashboard session={session} onLogout={jest.fn()} />);
  await screen.findByTestId('learning-report');
  await waitFor(() => expect(screen.getByRole('button', { name: 'Apply to all progress graphs' })).toBeEnabled());
  const before = getSchoolStudentLearningScore.mock.calls.length;
  fireEvent.change(screen.getByLabelText('Start date'), { target: { value: '2026-06-15' } });
  fireEvent.change(screen.getByLabelText('End date'), { target: { value: '2027-03-20' } });
  fireEvent.click(screen.getByRole('button', { name: 'Apply to all progress graphs' }));
  expect(await screen.findByText(/Saved for your whole school/)).toBeInTheDocument();
  await waitFor(() => expect(getSchoolStudentLearningScore.mock.calls.length).toBeGreaterThan(before));
  fireEvent.click(within(screen.getByRole('navigation')).getByRole('button', { name: /Overview/ }));
  expect(screen.queryByRole('region', { name: 'School progress graph dates' })).not.toBeInTheDocument();
});
test('filters by available class and searches the entire school including later pages', async () => {
  render(<SchoolDashboard session={session} onLogout={jest.fn()} />);
  await screen.findByTestId('learning-report');
  expect(screen.queryByRole('button', { name: /Learner 11 Class 10/ })).not.toBeInTheDocument();
  fireEvent.change(screen.getByLabelText('Search students'), { target: { value: 'Learner 11' } });
  expect(screen.getByTestId('learning-report')).toHaveTextContent('Learner 11');
  expect(getSchoolStudentReportCards).toHaveBeenLastCalledWith('learner-11');
  fireEvent.change(screen.getByLabelText('Class', { exact: true }), { target: { value: 'Class 8' } });
  expect(screen.queryByTestId('learning-report')).not.toBeInTheDocument();
  expect(screen.getByText(/No students match these filters/)).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: /Clear filters/ }));
  expect(screen.getByLabelText('Class', { exact: true })).toHaveValue('');
  expect(screen.getByTestId('learning-report')).toHaveTextContent('Asha');
  fireEvent.change(screen.getByLabelText('Class', { exact: true }), { target: { value: 'Class 9' } });
  expect(screen.getByTestId('learning-report')).toHaveTextContent('Banu');
  expect(screen.getByTestId('report-card')).toHaveTextContent('Banu');
  expect(getSchoolStudentLearningScore).toHaveBeenLastCalledWith('banu');
});

test('paginates student results and switches both reports without changing other roster filters', async () => {
  render(<SchoolDashboard session={session} onLogout={jest.fn()} />);
  await screen.findByTestId('learning-report');
  fireEvent.click(screen.getByRole('button', { name: 'Next', exact: true }));
  fireEvent.click(screen.getByRole('button', { name: /Learner 11 Class 10/ }));
  expect(screen.getByTestId('learning-report')).toHaveTextContent('Learner 11');
  expect(screen.getByTestId('report-card')).toHaveTextContent('Learner 11');
  fireEvent.change(screen.getByLabelText('Search students'), { target: { value: 'Banu' } });
  expect(screen.queryByText(/Page 2 of/)).not.toBeInTheDocument();
  expect(screen.getByTestId('learning-report')).toHaveTextContent('Banu');
});

test('progress loads the roster and both selected reports without a refresh button', async () => {
  render(<SchoolDashboard session={session} onLogout={jest.fn()} />);
  await screen.findByTestId('learning-report');
  expect(screen.queryByRole('button', { name: /refresh/i })).not.toBeInTheDocument();
  expect(getSchoolProgressStudents).toHaveBeenCalledTimes(1);
  expect(getSchoolStudentLearningScore).toHaveBeenCalledWith('asha');
  expect(getSchoolStudentReportCards).toHaveBeenCalledWith('asha');
});

test('roster errors are visible and retry recovers without showing Loading text', async () => {
  getSchoolProgressStudents.mockRejectedValueOnce(new Error('School roster unavailable'));
  render(<SchoolDashboard session={session} onLogout={jest.fn()} />);
  expect(await screen.findByRole('alert')).toHaveTextContent('School roster unavailable');
  expect(screen.queryByText(/Loading/i)).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
  expect(await screen.findByTestId('learning-report')).toHaveTextContent('Asha');
});

test('does not fetch progress outside the section and preserves sidebar navigation', async () => {
  window.location.hash = '#overview';
  render(<SchoolDashboard session={session} onLogout={jest.fn()} />);
  await screen.findByTestId('school-support');
  expect(getSchoolProgressStudents).not.toHaveBeenCalled();
  const sidebar = screen.getByRole('navigation');
  fireEvent.click(within(sidebar).getByRole('button', { name: /Student Progress/ }));
  await screen.findByTestId('learning-report');
  expect(window.location.hash).toBe('#progress');
  fireEvent.click(within(sidebar).getByRole('button', { name: /Overview/ }));
  expect(screen.queryByTestId('learning-report')).not.toBeInTheDocument();
  expect(screen.getByTestId('school-support')).toBeInTheDocument();
});

test('ignores a late roster response after leaving the progress section', async () => {
  let resolveRoster;
  getSchoolProgressStudents.mockReturnValueOnce(new Promise((resolve) => { resolveRoster = resolve; }));
  render(<SchoolDashboard session={session} onLogout={jest.fn()} />);
  fireEvent.click(within(screen.getByRole('navigation')).getByRole('button', { name: /Overview/ }));
  await act(async () => { resolveRoster({ students, classes: ['Class 8'] }); });
  expect(screen.queryByTestId('learning-report')).not.toBeInTheDocument();
  expect(getSchoolStudentLearningScore).not.toHaveBeenCalled();
});

test('real shared views render learning scores and exam results and discard a previous student’s late response', async () => {
  const StudentProgress = jest.requireActual('./StudentProgress').default;
  const StudentReportCard = jest.requireActual('./StudentReportCard').default;
  let resolveOldScore;
  getSchoolStudentLearningScore.mockImplementation((id) => id === 'asha'
    ? new Promise((resolve) => { resolveOldScore = resolve; })
    : Promise.resolve({ success: true, hasData: true, score: 720, maxScore: 1000 }));
  getSchoolStudentReportCards.mockResolvedValue({
    success: true,
    reportCards: [{
      examId: 'term-1', examName: 'Term 1', className: 'Class 9', total: 85, maxTotal: 100,
      percentage: 85, grade: 'A', rank: null, toppers: [],
      subjects: [{ subject: 'Science', marks: 85, maxMarks: 100, percentage: 85, grade: 'A', remarks: 'Good understanding' }]
    }],
    pending: [{ examId: 'term-2', examName: 'Term 2', entered: 1, total: 2, missingSubjects: ['Mathematics'] }]
  });
  const report = (id, name) => (
    <div key={id}>
      <StudentProgress studentId={id} greetingName={name} fetchFn={getSchoolStudentLearningScore} />
      <StudentReportCard embedded studentId={id} greetingName={name} fetchFn={() => getSchoolStudentReportCards(id)} />
    </div>
  );
  const { rerender } = render(report('asha', 'Asha'));
  rerender(report('banu', 'Banu'));
  expect(await screen.findByRole('heading', { name: 'My Learning Report' })).toBeInTheDocument();
  expect(screen.getByText('720')).toBeInTheDocument();
  expect(await screen.findByRole('heading', { name: 'REPORT CARD' })).toBeInTheDocument();
  expect(screen.getByText(/waiting for Mathematics/)).toBeInTheDocument();
  await act(async () => { resolveOldScore({ success: true, hasData: true, score: 111, maxScore: 1000 }); });
  expect(screen.queryByText('111')).not.toBeInTheDocument();
  expect(screen.getByText('720')).toBeInTheDocument();
  expect(screen.getByText('Banu', { selector: 'strong' })).toBeInTheDocument();
});
