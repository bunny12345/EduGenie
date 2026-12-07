import { act, fireEvent, render, screen } from '@testing-library/react';
import Flashcards from './Flashcards';
import { getFlashcardCards, getFlashcardOverview } from '../../api';
import { createStudentPageCache, StudentPageCacheContext } from '../../studentPageCache';

jest.mock('../../api');

test('a late overview refresh cannot reset a game started from cached units', async () => {
  const cache = createStudentPageCache();
  await cache.load('flashcards:student', async () => ({ subjects: [{
    subjectKey: 'science', displayName: 'Science', totalCards: 1, dueCount: 1,
    chapters: [{ deckId: 'deck', title: 'Cached unit', cardCount: 1 }],
  }] }));
  let finish;
  getFlashcardOverview.mockReturnValue(new Promise((resolve) => { finish = resolve; }));
  getFlashcardCards.mockResolvedValue({ cards: [{ flashcardId: 'card', front: 'What is a plant?', back: 'A living organism.' }] });
  render(<StudentPageCacheContext.Provider value={cache}><Flashcards studentId="student" /></StudentPageCacheContext.Provider>);
  expect(screen.getByRole('button', { name: /Cached unit/ })).toBeInTheDocument();
  expect(getFlashcardCards).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: /Cached unit/ }));
  expect(await screen.findByText('What is a plant?')).toBeInTheDocument();
  await act(async () => finish({ subjects: [] }));
  expect(screen.getByText('What is a plant?')).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Show answer' })).toBeInTheDocument();
});
