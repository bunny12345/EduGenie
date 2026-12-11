import React from 'react';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import StudentReportCard from './StudentReportCard';
import { getStudentReportCards } from '../api';

jest.mock('../api', () => ({
  getStudentReportCards: jest.fn(),
  markReportCardCelebrated: jest.fn(),
}));

const leaderboard = {
  examName: 'Term 1', className: 'Class 8', ownRank: 4, ownPercentage: 72.5, classSize: 4,
  entries: [
    { name: 'Asha', rank: 1, isSelf: false },
    { name: 'Banu', rank: 1, isSelf: false },
    { name: 'Chitra', rank: 3, isSelf: false },
    { name: 'Dee', rank: 4, isSelf: true },
  ],
};

test('switches between report cards and the private class leaderboard', async () => {
  getStudentReportCards.mockResolvedValue({
    success: true, reportCards: [], leaderboard, leaderboardPending: true,
  });
  const { container } = render(<StudentReportCard greetingName="Dee" />);
  expect(await screen.findByText('No report card yet')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('tab', { name: 'Leaderboard' }));
  expect(screen.getByRole('heading', { name: 'Class Leaderboard' })).toBeInTheDocument();
  expect(screen.getByText(/newer exam is still being completed/)).toBeInTheDocument();
  expect(screen.getByText('4th', { selector: '.eg-lb-rank' })).toBeInTheDocument();
  expect(container.querySelector('.eg-lb-place-1 .eg-lb-avatar')).toHaveTextContent('🏆');
  expect(container.querySelector('.eg-lb-place-2 .eg-lb-avatar')).toHaveTextContent('🏅');
  expect(container.querySelector('.eg-lb-place-3 .eg-lb-avatar')).toHaveTextContent('⭐');
  const rows = screen.getAllByRole('listitem');
  expect(within(rows[0]).getByText('Asha')).toBeInTheDocument();
  expect(within(rows[0]).queryByText(/%/)).not.toBeInTheDocument();
  expect(within(rows[3]).getByText('72.5%')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('tab', { name: 'Report Card' }));
  expect(screen.getByText('No report card yet')).toBeInTheDocument();
});

test('shows an explicit incomplete-results message', async () => {
  getStudentReportCards.mockResolvedValue({ success: true, reportCards: [], leaderboard: null, leaderboardPending: true });
  render(<StudentReportCard />);
  await screen.findByText('No report card yet');
  fireEvent.click(screen.getByRole('tab', { name: 'Leaderboard' }));
  expect(screen.getByText(/Class results are still being entered/)).toBeInTheDocument();
});

test('does not add the leaderboard to the embedded teacher view', async () => {
  render(<StudentReportCard embedded studentId="one" fetchFn={async () => ({ reportCards: [] })} />);
  await screen.findByText('No report card yet');
  expect(screen.queryByRole('tab', { name: 'Leaderboard' })).not.toBeInTheDocument();
});

test('refreshes standings while the page remains open', async () => {
  jest.useFakeTimers();
  getStudentReportCards
    .mockResolvedValueOnce({ success: true, reportCards: [], leaderboard })
    .mockResolvedValue({ success: true, reportCards: [], leaderboard: { ...leaderboard, ownRank: 3 } });
  const { unmount } = render(<StudentReportCard />);
  await act(async () => {});
  fireEvent.click(screen.getByRole('tab', { name: 'Leaderboard' }));
  expect(screen.getByText('4th', { selector: '.eg-lb-own strong' })).toBeInTheDocument();
  await act(async () => { jest.advanceTimersByTime(60000); });
  expect(screen.getByText('3rd', { selector: '.eg-lb-own strong' })).toBeInTheDocument();
  unmount();
  jest.useRealTimers();
});
