import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import StudentGames from './StudentGames';
import { getGamesCatalog } from '../api';

jest.mock('../api', () => ({ getGamesCatalog: jest.fn() }));
jest.mock('./games/Flashcards', () => () => null);
jest.mock('./games/MemoryMaze', () => () => null);
jest.mock('./games/QuizRush', () => () => null);

const catalog = { success: true, games: [
  { gameKey: 'flashcards', title: 'Flashcards', status: 'live', accent: '#123456' },
] };

beforeEach(() => jest.clearAllMocks());

test('cached arcade appears immediately while a fresh catalog is fetched', async () => {
  let finish;
  const onData = jest.fn();
  getGamesCatalog.mockReturnValue(new Promise((resolve) => { finish = resolve; }));
  render(<StudentGames studentId="student" initialData={catalog} onData={onData} />);
  expect(screen.getByText('Flashcards')).toBeInTheDocument();
  const updated = { ...catalog, games: [{ ...catalog.games[0], title: 'Updated Flashcards' }] };
  await act(async () => finish(updated));
  expect(screen.getByText('Updated Flashcards')).toBeInTheDocument();
  expect(onData).toHaveBeenCalledWith(updated);
});

test('refresh failures remain visible and retry fetches the catalog again', async () => {
  getGamesCatalog.mockRejectedValueOnce(new Error('Games unavailable')).mockResolvedValue(catalog);
  const onData = jest.fn();
  render(<StudentGames studentId="student" initialData={catalog} onData={onData} />);
  expect(await screen.findByRole('alert')).toHaveTextContent('Games unavailable');
  expect(screen.getByText('Flashcards')).toBeInTheDocument();
  expect(onData).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText('Retry'));
  await act(async () => {});
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  expect(onData).toHaveBeenCalledWith(catalog);
});

test('a catalog that arrives after leaving the arcade is kept for the next visit', async () => {
  let finish;
  const onData = jest.fn();
  getGamesCatalog.mockReturnValue(new Promise((resolve) => { finish = resolve; }));
  const { unmount } = render(<StudentGames studentId="student" onData={onData} />);
  unmount();
  await act(async () => finish(catalog));
  expect(onData).toHaveBeenCalledWith(catalog);
});
