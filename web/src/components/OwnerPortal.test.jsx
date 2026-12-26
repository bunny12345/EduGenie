import React from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import OwnerPortal from './OwnerPortal';
import RoleGateway from './RoleGateway';
import { createOwnerClient } from '../ownerAuthClient';
import {
  getOwnerAccess,
  schoolRegisterRequestOtp,
  schoolRegisterVerifyOtp,
  requestSchoolPhoneCode,
  verifySchoolPhoneCode,
  listOwnerSchools,
  listOwnerSchoolTokenUsage,
  updateOwnerSchool,
  deleteOwnerSchool,
  ownerCurriculumRequest,
  ownerCurriculumPdf,
  listSupportTickets,
  listSchoolEnquiries
} from '../api';

jest.mock('../ownerAuthClient', () => ({ createOwnerClient: jest.fn() }));
jest.mock('../api', () => ({
  getOwnerAccess: jest.fn(),
  schoolRegisterRequestOtp: jest.fn(),
  schoolRegisterVerifyOtp: jest.fn(),
  requestSchoolPhoneCode: jest.fn(),
  verifySchoolPhoneCode: jest.fn(),
  listOwnerSchools: jest.fn(),
  listOwnerSchoolTokenUsage: jest.fn(),
  updateOwnerSchool: jest.fn(),
  deleteOwnerSchool: jest.fn(),
  ownerCurriculumRequest: jest.fn(),
  ownerCurriculumPdf: jest.fn(),
  listSupportTickets: jest.fn(),
  listSchoolEnquiries: jest.fn(),
}));

let client;
beforeEach(() => {
  jest.clearAllMocks();
  sessionStorage.clear();
  window.history.replaceState(null, '', '/owner');
  jest.spyOn(window, 'scrollTo').mockImplementation(() => {});
  client = { auth: {
    signInWithPassword: jest.fn().mockResolvedValue({
      data: { session: { access_token: 'password-only-token', expires_at: Math.floor(Date.now() / 1000) + 3600 } },
      error: null,
    }),
    signOut: jest.fn().mockResolvedValue({ error: null }),
    mfa: {
      listFactors: jest.fn().mockResolvedValue({ data: { totp: [{ id: 'existing-factor', status: 'verified' }], all: [] }, error: null }),
      enroll: jest.fn().mockResolvedValue({ data: { id: 'new-factor', totp: { qr_code: 'data:image/svg+xml;utf-8,<svg />' } }, error: null }),
      unenroll: jest.fn().mockResolvedValue({ error: null }),
      challengeAndVerify: jest.fn().mockResolvedValue({
        data: { access_token: 'mfa-token', refresh_token: 'refresh-1', expires_in: 3600 }, error: null,
      }),
    },
    refreshSession: jest.fn().mockImplementation(async ({ refresh_token: token }) => ({
      data: { session: { access_token: 'mfa-token', refresh_token: `${token}-next`, expires_in: 3600, expires_at: Math.floor(Date.now() / 1000) + 3600 } },
      error: null,
    })),
  } };
  createOwnerClient.mockReturnValue(client);
  getOwnerAccess.mockImplementation(async (token) => ({ success: true, mfaVerified: token === 'mfa-token' }));
  listOwnerSchools.mockResolvedValue({ schools: [] });
  listOwnerSchoolTokenUsage.mockResolvedValue({ usage: [] });
  listSupportTickets.mockResolvedValue({ tickets: [], nextOffset: null });
  listSchoolEnquiries.mockResolvedValue({ enquiries: [], nextOffset: null });
  requestSchoolPhoneCode.mockResolvedValue({ success: true, challengeId: 'school-sms', resendAfter: 60 });
  verifySchoolPhoneCode.mockResolvedValue({
    success: true, verificationId: 'school-phone-proof', phone: '+919876543210', expiresAt: new Date(Date.now() + 600000).toISOString()
  });
  });

  afterEach(() => {
    window.scrollTo.mockRestore();
  });

async function login() {
  fireEvent.change(screen.getByLabelText('Owner email'), { target: { value: 'owner@example.test' } });
  fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'test-password-only' } });
  fireEvent.click(screen.getByRole('button', { name: 'Owner sign in' }));
  await screen.findByLabelText('Authenticator code');
}

async function verify({ openRegistration = true } = {}) {
  fireEvent.change(screen.getByLabelText('Authenticator code'), { target: { value: '123456' } });
  fireEvent.click(screen.getByRole('button', { name: 'Verify & continue' }));
  await screen.findByRole('heading', { name: 'Welcome, Admin' });
  if (openRegistration) fireEvent.click(screen.getByRole('button', { name: 'Register school' }));
}

test('verified owner opens the shared syllabus library and publishes a text unit', async () => {
  ownerCurriculumRequest.mockResolvedValue({ success: true, units: [] });
  render(<OwnerPortal />);
  await login();
  await verify({ openRegistration: false });
  fireEvent.click(screen.getByRole('button', { name: 'Curriculum Upload' }));
  fireEvent.change(screen.getByLabelText('Syllabus'), { target: { value: 'CBSE' } });
  fireEvent.click(screen.getByRole('button', { name: 'Open syllabus library' }));
  await screen.findByText('No units have been published here yet.');
  expect(ownerCurriculumRequest).toHaveBeenCalledWith('mfa-token', '', { syllabus: 'CBSE' });
  fireEvent.change(screen.getByLabelText('Class'), { target: { value: 'Class 6' } });
  fireEvent.change(screen.getByLabelText('Subject'), { target: { value: 'Computing' } });
  fireEvent.change(screen.getByLabelText('Upload type'), { target: { value: 'unit-text' } });
  fireEvent.change(screen.getByLabelText('Unit title'), { target: { value: 'Algorithms' } });
  fireEvent.change(screen.getByLabelText('Paste Unit text (up to 1 MB)'), { target: { value: 'An algorithm is a set of instructions.' } });
  fireEvent.click(screen.getByRole('button', { name: 'Publish curriculum' }));
  expect(await screen.findByRole('status')).toHaveTextContent('Curriculum published');
  expect(ownerCurriculumRequest).toHaveBeenCalledWith('mfa-token', 'unit-text', {}, {
    syllabus: 'CBSE', className: 'Class 6', subject: 'Computing', title: 'Algorithms',
    text: 'An algorithm is a set of instructions.',
  });
});

test.each(['expired', 'interrupted'])('a multi-unit preview shows continuation numbers and is discarded after an %s publish', async (outcome) => {
  URL.createObjectURL = jest.fn(() => 'blob:preview');
  URL.revokeObjectURL = jest.fn();
  ownerCurriculumRequest.mockResolvedValue({ success: true, units: [] });
  ownerCurriculumPdf.mockImplementation(async (token, mode) => {
    if (mode === 'preview') return { previewId: 'p1', lessons: [{ title: 'Tangents', startPage: 7, endPage: 36, lessonNumber: 8 }], excludedPages: [] };
    if (outcome === 'expired') throw new Error('This PDF preview is not available. Analyse the PDF again.');
    throw Object.assign(new Error('The PDF processing connection was interrupted. Refresh the curriculum before retrying.'), { curriculumStatusUnknown: true });
  });
  render(<OwnerPortal />);
  await login();
  await verify({ openRegistration: false });
  fireEvent.click(screen.getByRole('button', { name: 'Curriculum Upload' }));
  fireEvent.change(screen.getByLabelText('Syllabus'), { target: { value: 'CBSE' } });
  fireEvent.click(screen.getByRole('button', { name: 'Open syllabus library' }));
  await screen.findByText('No units have been published here yet.');
  fireEvent.change(screen.getByLabelText('Class'), { target: { value: 'Class 10' } });
  fireEvent.change(screen.getByLabelText('Subject'), { target: { value: 'Mathematics' } });
  fireEvent.change(screen.getByLabelText('Upload type'), { target: { value: 'preview' } });
  fireEvent.change(screen.getByLabelText('PDF file (up to 100 MiB)'), { target: { files: [new File(['%PDF-'], 'part2.pdf', { type: 'application/pdf' })] } });
  fireEvent.click(screen.getByRole('button', { name: 'Analyse PDF' }));
  const unit = await screen.findByText(/Tangents/);
  expect(unit.closest('li')).toHaveAttribute('value', '8');
  fireEvent.click(screen.getByLabelText('I reviewed the units and page ranges.'));
  const reads = ownerCurriculumRequest.mock.calls.length;
  fireEvent.click(screen.getByRole('button', { name: 'Publish curriculum' }));
  expect(await screen.findByText(outcome === 'expired' ? /no longer available/ : /connection was interrupted/)).toBeInTheDocument();
  if (outcome === 'interrupted') expect(ownerCurriculumRequest.mock.calls.length).toBe(reads + 1);
  expect(screen.queryByText(/Tangents/)).not.toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Analyse PDF' })).toBeEnabled();
});

test('choosing a class shows uploaded and still-empty subjects, the class library sits below, and refresh reloads', async () => {
  ownerCurriculumRequest.mockResolvedValue({ success: true, units: [
    { id: 'm1', subject: 'Mathematics', class_name: 'Class 10', title: 'Arithmetic', order_index: 1, documents: [{ id: 'd1' }] },
    { id: 'm2', subject: 'Mathematics', class_name: 'Class 10', title: 'Circles', order_index: 2, documents: [{ id: 'd2' }] },
    { id: 's1', subject: 'Science', class_name: 'Class 9', title: 'Matter', order_index: 1, documents: [] },
  ] });
  render(<OwnerPortal />);
  await login();
  await verify({ openRegistration: false });
  fireEvent.click(screen.getByRole('button', { name: 'Curriculum Upload' }));
  fireEvent.change(screen.getByLabelText('Syllabus'), { target: { value: 'Kerala State Board' } });
  fireEvent.click(screen.getByRole('button', { name: 'Open syllabus library' }));
  const library = await screen.findByRole('region', { name: 'Uploaded curriculum' });
  const form = screen.getByLabelText('Class').closest('form');
  expect(form.compareDocumentPosition(library) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(within(library).getByRole('button', { name: /Class 1\s*Empty/ })).toBeInTheDocument();
  expect(within(library).getByRole('button', { name: /Class 10\s*1 subject/ })).toBeInTheDocument();

  fireEvent.change(screen.getByLabelText('Class'), { target: { value: 'Class 10' } });
  const status = screen.getByLabelText('Class 10 upload status');
  fireEvent.click(within(status).getByRole('button', { name: /Mathematics\s*2 units/ }));
  expect(screen.getByLabelText('Subject')).toHaveValue('Mathematics');
  expect(screen.getByText(/Mathematics already has 2 units in Class 10/)).toBeInTheDocument();
  expect(within(status).getByText(/taught in other classes/)).toBeInTheDocument();
  expect(within(status).getByRole('button', { name: /English\s*empty/ })).toBeInTheDocument();
  expect(within(status).queryByRole('button', { name: /Mathematics\s*empty/ })).not.toBeInTheDocument();
  expect(within(status).getAllByRole('button', { name: /Science\s*empty/ })).toHaveLength(1);
  fireEvent.click(within(status).getByRole('button', { name: /Science\s*empty/ }));
  expect(screen.getByLabelText('Subject')).toHaveValue('Science');
  expect(within(library).getByRole('button', { name: /Class 10/ })).toHaveAttribute('aria-pressed', 'true');
  expect(within(library).getByText('Circles')).toBeInTheDocument();
  expect(within(library).queryByText('Matter')).not.toBeInTheDocument();

  const calls = ownerCurriculumRequest.mock.calls.length;
  fireEvent.click(screen.getByRole('button', { name: 'Refresh units' }));
  expect(await screen.findByText('Units refreshed.')).toBeInTheDocument();
  expect(ownerCurriculumRequest.mock.calls.length).toBe(calls + 1);
});

test('owner subject field suggests standard subjects and subjects already in the library', async () => {
  ownerCurriculumRequest.mockResolvedValue({ success: true, units: [
    { id: 'u1', subject: 'Robotics', class_name: 'Class 6', title: 'Sensors', order_index: 1, documents: [] },
  ] });
  render(<OwnerPortal />);
  await login();
  await verify({ openRegistration: false });
  fireEvent.click(screen.getByRole('button', { name: 'Curriculum Upload' }));
  fireEvent.change(screen.getByLabelText('Syllabus'), { target: { value: 'CBSE' } });
  fireEvent.click(screen.getByRole('button', { name: 'Open syllabus library' }));
  await screen.findByText('Sensors');
  expect(screen.getByLabelText('Subject')).toHaveAttribute('list');
  const options = screen.getAllByRole('option', { hidden: true }).map((option) => option.value);
  expect(options).toEqual(expect.arrayContaining(['Mathematics', 'Science', 'English', 'Robotics']));
  expect(options.filter((option) => option === 'Robotics')).toHaveLength(1);
});

async function verifySchoolMobile() {
  expect(screen.getByLabelText('School country code')).toHaveValue('IN');
  expect(screen.getByLabelText('School mobile number')).toBeRequired();
  fireEvent.change(screen.getByLabelText('School mobile number'), { target: { value: '9876543210' } });
  fireEvent.click(screen.getByRole('button', { name: 'Send SMS code' }));
  fireEvent.change(await screen.findByLabelText('SMS verification code'), { target: { value: '123456' } });
  fireEvent.click(screen.getByRole('button', { name: 'Verify number' }));
  await screen.findByText('Verified +919876543210');
}

test('owner password eye toggles visibility without submitting or changing the password', () => {
  render(<OwnerPortal />);
  const input = screen.getByLabelText('Password');
  fireEvent.change(input, { target: { value: 'test-password-only' } });
  expect(input).toHaveAttribute('type', 'password');
  fireEvent.click(screen.getByRole('button', { name: 'Show password' }));
  expect(input).toHaveAttribute('type', 'text');
  expect(input).toHaveValue('test-password-only');
  expect(screen.getByRole('button', { name: 'Hide password' })).toHaveAttribute('aria-pressed', 'true');
  fireEvent.click(screen.getByRole('button', { name: 'Hide password' }));
  expect(input).toHaveAttribute('type', 'password');
  expect(client.auth.signInWithPassword).not.toHaveBeenCalled();
});

test('school password eye toggles visibility and resets for the next registration', async () => {
  schoolRegisterRequestOtp.mockResolvedValue({ success: true });
  render(<OwnerPortal />);
  await login();
  await verify();
  const input = screen.getByLabelText('School password');
  fireEvent.change(input, { target: { value: 'school-password' } });
  expect(input).toHaveAttribute('type', 'password');
  expect(input).toHaveAttribute('minlength', '8');
  expect(input).toHaveAttribute('autocomplete', 'new-password');
  fireEvent.click(screen.getByRole('button', { name: 'Show school password' }));
  expect(input).toHaveAttribute('type', 'text');
  expect(input).toHaveValue('school-password');
  expect(schoolRegisterRequestOtp).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Hide school password' }));
  expect(input).toHaveAttribute('type', 'password');
  fireEvent.click(screen.getByRole('button', { name: 'Show school password' }));
  for (const [label, value] of [
    ['School name', 'Test school'], ['Location', 'City'], ['School email', 'school@example.test'],
  ]) fireEvent.change(screen.getByLabelText(label), { target: { value } });
  fireEvent.change(screen.getByLabelText('Syllabus'), { target: { value: 'CBSE' } });
  await verifySchoolMobile();
  fireEvent.click(screen.getByRole('button', { name: 'Send school verification code' }));
  await screen.findByLabelText('School email verification code');
  fireEvent.click(screen.getByRole('button', { name: 'Change details / request a new code' }));
  expect(screen.getByLabelText('School password')).toHaveAttribute('type', 'password');
  expect(screen.getByLabelText('School password')).toHaveValue('');
});

test('public gateway has only school login, not school registration', () => {
  render(<RoleGateway onLogin={jest.fn()} />);
  expect(screen.getByRole('heading', { name: 'School Login' })).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Register School' })).not.toBeInTheDocument();
  expect(screen.queryByLabelText('School Name')).not.toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Teacher' })).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Student' })).toBeInTheDocument();
});

test('configured owner enrolls TOTP on first sign-in before registering', async () => {
  client.auth.mfa.listFactors.mockResolvedValue({ data: { totp: [], all: [] }, error: null });
  render(<OwnerPortal />);
  await login();
  expect(screen.getByAltText('Scan to set up your owner authenticator')).toHaveAttribute('src', 'data:image/svg+xml;charset=utf-8,%3Csvg%20%2F%3E');
  expect(screen.queryByLabelText('School name')).not.toBeInTheDocument();
  await verify();
  expect(getOwnerAccess).toHaveBeenLastCalledWith('mfa-token');
});

test('non-owner cannot enroll MFA or reach registration', async () => {
  getOwnerAccess.mockRejectedValue(new Error('This account does not have owner access.'));
  render(<OwnerPortal />);
  fireEvent.change(screen.getByLabelText('Owner email'), { target: { value: 'other@example.test' } });
  fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'test-password-only' } });
  fireEvent.click(screen.getByRole('button', { name: 'Owner sign in' }));
  await screen.findByText('This account does not have owner access.');
  expect(client.auth.mfa.listFactors).not.toHaveBeenCalled();
  expect(client.auth.mfa.enroll).not.toHaveBeenCalled();
  expect(screen.queryByLabelText('School name')).not.toBeInTheDocument();
});

test('invalid MFA does not expose the registration form', async () => {
  client.auth.mfa.challengeAndVerify.mockResolvedValue({ data: null, error: new Error('Invalid authenticator code') });
  render(<OwnerPortal />);
  await login();
  fireEvent.change(screen.getByLabelText('Authenticator code'), { target: { value: '000000' } });
  fireEvent.click(screen.getByRole('button', { name: 'Verify & continue' }));
  await screen.findByRole('alert');
  expect(screen.queryByLabelText('School name')).not.toBeInTheDocument();
  expect(screen.queryByRole('navigation', { name: 'Owner tools' })).not.toBeInTheDocument();
  expect(listOwnerSchools).not.toHaveBeenCalled();
});

test('verified owner lands on a live overview and can open the existing inboxes in the same shell', async () => {
  listOwnerSchools.mockResolvedValue({
    schools: [
      { id: 'one', schoolName: 'North School', branch: 'Main', location: 'North', studentCount: 20, teacherCount: 3 },
      { id: 'two', schoolName: 'South School', branch: 'Main', location: 'South', studentCount: 14, teacherCount: 2 },
    ],
  });
  render(<OwnerPortal />);
  await login();
  expect(listOwnerSchools).not.toHaveBeenCalled();
  await verify({ openRegistration: false });
  const nav = screen.getByRole('navigation', { name: 'Owner tools' });
  expect(within(nav).getByRole('button', { name: 'Dashboard' })).toHaveAttribute('aria-current', 'page');
  expect(await screen.findByRole('rowheader', { name: /North School/ })).toBeInTheDocument();
  const stats = within(screen.getByRole('region', { name: 'School statistics' }));
  expect(stats.getByText('34')).toBeInTheDocument();
  expect(stats.getByText('5')).toBeInTheDocument();
  expect(listOwnerSchools).toHaveBeenCalledWith('mfa-token');

  fireEvent.click(within(nav).getByRole('button', { name: 'Support Inbox' }));
  expect(window.location.hash).toBe('#support-inbox');
  expect(listSupportTickets).toHaveBeenCalledWith(0, 'mfa-token', expect.any(AbortSignal));
  fireEvent.click(within(nav).getByRole('button', { name: 'School enquiries' }));
  expect(await screen.findByRole('heading', { name: 'Prospective schools' })).toBeInTheDocument();
  expect(listSchoolEnquiries).toHaveBeenCalledWith('mfa-token', 0, expect.any(AbortSignal));
  expect(within(nav).getByRole('button', { name: 'School enquiries' })).toHaveAttribute('aria-current', 'page');
  act(() => {
    window.history.replaceState(null, '', '/owner#register-school');
    window.dispatchEvent(new HashChangeEvent('hashchange'));
  });
  expect(screen.getByRole('heading', { name: 'Register a school' })).toBeInTheDocument();
});

test('an unavailable overview shows a retry without reporting zero schools', async () => {
  listOwnerSchools.mockRejectedValueOnce(new Error('Could not load registered schools.'));
  render(<OwnerPortal />);
  await login();
  await verify({ openRegistration: false });
  expect(await screen.findByRole('alert')).toHaveTextContent('Could not load registered schools.');
  expect(screen.queryByText('No schools have been registered yet.')).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Retry overview' }));
  expect(await screen.findByText('No schools have been registered yet.')).toBeInTheDocument();
});

test('opening Registered schools while the overview is pending shares the directory request', async () => {
  let finish;
  listOwnerSchools.mockImplementation(() => new Promise((resolve) => { finish = resolve; }));
  render(<OwnerPortal />);
  await login();
  await verify({ openRegistration: false });
  await waitFor(() => expect(listOwnerSchools).toHaveBeenCalledTimes(1));
  fireEvent.click(screen.getByRole('button', { name: 'Registered schools' }));
  await waitFor(() => expect(listOwnerSchoolTokenUsage).toHaveBeenCalled());
  expect(listOwnerSchools).toHaveBeenCalledTimes(1);
  await act(async () => finish({ schools: [{ id: 'shared', schoolName: 'Shared School' }] }));
  expect(await screen.findByRole('heading', { name: 'Shared School' })).toBeInTheDocument();
});

test('school directory matches token totals by school, sorts by usage, and supports search', async () => {
  listOwnerSchools.mockResolvedValue({ schools: [
    { id: 'one', schoolName: 'North School' },
    { id: 'two', schoolName: 'South School', location: 'Riverside' },
    { id: 'three', schoolName: 'West School' },
  ] });
  listOwnerSchoolTokenUsage.mockResolvedValue({ usage: [
    { schoolId: 'two', inputTokens: 700, outputTokens: 300 },
    { schoolId: 'one', inputTokens: 35, outputTokens: 15 },
  ] });
  render(<OwnerPortal />);
  await login();
  await verify({ openRegistration: false });
  fireEvent.click(screen.getByRole('button', { name: 'Registered schools' }));
  const south = within(await screen.findByRole('group', { name: 'South School token usage' }));
  expect(south.getByText('1,000')).toBeInTheDocument();
  expect(south.getByText('700 input · 300 output')).toBeInTheDocument();
  expect(within(screen.getByRole('group', { name: 'North School token usage' })).getByText('50')).toBeInTheDocument();
  expect(within(screen.getByRole('group', { name: 'West School token usage' })).getByText('0')).toBeInTheDocument();
  expect(listOwnerSchoolTokenUsage).toHaveBeenCalledWith('mfa-token');
  fireEvent.change(screen.getByLabelText('Sort by'), { target: { value: 'usage' } });
  expect(screen.getAllByRole('heading', { level: 3 }).map((node) => node.textContent)).toEqual(['South School', 'North School', 'West School']);
  fireEvent.change(screen.getByLabelText('Search schools'), { target: { value: 'riverside' } });
  expect(screen.getByRole('heading', { name: 'South School' })).toBeInTheDocument();
  expect(screen.queryByRole('heading', { name: 'North School' })).not.toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Edit' })).toBeEnabled();
});

test('unavailable token data does not block the directory or show a false zero', async () => {
  listOwnerSchools.mockResolvedValue({ schools: [{ id: 'one', schoolName: 'North School' }] });
  listOwnerSchoolTokenUsage.mockRejectedValueOnce(new Error('School token usage is unavailable.'));
  render(<OwnerPortal />);
  await login();
  await verify({ openRegistration: false });
  fireEvent.click(screen.getByRole('button', { name: 'Registered schools' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('School token usage is unavailable.');
  const usage = within(await screen.findByRole('group', { name: 'North School token usage' }));
  expect(usage.getByText('—')).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Edit' })).toBeEnabled();
  fireEvent.click(screen.getByRole('button', { name: 'Retry token usage' }));
  expect(await usage.findByText('0')).toBeInTheDocument();
});

test('owner school management expands delete inline and requires the exact school-name phrase', async () => {
  listOwnerSchools.mockResolvedValue({
    success: true,
    schools: [{
      id: 'owner-test-school-id',
      email: 'test@example.test',
      schoolName: 'Owner Test School',
      branch: 'Main',
      location: 'Test City',
      phone: '+919876543210',
      teacherCount: 1,
      studentCount: 1
    }]
  });
  render(<OwnerPortal />);
  await login();
  await verify();
  fireEvent.click(screen.getByRole('button', { name: 'Registered schools' }));
  await screen.findByRole('heading', { name: 'Owner Test School' });
  fireEvent.click(screen.getByRole('button', { name: 'Delete permanently' }));
  expect(screen.getByText(/Permanent deletion warning/)).toBeInTheDocument();
  const confirmation = screen.getByLabelText(/delete Owner Test School permanently/i);
  const submit = screen.getAllByRole('button', { name: 'Delete permanently' }).find((button) => button.disabled);
  expect(submit).toBeDisabled();
  fireEvent.change(confirmation, { target: { value: 'delete permanently' } });
  expect(submit).toBeDisabled();
  fireEvent.change(confirmation, { target: { value: 'delete Owner Test School permanently' } });
  expect(submit).toBeEnabled();
  fireEvent.change(confirmation, { target: { value: 'Delete This Never' } });
  expect(deleteOwnerSchool).not.toHaveBeenCalled();
});

test('owner school management opens Edit inline and closes it on the selected school', async () => {
  listOwnerSchools.mockResolvedValue({
    success: true,
    schools: [{
      id: 'owner-edit-school-id',
      email: 'edit@example.test',
      schoolName: 'Owner Edit School',
      branch: 'Main',
      location: 'Test City',
      phone: '+919876543210',
      teacherCount: 2,
      studentCount: 3
    }]
  });
  render(<OwnerPortal />);
  await login();
  await verify();
  fireEvent.click(screen.getByRole('button', { name: 'Registered schools' }));
  await screen.findByRole('heading', { name: 'Owner Edit School' });
  fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
  expect(screen.getByText('Edit school')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Close' }));
  expect(screen.queryByText('Edit school')).not.toBeInTheDocument();
});

test('MFA owner must verify both school mobile and email and stays in the owner portal', async () => {
  schoolRegisterRequestOtp.mockResolvedValue({ success: true });
  schoolRegisterVerifyOtp.mockResolvedValue({ success: true, school: { schoolName: 'Test school' } });
  render(<OwnerPortal />);
  await login();
  await verify();
  for (const [label, value] of [
    ['School name', 'Test school'], ['Branch', 'Main'], ['Location', 'City'],
    ['School email', 'school@example.test'], ['School password', 'school-password'],
  ]) fireEvent.change(screen.getByLabelText(label), { target: { value } });
  expect(screen.getByLabelText('Syllabus')).toBeRequired();
  expect(screen.getByRole('button', { name: 'Send school verification code' })).toBeDisabled();
  await verifySchoolMobile();
  fireEvent.click(screen.getByRole('button', { name: 'Send school verification code' }));
  expect(schoolRegisterRequestOtp).not.toHaveBeenCalled();
  fireEvent.change(screen.getByLabelText('Syllabus'), { target: { value: 'Kerala State Board' } });
  expect(requestSchoolPhoneCode).toHaveBeenCalledWith({ role: 'school', country: 'IN', phone: '+919876543210' }, 'mfa-token');
  fireEvent.click(screen.getByRole('button', { name: 'Send school verification code' }));
  await screen.findByLabelText('School email verification code');
  expect(schoolRegisterRequestOtp).toHaveBeenCalledWith(expect.objectContaining({ email: 'school@example.test', phone: '+919876543210', country: 'IN', syllabus: 'Kerala State Board' }), 'mfa-token');
  fireEvent.change(screen.getByLabelText('School email verification code'), { target: { value: '654321' } });
  fireEvent.click(screen.getByRole('button', { name: 'Verify & register school' }));
  await screen.findByText(/Test school was registered successfully/);
  expect(schoolRegisterVerifyOtp).toHaveBeenCalledWith('school@example.test', '654321', 'mfa-token', 'school-phone-proof');
  expect(screen.getByRole('button', { name: 'Owner sign out' })).toBeInTheDocument();
  expect(localStorage.getItem('AcademiX.session')).toBeNull();
  // MFA returns expires_in, not expires_at: the elevated session must not expire immediately.
  expect(await screen.findByLabelText('School name')).toBeInTheDocument();
});

test('owner can add a custom syllabus to an existing school', async () => {
  const school = { id: 'legacy', email: 'legacy@example.test', schoolName: 'Legacy School', branch: 'Main', location: 'City', phone: null };
  listOwnerSchools.mockResolvedValueOnce({ schools: [school] }).mockResolvedValueOnce({ schools: [school] })
    .mockResolvedValue({ schools: [{ ...school, syllabus: 'Special State Board' }] });
  updateOwnerSchool.mockResolvedValue({ success: true, school: { ...school, syllabus: 'Special State Board' } });
  render(<OwnerPortal />);
  await login();
  await verify();
  fireEvent.click(screen.getByRole('button', { name: 'Registered schools' }));
  await screen.findByRole('heading', { name: 'Legacy School' });
  fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
  const editForm = within(screen.getByRole('form', { name: 'Edit Legacy School' }));
  fireEvent.change(editForm.getByLabelText('Syllabus'), { target: { value: '__other__' } });
  fireEvent.change(editForm.getByLabelText('Specify syllabus'), { target: { value: '   ' } });
  fireEvent.submit(screen.getByRole('form', { name: 'Edit Legacy School' }));
  expect(updateOwnerSchool).not.toHaveBeenCalled();
  fireEvent.change(editForm.getByLabelText('Specify syllabus'), { target: { value: 'Special State Board' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
  await screen.findByText(/Legacy School was updated successfully/);
  expect(updateOwnerSchool).toHaveBeenCalledWith('legacy', expect.objectContaining({ syllabus: 'Special State Board' }), 'mfa-token');
  expect(await screen.findByText('Special State Board')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
  expect(within(screen.getByRole('form', { name: 'Edit Legacy School' })).getByLabelText('Specify syllabus')).toHaveValue('Special State Board');
});

test('sign out clears the owner page without touching the regular portal session', async () => {
  const portalSession = JSON.stringify({ role: 'school_admin', token: 'existing-portal-token' });
  localStorage.setItem('AcademiX.session', portalSession);
  try {
    render(<OwnerPortal />);
    await login();
    await verify();
    fireEvent.click(screen.getByRole('button', { name: 'Owner sign out' }));
    expect(await screen.findByRole('button', { name: 'Owner sign in' })).toBeInTheDocument();
    expect(screen.queryByLabelText('School name')).not.toBeInTheDocument();
    expect(localStorage.getItem('AcademiX.session')).toBe(portalSession);
  } finally {
    localStorage.removeItem('AcademiX.session');
  }
});

test('a refresh keeps the verified owner signed in on the same section until sign-out', async () => {
  const { unmount } = render(<OwnerPortal />);
  await login();
  await verify({ openRegistration: false });
  fireEvent.click(within(screen.getByRole('navigation', { name: 'Owner tools' })).getByRole('button', { name: 'School enquiries' }));
  unmount();
  getOwnerAccess.mockClear();

  render(<OwnerPortal />);
  expect(await screen.findByRole('heading', { name: 'Prospective schools' })).toBeInTheDocument();
  expect(screen.queryByLabelText('Owner email')).not.toBeInTheDocument();
  expect(getOwnerAccess).toHaveBeenCalledWith('mfa-token');
  fireEvent.click(screen.getByRole('button', { name: 'Owner sign out' }));
  expect(await screen.findByRole('button', { name: 'Owner sign in' })).toBeInTheDocument();
  expect(sessionStorage.getItem('AcademiX.ownerSession')).toBeNull();
});

test('a restored owner session that the server rejects returns to sign-in', async () => {
  sessionStorage.setItem('AcademiX.ownerSession', JSON.stringify({
    access_token: 'revoked-token', expires_at: Math.floor(Date.now() / 1000) + 3600, user: { email: 'owner@example.test' },
  }));
  getOwnerAccess.mockRejectedValue(Object.assign(new Error('Owner session expired or invalid. Sign in again.'), { status: 401 }));
  render(<OwnerPortal />);
  expect(await screen.findByRole('button', { name: 'Owner sign in' })).toBeInTheDocument();
  expect(screen.getByRole('alert')).toHaveTextContent('Owner session expired or invalid.');
  expect(sessionStorage.getItem('AcademiX.ownerSession')).toBeNull();
});

test('switching owner sections keeps an opened section where it was left', async () => {
  ownerCurriculumRequest.mockResolvedValue({ success: true, units: [] });
  render(<OwnerPortal />);
  await login();
  await verify({ openRegistration: false });
  const nav = within(screen.getByRole('navigation', { name: 'Owner tools' }));
  fireEvent.click(nav.getByRole('button', { name: 'Curriculum Upload' }));
  fireEvent.change(screen.getByLabelText('Syllabus'), { target: { value: 'CBSE' } });
  fireEvent.click(screen.getByRole('button', { name: 'Open syllabus library' }));
  await screen.findByText('No units have been published here yet.');
  fireEvent.click(nav.getByRole('button', { name: 'Dashboard' }));
  expect(screen.queryByText('No units have been published here yet.')).not.toBeVisible();
  fireEvent.click(nav.getByRole('button', { name: 'Curriculum Upload' }));
  expect(screen.getByText('No units have been published here yet.')).toBeVisible();
  expect(ownerCurriculumRequest).toHaveBeenCalledTimes(2);
  expect(ownerCurriculumRequest).toHaveBeenCalledWith('mfa-token', 'diagrams', { syllabus: 'CBSE' });
  expect(listOwnerSchools).toHaveBeenCalledTimes(1);
});

test('an active owner stays signed in past token expiry, and an idle hour signs out', async () => {
  jest.useFakeTimers();
  try {
    render(<OwnerPortal />);
    await login();
    await verify({ openRegistration: false });
    for (let minute = 0; minute < 130; minute += 10) {
      await act(async () => { jest.advanceTimersByTime(10 * 60 * 1000); });
      fireEvent.keyDown(window, { key: 'Shift' });
    }
    expect(client.auth.refreshSession).toHaveBeenCalledWith({ refresh_token: 'refresh-1' });
    expect(client.auth.refreshSession).toHaveBeenCalledWith({ refresh_token: 'refresh-1-next' });
    expect(screen.getByRole('heading', { name: 'Welcome, Admin' })).toBeInTheDocument();
    expect(JSON.parse(sessionStorage.getItem('AcademiX.ownerSession')).refresh_token).toBe('refresh-1-next-next');

    for (let minute = 0; minute < 61; minute += 1) {
      await act(async () => { jest.advanceTimersByTime(60 * 1000); });
    }
    expect(screen.getByRole('button', { name: 'Owner sign in' })).toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent('an hour of inactivity');
    expect(sessionStorage.getItem('AcademiX.ownerSession')).toBeNull();
  } finally {
    jest.useRealTimers();
  }
});

test('a refresh after the token expired renews it before opening the dashboard', async () => {
  sessionStorage.setItem('AcademiX.ownerSession', JSON.stringify({
    access_token: 'old-token', refresh_token: 'stored-refresh', expires_at: Math.floor(Date.now() / 1000) - 60,
    last_activity: Date.now() - 5 * 60 * 1000, user: { email: 'owner@example.test' },
  }));
  render(<OwnerPortal />);
  expect(await screen.findByRole('heading', { name: 'Welcome, Admin' })).toBeInTheDocument();
  expect(client.auth.refreshSession).toHaveBeenCalledWith({ refresh_token: 'stored-refresh' });
  expect(listOwnerSchools).toHaveBeenCalledWith('mfa-token');
  expect(listOwnerSchools).not.toHaveBeenCalledWith('old-token');
});

test('a stored session idle for an hour is not restored', () => {
  sessionStorage.setItem('AcademiX.ownerSession', JSON.stringify({
    access_token: 'mfa-token', refresh_token: 'stored-refresh', expires_at: Math.floor(Date.now() / 1000) + 3000,
    last_activity: Date.now() - 61 * 60 * 1000,
  }));
  render(<OwnerPortal />);
  expect(screen.getByRole('button', { name: 'Owner sign in' })).toBeInTheDocument();
  expect(client.auth.refreshSession).not.toHaveBeenCalled();
});

test('an owner session that cannot be renewed requires a fresh login and MFA', async () => {
  client.auth.refreshSession.mockResolvedValue({ data: { session: null }, error: Object.assign(new Error('Invalid Refresh Token'), { status: 400 }) });
  jest.useFakeTimers();
  try {
    render(<OwnerPortal />);
    await login();
    await verify();
    await act(async () => { jest.advanceTimersByTime(3600 * 1000); });
    expect(screen.getByRole('button', { name: 'Owner sign in' })).toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent('Your owner session expired.');
    expect(screen.queryByLabelText('School name')).not.toBeInTheDocument();
  } finally {
    jest.useRealTimers();
  }
});

test('owner uploads an optional question bank for a subject, sees it listed and can remove it', async () => {
  const banks = [{ id: 'b1', className: 'Class 10', subject: 'Mathematics', fileName: 'maths-bank.pdf', status: 'completed', questionCount: 120, errorMessage: null }];
  const units = [{ id: 'm1', subject: 'Mathematics', class_name: 'Class 10', title: 'Arithmetic', order_index: 1, documents: [{ id: 'd1' }] }];
  let current = [];
  ownerCurriculumRequest.mockImplementation(async (token, action) => action === 'delete-question-bank' ? (current = [], { success: true }) : { success: true, units, questionBanks: current });
  ownerCurriculumPdf.mockImplementation(async () => { current = banks; return { success: true, questionBank: { id: 'b1', questionCount: 120 } }; });
  render(<OwnerPortal />);
  await login();
  await verify({ openRegistration: false });
  fireEvent.click(screen.getByRole('button', { name: 'Curriculum Upload' }));
  fireEvent.change(screen.getByLabelText('Syllabus'), { target: { value: 'CBSE' } });
  fireEvent.click(screen.getByRole('button', { name: 'Open syllabus library' }));
  await screen.findByText('Arithmetic');
  expect(screen.getByText('No whole-subject question bank. Add one for this subject or choose a Unit below.')).toBeInTheDocument();

  fireEvent.click(screen.getByRole('button', { name: 'Add question bank for whole subject' }));
  expect(screen.getByLabelText('Upload type')).toHaveValue('question-bank');
  expect(screen.getByLabelText('Class')).toHaveValue('Class 10');
  expect(screen.getByLabelText('Subject')).toHaveValue('Mathematics');
  expect(screen.queryByLabelText('Unit title')).not.toBeInTheDocument();
  fireEvent.change(screen.getByLabelText('Question bank PDF (up to 100 MiB)'), { target: { files: [new File(['%PDF-'], 'maths-bank.pdf', { type: 'application/pdf' })] } });
  fireEvent.click(screen.getByRole('button', { name: 'Upload question bank' }));
  expect(await screen.findByText('maths-bank.pdf')).toBeInTheDocument();
  expect(ownerCurriculumPdf).toHaveBeenCalledWith('mfa-token', 'question-bank', { syllabus: 'CBSE', className: 'Class 10', subject: 'Mathematics' }, expect.any(File));
  expect(screen.getByText(/120 questions/)).toBeInTheDocument();

  fireEvent.click(screen.getByRole('button', { name: 'Remove question bank' }));
  fireEvent.click(screen.getByRole('button', { name: 'Confirm question bank removal' }));
  expect(await screen.findByText('Question bank removed.')).toBeInTheDocument();
  expect(ownerCurriculumRequest).toHaveBeenCalledWith('mfa-token', 'delete-question-bank', {}, { syllabus: 'CBSE', bankId: 'b1' });
  await waitFor(() => expect(screen.queryByText('maths-bank.pdf')).not.toBeInTheDocument());
  expect(screen.getByText('No whole-subject question bank. Add one for this subject or choose a Unit below.')).toBeInTheDocument();
});

test('an owner can attach a question bank only to a chosen Unit', async () => {
  const units = [
    { id: 'm1', subject: 'Mathematics', class_name: 'Class 10', title: 'Algebra', order_index: 1, documents: [] },
    { id: 'm2', subject: 'Mathematics', class_name: 'Class 10', title: 'Geometry', order_index: 2, documents: [] },
  ];
  ownerCurriculumRequest.mockResolvedValue({ success: true, units, questionBanks: [] });
  ownerCurriculumPdf.mockResolvedValue({ success: true, questionBank: { id: 'b1', questionCount: 12 } });
  render(<OwnerPortal />);
  await login();
  await verify({ openRegistration: false });
  fireEvent.click(screen.getByRole('button', { name: 'Curriculum Upload' }));
  fireEvent.change(screen.getByLabelText('Syllabus'), { target: { value: 'CBSE' } });
  fireEvent.click(screen.getByRole('button', { name: 'Open syllabus library' }));
  await screen.findByText('Algebra');
  fireEvent.click(screen.getAllByRole('button', { name: 'Add question bank for this Unit' })[1]);
  expect(screen.getByLabelText('Question bank scope')).toHaveValue('m2');
  fireEvent.change(screen.getByLabelText('Question bank source'), { target: { value: 'text' } });
  fireEvent.change(screen.getByLabelText('Paste question-bank text (up to 100 KB)'), {
    target: { value: '1. Solve 2x + 3 = 11. Answer: x = 4.' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Add pasted questions' }));
  expect(ownerCurriculumRequest).toHaveBeenCalledWith('mfa-token', 'question-bank-text', {}, {
    syllabus: 'CBSE', className: 'Class 10', subject: 'Mathematics', unitId: 'm2',
    text: '1. Solve 2x + 3 = 11. Answer: x = 4.',
  });
  expect(await screen.findByText('Question bank added. Sam is now placing its questions under each concept in the background.')).toBeInTheDocument();
});

test('an owner previews, concept-links and approves an extracted Unit diagram', async () => {
  const units = [
    { id: 'maths-unit', subject: 'Mathematics', class_name: 'Class 10', title: 'Arithmetic Sequences', order_index: 1, documents: [] },
  ];
  const diagramLibrary = {
    sources: [],
    diagrams: [{
      id: 'diagram-1', sourceId: 'source-1', pageNumber: 3, description: 'Circle with a marked angle',
      status: 'pending', lessonId: 'maths-unit', sourceKind: 'unit_document', sourceName: 'arithmetic.pdf',
    }],
  };
  let finishQueue;
  ownerCurriculumRequest.mockImplementation(async (_token, action) => {
    if (action === 'diagrams') return new Promise((resolve) => { finishQueue = resolve; });
    if (action === 'diagram-preview') return { success: true, imageDataUrl: 'data:image/png;base64,iVBORw0KGgo=', concepts: ['Arithmetic Sequences'] };
    return { success: true, units, questionBanks: [] };
  });
  render(<OwnerPortal />);
  await login();
  await verify({ openRegistration: false });
  fireEvent.click(screen.getByRole('button', { name: 'Curriculum Upload' }));
  fireEvent.change(screen.getByLabelText('Syllabus'), { target: { value: 'CBSE' } });
  fireEvent.click(screen.getByRole('button', { name: 'Open syllabus library' }));

  expect(await screen.findByText('Arithmetic Sequences')).toBeInTheDocument();
  expect(screen.queryByText('Circle with a marked angle')).not.toBeInTheDocument();
  await act(async () => finishQueue({ success: true, diagramLibrary }));
  expect(await screen.findByText('Circle with a marked angle')).toBeInTheDocument();
  expect(screen.queryByLabelText('Mastery Path concept')).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Preview crop' }));
  expect(await screen.findByAltText('Extracted diagram from page 3')).toHaveAttribute('src', 'data:image/png;base64,iVBORw0KGgo=');
  fireEvent.change(screen.getByLabelText('Mastery Path concept'), { target: { value: 'Arithmetic Sequences' } });
  fireEvent.click(screen.getByRole('button', { name: 'Approve and link' }));
  await waitFor(() => expect(ownerCurriculumRequest).toHaveBeenCalledWith('mfa-token', 'diagram-review', {}, {
    syllabus: 'CBSE', diagramId: 'diagram-1', status: 'approved', lessonId: 'maths-unit',
    conceptTitle: 'Arithmetic Sequences', bankItemId: undefined,
  }));
  await waitFor(() => expect(ownerCurriculumRequest.mock.calls.filter(([, action]) => action === 'diagrams')).toHaveLength(2));
  expect(ownerCurriculumRequest.mock.calls.filter(([, action]) => action === '')).toHaveLength(1);
  await act(async () => finishQueue({ success: true, diagramLibrary: { sources: [], diagrams: [] } }));
});

test('an owner can inspect and remove an approved diagram', async () => {
  const diagramLibrary = {
    sources: [],
    diagrams: [{
      id: 'diagram-approved', pageNumber: 4, description: 'Circle diagram', status: 'approved',
      lessonId: 'maths-unit', conceptTitle: 'Angles', sourceKind: 'unit_document', sourceName: 'circles.pdf',
    }],
  };
  ownerCurriculumRequest.mockImplementation(async (_token, action) => {
    if (action === 'diagrams') return { success: true, diagramLibrary };
    if (action === 'diagram-preview') return { success: true, imageDataUrl: 'data:image/png;base64,iVBORw0KGgo=', concepts: ['Angles'] };
    return { success: true, units: [], questionBanks: [] };
  });
  render(<OwnerPortal />);
  await login();
  await verify({ openRegistration: false });
  fireEvent.click(screen.getByRole('button', { name: 'Curriculum Upload' }));
  fireEvent.change(screen.getByLabelText('Syllabus'), { target: { value: 'CBSE' } });
  fireEvent.click(screen.getByRole('button', { name: 'Open syllabus library' }));
  expect(await screen.findByText('Approved for students · Angles')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Preview crop' }));
  expect(await screen.findByLabelText('Mastery Path concept')).toHaveValue('Angles');
  fireEvent.click(screen.getByRole('button', { name: 'Reject' }));
  await waitFor(() => expect(ownerCurriculumRequest).toHaveBeenCalledWith('mfa-token', 'diagram-review', {}, {
    syllabus: 'CBSE', diagramId: 'diagram-approved', status: 'rejected',
  }));
});

test('diagram review can page through pending and approved results', async () => {
  ownerCurriculumRequest.mockImplementation(async (_token, action, target) => {
    if (action !== 'diagrams') return { success: true, units: [], questionBanks: [] };
    const second = target.diagramPage === 1;
    return { success: true, diagramLibrary: {
      sources: [], hasMore: !second, matchingError: second ? '' : 'Matching could not start.',
      diagrams: second
        ? [{ id: 'approved', pageNumber: 2, description: 'Approved circle', status: 'approved', sourceKind: 'unit_document', sourceName: 'unit.pdf' }]
        : [{ id: 'pending', pageNumber: 1, description: 'Pending circle', status: 'pending', sourceKind: 'unit_document', sourceName: 'unit.pdf' }],
    } };
  });
  render(<OwnerPortal />);
  await login();
  await verify({ openRegistration: false });
  fireEvent.click(screen.getByRole('button', { name: 'Curriculum Upload' }));
  fireEvent.change(screen.getByLabelText('Syllabus'), { target: { value: 'CBSE' } });
  fireEvent.click(screen.getByRole('button', { name: 'Open syllabus library' }));
  expect(await screen.findByText('Matching could not start.')).toHaveAttribute('role', 'alert');
  fireEvent.click(screen.getByRole('button', { name: 'Next diagrams' }));
  expect(await screen.findByText('Approved circle')).toBeInTheDocument();
  expect(ownerCurriculumRequest).toHaveBeenCalledWith('mfa-token', 'diagrams', { syllabus: 'CBSE', diagramPage: 1 });
  fireEvent.click(screen.getByRole('button', { name: 'Previous diagrams' }));
  expect(await screen.findByText('Pending circle')).toBeInTheDocument();
});

test('publishing a unit offers the optional question bank for that subject', async () => {
  ownerCurriculumRequest.mockResolvedValue({ success: true, units: [] });
  render(<OwnerPortal />);
  await login();
  await verify({ openRegistration: false });
  fireEvent.click(screen.getByRole('button', { name: 'Curriculum Upload' }));
  fireEvent.change(screen.getByLabelText('Syllabus'), { target: { value: 'CBSE' } });
  fireEvent.click(screen.getByRole('button', { name: 'Open syllabus library' }));
  await screen.findByText('No units have been published here yet.');
  fireEvent.change(screen.getByLabelText('Class'), { target: { value: 'Class 6' } });
  fireEvent.change(screen.getByLabelText('Subject'), { target: { value: 'Computing' } });
  fireEvent.change(screen.getByLabelText('Upload type'), { target: { value: 'unit-text' } });
  fireEvent.change(screen.getByLabelText('Unit title'), { target: { value: 'Algorithms' } });
  fireEvent.change(screen.getByLabelText('Paste Unit text (up to 1 MB)'), { target: { value: 'An algorithm is a set of instructions.' } });
  fireEvent.click(screen.getByRole('button', { name: 'Publish curriculum' }));
  expect(await screen.findByText(/Have a question bank for Computing\?/)).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Add a whole-subject question bank PDF' }));
  expect(screen.getByLabelText('Upload type')).toHaveValue('question-bank');
  expect(screen.queryByText(/Have a question bank for Computing\?/)).not.toBeInTheDocument();
});
