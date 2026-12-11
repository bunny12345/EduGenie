import React from 'react';
import { formatMarks } from './reportCardTheme';

const ordinal = (rank) => {
  const n = rank % 100;
  return `${rank}${n >= 11 && n <= 13 ? 'th' : ({ 1: 'st', 2: 'nd', 3: 'rd' }[rank % 10] || 'th')}`;
};

export default function StudentLeaderboard({ leaderboard, pending, error, loaded }) {
  if (error) return <p className="eg-leaderboard-message" role="alert">{error}</p>;
  if (!leaderboard) return loaded ? (
    <div className="eg-leaderboard-message">
      <strong>Leaderboard not ready yet</strong>
      <p>{pending ? 'Class results are still being entered. Rankings appear when every student has results for every subject.' : 'The leaderboard appears when a complete class exam is available.'}</p>
    </div>
  ) : null;

  const { entries, examName, className, ownRank, ownPercentage, classSize } = leaderboard;
  return (
    <div className="eg-leaderboard">
      <div className="eg-lb-hero">
        <div className="eg-lb-heading">
          <div><span className="eg-lb-eyebrow">YOUR CLASS · {className}</span><h2>Class Leaderboard</h2><p>{examName} · Celebrating everyone’s progress</p></div>
          <span className="eg-lb-trophy" aria-hidden="true">🏆</span>
        </div>
        {pending ? <p className="eg-lb-pending">A newer exam is still being completed. Showing the latest complete class results.</p> : null}
        <div className="eg-lb-podium">
          {[2, 1, 3].map((rank) => {
            const students = entries.filter((entry) => entry.rank === rank);
            return (
              <div className={`eg-lb-place eg-lb-place-${rank}`} key={rank}>
                <span className="eg-lb-avatar" aria-hidden="true">{['', '🏆', '🏅', '⭐'][rank]}</span>
                <div className="eg-lb-place-names">{students.length ? students.map((s, i) => <strong key={i}>{s.name || 'Student'}{s.isSelf ? ' (You)' : ''}</strong>) : <span>—</span>}</div>
                <div className="eg-lb-block"><b>{ordinal(rank)}</b><span>place</span></div>
              </div>
            );
          })}
        </div>
      </div>
      <div className="eg-lb-content">
        <div className="eg-lb-own">
          <div><span>YOUR POSITION</span><strong>{ordinal(ownRank)} <small>of {classSize}</small></strong></div>
          <div><span>YOUR EXAM SCORE</span><strong>{formatMarks(ownPercentage)}%</strong></div>
        </div>
        <div className="eg-lb-list-heading"><h3>Class standings</h3><span>{classSize} {classSize === 1 ? 'student' : 'students'}</span></div>
        <p className="eg-lb-privacy">Only your own percentage is visible. Equal totals share a rank.</p>
        <ol className="eg-lb-list">
          {entries.map((entry, i) => (
            <li className={entry.isSelf ? 'eg-lb-self' : ''} key={i}>
              <span className="eg-lb-rank">{ordinal(entry.rank)}</span>
              <span className="eg-lb-initial" aria-hidden="true">{(entry.name || 'S').trim().charAt(0).toUpperCase()}</span>
              <strong>{entry.name || 'Student'} {entry.isSelf ? <em>You</em> : null}</strong>
              {entry.isSelf ? <b>{formatMarks(ownPercentage)}%</b> : null}
            </li>
          ))}
        </ol>
      </div>
    </div>
  );
}
