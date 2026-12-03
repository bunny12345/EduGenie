import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import StudentLeave from './StudentLeave';
import { getStudentLeaveRequests, submitStudentLeaveRequest } from '../api';

jest.mock('../api');

test('leave history keeps the message and signature collapsed until opened', async () => {
  getStudentLeaveRequests.mockResolvedValue({
    period: { startDate: '2026-01-01', endDate: '2026-12-31' },
    requests: [{ id: 'one', date: '2026-06-02', message: 'Please excuse me',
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
