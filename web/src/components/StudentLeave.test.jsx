import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import StudentLeave from './StudentLeave';
import { getLeaveRequestPhoto, getStudentLeaveRequests, submitStudentLeaveRequest } from '../api';

jest.mock('../api');

const photoDataUrl = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==';

test('message editor expands without losing the draft and does not display absence email guidance', async () => {
  getStudentLeaveRequests.mockResolvedValue({
    period: { startDate: '2026-01-01', endDate: '2026-12-31' }, requests: [],
    notifications: {
      email: 'student@example.test', enabled: true,
      message: 'Future leave notices are sent at 9:00 AM India time on the absence date.',
      messagingNote: 'WhatsApp and SMS absence alerts are not enabled yet.',
    },
  });
  render(<StudentLeave />);
  fireEvent.click(await screen.findByRole('button', { name: 'Request an absence' }));
  expect(screen.queryByText('Absence email alerts')).not.toBeInTheDocument();
  expect(screen.queryByText('student@example.test')).not.toBeInTheDocument();
  expect(screen.queryByText(/9:00 AM India time/)).not.toBeInTheDocument();
  expect(screen.queryByText('WhatsApp and SMS absence alerts are not enabled yet.')).not.toBeInTheDocument();
  const editor = screen.getByLabelText('Message to your teacher');
  fireEvent.change(editor, { target: { value: 'Please excuse my absence.\nThank you.' } });
  fireEvent.click(screen.getByRole('button', { name: 'Expand message' }));
  expect(editor).toHaveAttribute('rows', '12');
  expect(editor).toHaveValue('Please excuse my absence.\nThank you.');
  fireEvent.click(screen.getByRole('button', { name: 'Collapse message' }));
  expect(editor).toHaveAttribute('rows', '4');
  expect(editor).toHaveValue('Please excuse my absence.\nThank you.');
  expect(editor).toHaveAttribute('maxlength', '2000');
});

test('missing email and unavailable messaging details are not shown to students', async () => {
  getStudentLeaveRequests.mockResolvedValue({
    period: null, requests: [],
    notifications: {
      email: null, enabled: false, status: 'no_email',
      message: 'No valid email address is registered for absence alerts.',
      messagingNote: 'WhatsApp and SMS absence alerts are not enabled yet.',
    },
  });
  render(<StudentLeave />);
  expect(await screen.findByText('Ask your school admin to set the school period first.')).toBeVisible();
  expect(screen.queryByText('Absence email alerts')).not.toBeInTheDocument();
  expect(screen.queryByText('No valid email address is registered for absence alerts.')).not.toBeInTheDocument();
  expect(screen.queryByText('WhatsApp and SMS absence alerts are not enabled yet.')).not.toBeInTheDocument();
});

test('leave history keeps the message and signature collapsed until opened', async () => {
  getStudentLeaveRequests.mockResolvedValue({
    period: { startDate: '2026-01-01', endDate: '2026-12-31' },
    requests: [{ id: 'one', date: '2026-06-02', message: 'Please excuse me', hasPhoto: true,
      signature: [[{ x: 0.1, y: 0.2 }, { x: 0.7, y: 0.8 }]] }],
  });
  render(<StudentLeave />);
  const date = await screen.findByText('2 June 2026');
  const details = date.closest('details');
  expect(details).not.toHaveAttribute('open');
  fireEvent.click(date);
  expect(details).toHaveAttribute('open');
  expect(screen.getByText('Please excuse me')).toBeVisible();
  expect(screen.getByRole('img', { name: /not independently verified/ })).toBeVisible();
  getLeaveRequestPhoto.mockResolvedValue({ photo: { fileName: 'request.png', dataUrl: photoDataUrl } });
  fireEvent.click(screen.getByRole('button', { name: 'View request photo' }));
  expect(await screen.findByRole('img', { name: 'Handwritten leave request' })).toBeVisible();
  expect(getLeaveRequestPhoto).toHaveBeenLastCalledWith('one', false);
});

test('a photo can replace the typed message, still requires a signature and survives a failed submission', async () => {
  getStudentLeaveRequests.mockResolvedValue({ period: { startDate: '2026-01-01', endDate: '2026-12-31' }, requests: [] });
  submitStudentLeaveRequest.mockRejectedValueOnce(new Error('Please try again.')).mockResolvedValueOnce({ success: true });
  window.PointerEvent = MouseEvent;
  render(<StudentLeave />);
  fireEvent.click(await screen.findByRole('button', { name: 'Request an absence' }));
  fireEvent.change(screen.getByLabelText('Absence date'), { target: { value: '2026-06-02' } });
  expect(screen.getByRole('button', { name: 'Take photo' })).toBeEnabled();
  expect(screen.getByRole('button', { name: 'Choose photo' })).toBeEnabled();
  const file = new File([Uint8Array.from(atob(photoDataUrl.split(',')[1]), (char) => char.charCodeAt(0))], 'paper.png', { type: 'image/png' });
  fireEvent.change(screen.getByLabelText('Choose request photo'), { target: { files: [file] } });
  expect(await screen.findByRole('img', { name: 'Selected handwritten request' })).toBeVisible();
  expect(screen.getByLabelText('Message to your teacher')).not.toBeRequired();
  fireEvent.click(screen.getByRole('button', { name: 'Send request' }));
  expect(screen.getByRole('alert')).toHaveTextContent('ask a parent to sign');
  fireEvent.click(screen.getByRole('button', { name: /tap to sign/i }));
  const drawing = screen.getByLabelText('Signature drawing area');
  drawing.setPointerCapture = jest.fn();
  drawing.getBoundingClientRect = () => ({ left: 0, top: 0, width: 100, height: 100 });
  fireEvent.pointerDown(drawing, { clientX: 10, clientY: 20 });
  fireEvent.pointerMove(drawing, { clientX: 70, clientY: 80 });
  fireEvent.pointerUp(drawing);
  fireEvent.click(screen.getByRole('button', { name: 'Done' }));
  fireEvent.click(screen.getByRole('button', { name: 'Send request' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('Please try again.');
  expect(screen.getByRole('img', { name: 'Selected handwritten request' })).toBeVisible();
  expect(screen.getByLabelText('Absence date')).toHaveValue('2026-06-02');
  fireEvent.click(screen.getByRole('button', { name: 'Send request' }));
  await waitFor(() => expect(submitStudentLeaveRequest).toHaveBeenLastCalledWith({
    date: '2026-06-02', message: '',
    signature: [[{ x: 0.1, y: 0.2 }, { x: 0.7, y: 0.8 }]],
    photo: { fileName: 'paper.png', dataUrl: photoDataUrl },
  }));
  expect(await screen.findByRole('status')).toHaveTextContent('sent to your teacher');
  fireEvent.click(screen.getByRole('button', { name: 'Request an absence' }));
  expect(screen.queryByRole('img', { name: 'Selected handwritten request' })).not.toBeInTheDocument();
  expect(screen.getByLabelText('Message to your teacher')).toBeRequired();
});

test('camera capture attaches a photo and stops the live camera', async () => {
  getStudentLeaveRequests.mockResolvedValue({ period: { startDate: '2026-01-01', endDate: '2026-12-31' }, requests: [] });
  const stop = jest.fn();
  const stream = { getTracks: () => [{ stop }] };
  const previous = navigator.mediaDevices;
  Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getUserMedia: jest.fn().mockResolvedValue(stream) } });
  const context = jest.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ drawImage: jest.fn() });
  const dataUrl = jest.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue('data:image/jpeg;base64,/9j/AAAA');
  try {
    render(<StudentLeave />);
    fireEvent.click(await screen.findByRole('button', { name: 'Request an absence' }));
    fireEvent.click(screen.getByRole('button', { name: 'Take photo' }));
    const video = screen.getByLabelText('Request camera preview');
    await waitFor(() => expect(video.srcObject).toBe(stream));
    Object.defineProperties(video, { videoWidth: { value: 640 }, videoHeight: { value: 480 } });
    fireEvent.click(screen.getByRole('button', { name: 'Use this photo' }));
    expect(screen.getByRole('img', { name: 'Selected handwritten request' })).toHaveAttribute('src', 'data:image/jpeg;base64,/9j/AAAA');
    expect(stop).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'Remove request photo' }));
    expect(screen.queryByRole('img', { name: 'Selected handwritten request' })).not.toBeInTheDocument();
  } finally {
    context.mockRestore(); dataUrl.mockRestore();
    Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: previous });
  }
});

test('closing a camera before permission resolves stops the late stream', async () => {
  getStudentLeaveRequests.mockResolvedValue({ period: { startDate: '2026-01-01', endDate: '2026-12-31' }, requests: [] });
  let grant;
  const stop = jest.fn();
  const previous = navigator.mediaDevices;
  Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getUserMedia: () => new Promise((resolve) => { grant = resolve; }) } });
  try {
    render(<StudentLeave />);
    fireEvent.click(await screen.findByRole('button', { name: 'Request an absence' }));
    fireEvent.click(screen.getByRole('button', { name: 'Take photo' }));
    fireEvent.click(screen.getByRole('button', { name: 'Close camera' }));
    grant({ getTracks: () => [{ stop }] });
    await waitFor(() => expect(stop).toHaveBeenCalledTimes(1));
    expect(screen.queryByLabelText('Request camera preview')).not.toBeInTheDocument();
  } finally { Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: previous }); }
});

test('student cannot submit a second request for the same date', async () => {
  getStudentLeaveRequests.mockResolvedValue({
    period: { startDate: '2026-01-01', endDate: '2026-12-31' },
    requests: [{ id: 'one', date: '2026-06-02', message: 'Existing',
      signature: [[{ x: 0.1, y: 0.2 }, { x: 0.7, y: 0.8 }]] }],
  });
  render(<StudentLeave />);
  fireEvent.click(await screen.findByRole('button', { name: 'Request an absence' }));
  fireEvent.change(screen.getByLabelText('Absence date'), { target: { value: '2026-06-02' } });
  expect(screen.getByRole('alert')).toHaveTextContent('already requested leave');
  expect(screen.getByRole('button', { name: 'Send request' })).toBeDisabled();
  fireEvent.change(screen.getByLabelText('Absence date'), { target: { value: '2026-06-03' } });
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Send request' })).toBeEnabled();
});

test('student draws a signature and submits a dated request', async () => {
  getStudentLeaveRequests.mockResolvedValue({ period: { startDate: '2026-01-01', endDate: '2026-12-31' }, requests: [] });
  submitStudentLeaveRequest.mockResolvedValue({ success: true });
  window.PointerEvent = MouseEvent;
  render(<StudentLeave />);
  fireEvent.click(await screen.findByRole('button', { name: 'Request an absence' }));
  fireEvent.change(screen.getByLabelText('Absence date'), { target: { value: '2026-06-02' } });
  fireEvent.change(screen.getByLabelText('Message to your teacher'), { target: { value: 'Please excuse my absence' } });
  fireEvent.click(screen.getByRole('button', { name: /tap to sign/i }));
  const drawing = screen.getByLabelText('Signature drawing area');
  drawing.setPointerCapture = jest.fn();
  drawing.getBoundingClientRect = () => ({ left: 0, top: 0, width: 100, height: 100 });
  fireEvent.pointerDown(drawing, { clientX: 10, clientY: 20 });
  fireEvent.pointerMove(drawing, { clientX: 70, clientY: 80 });
  fireEvent.pointerUp(drawing);
  fireEvent.click(screen.getByRole('button', { name: 'Done' }));
  expect(screen.getByRole('img', { name: /not independently verified/ })).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Send request' }));
  await waitFor(() => expect(submitStudentLeaveRequest).toHaveBeenCalledWith({
    date: '2026-06-02', message: 'Please excuse my absence',
    signature: [[{ x: 0.1, y: 0.2 }, { x: 0.7, y: 0.8 }]],
  }));
  expect(await screen.findByRole('status')).toHaveTextContent('sent to your teacher');
});

test('requires a drawn signature and keeps the request on submission failure', async () => {
  getStudentLeaveRequests.mockResolvedValue({ period: { startDate: '2026-01-01', endDate: '2026-12-31' }, requests: [] });
  submitStudentLeaveRequest.mockRejectedValue(new Error('A leave request already exists for this date.'));
  window.PointerEvent = MouseEvent;
  render(<StudentLeave />);
  fireEvent.click(await screen.findByRole('button', { name: 'Request an absence' }));
  fireEvent.change(screen.getByLabelText('Absence date'), { target: { value: '2026-06-02' } });
  fireEvent.change(screen.getByLabelText('Message to your teacher'), { target: { value: 'Please excuse me' } });
  fireEvent.click(screen.getByRole('button', { name: 'Send request' }));
  expect(screen.getByRole('alert')).toHaveTextContent('ask a parent to sign');
  fireEvent.click(screen.getByRole('button', { name: /tap to sign/i }));
  const drawing = screen.getByLabelText('Signature drawing area');
  drawing.setPointerCapture = jest.fn();
  drawing.getBoundingClientRect = () => ({ left: 0, top: 0, width: 100, height: 100 });
  fireEvent.pointerDown(drawing, { clientX: 10, clientY: 20 });
  fireEvent.pointerMove(drawing, { clientX: 70, clientY: 80 });
  fireEvent.pointerUp(drawing);
  fireEvent.click(screen.getByRole('button', { name: 'Done' }));
  fireEvent.click(screen.getByRole('button', { name: 'Send request' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('already exists');
  expect(screen.getByLabelText('Message to your teacher')).toHaveValue('Please excuse me');
});
