import React, { useEffect, useRef, useState } from 'react';
import { getGamesCatalog } from '../api';
import Flashcards from './games/Flashcards';
import MemoryMaze from './games/MemoryMaze';
import QuizRush from './games/QuizRush';
import './StudentGames.css';
import { useStudentPageData } from '../studentPageCache';

/**
 * Learning Arcade — the hub for study games. Starts with AI Flashcards; more
 * games are listed as "coming soon" so the collection feels alive. Selecting a
 * live game opens its full-screen player.
 */
export default function StudentGames({ studentId, greetingName, onAskTutor, onCoinsEarned, initialData = null, onData }) {
  const [, loadPage] = useStudentPageData(`games:${studentId}`);
  const [games, setGames] = useState(initialData?.games || null);
  const [error, setError] = useState('');
  const [refresh, setRefresh] = useState(0);
  const [activeGame, setActiveGame] = useState(null); // gameKey being played
  const flashcardsBackRef = useRef(null);
  const memoryMazeBackRef = useRef(null);
  const quizRushBackRef = useRef(null);
  const leaving = useRef(false);

  useEffect(() => {
    leaving.current = false;
    return () => { leaving.current = true; };
  }, []);

  useEffect(() => {
    let alive = true;
    setError('');
    loadPage(getGamesCatalog)
      .then((res) => {
        if (res?.success === false) throw new Error(res.error || 'Unable to load games.');
        if (alive) {
          setGames(res?.games || []);
          onData?.(res);
        } else if (leaving.current) {
          onData?.(res);
        }
      })
      .catch((e) => { if (alive) setError(e.message || 'Unable to load games.'); });
    return () => { alive = false; };
  }, [studentId, onData, refresh, loadPage]);

  const active = (games || []).find((g) => g.gameKey === activeGame) || null;

  if (activeGame && active) {
    return (
      <div className="eg-games">
        <div className="eg-games-playhead">
          <button
            className="eg-games-back"
            onClick={() => {
              if (active.gameKey === 'flashcards' && flashcardsBackRef.current?.()) return;
              if (active.gameKey === 'memory_maze' && memoryMazeBackRef.current?.()) return;
              if (active.gameKey === 'quiz_rush' && quizRushBackRef.current?.()) return;
              setActiveGame(null);
            }}
          >← Arcade</button>
          <div className="eg-games-playtitle" style={{ '--game-accent': active.accent }}>
            <span className="eg-games-playicon">{active.icon}</span>
            <strong>{active.title}</strong>
          </div>
        </div>
        {active.gameKey === 'flashcards' && (
          <Flashcards
            studentId={studentId}
            onAskTutor={onAskTutor}
            onCoinsEarned={onCoinsEarned}
            onArcadeBackReady={(handler) => { flashcardsBackRef.current = handler; }}
          />
        )}
        {active.gameKey === 'memory_maze' && (
          <MemoryMaze
            studentId={studentId}
            onArcadeBackReady={(handler) => { memoryMazeBackRef.current = handler; }}
          />
        )}
        {active.gameKey === 'quiz_rush' && (
          <QuizRush
            studentId={studentId}
            onArcadeBackReady={(handler) => { quizRushBackRef.current = handler; }}
          />
        )}
      </div>
    );
  }

  return (
    <div className="eg-games">
      <header className="eg-games-hero">
        <div className="eg-games-hero-glow" aria-hidden="true" />
        <h1>Learning Arcade 🎮</h1>
        <p>{greetingName ? `${greetingName}, pick` : 'Pick'} a game and turn study time into play time.</p>
      </header>

      {error && <div role="alert"><p>{error}</p><button onClick={() => setRefresh((value) => value + 1)}>Retry</button></div>}
      {/* The catalog arrives in the background — the grid simply appears. */}
      {games === null ? null : (
        <div className="eg-games-grid">
          {games.map((g) => (
            <button
              key={g.gameKey}
              className={`eg-game-card ${g.status === 'live' ? 'live' : 'soon'}`}
              style={{ '--game-accent': g.accent }}
              disabled={g.status !== 'live'}
              onClick={() => g.status === 'live' && setActiveGame(g.gameKey)}
            >
              <span className="eg-game-icon">{g.icon}</span>
              <span className="eg-game-title">{g.title}</span>
              <span className="eg-game-tagline">{g.tagline}</span>
              <span className={`eg-game-status ${g.status}`}>
                {g.status === 'live' ? '▶ Play' : '🔒 Coming soon'}
              </span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
