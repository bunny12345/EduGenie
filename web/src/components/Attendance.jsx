import React, { useEffect, useRef, useState } from 'react';
import { getStudentAttendance, getTeacherAttendance, saveTeacherAttendance } from '../api';
import { useStudentPageData } from '../studentPageCache';
import { LeaveSignature } from './StudentLeave';
import { LeavePhotoViewer } from './LeavePhoto';

const formatDate = (date) => new Date(`${date}T00:00:00Z`).toLocaleDateString('en-GB', {
  year: 'numeric', month: 'short', day: 'numeric', timeZone: 'UTC',
});
const schoolDate = () => new Date(Date.now() + 330 * 60000).toISOString().slice(0, 10);

export function TeacherAttendance() {
  const [query, setQuery] = useState({});
  const [register, setRegister] = useState(null);
  const [marks, setMarks] = useState({});
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const [selected, setSelected] = useState(null);
  const [notificationToday, setNotificationToday] = useState('');
  const allBox = useRef(null);
  const rows = register?.students || [];
  const present = rows.filter(({ id }) => marks[id]).length;

  useEffect(() => {
    let active = true;
    setRegister(null);
    setError('');
    getTeacherAttendance(query.className, query.date).then((data) => {
      if (!active) return;
      const needsClass = !query.className && data.classes.length > 1;
      const visibleRegister = needsClass ? { ...data, className: null, students: [] } : data;
      setRegister(visibleRegister);
      setNotificationToday(data.today);
      setMarks(Object.fromEntries(visibleRegister.students.map((student) => [student.id, student.present])));
    }).catch((failure) => { if (active) setError(failure.message); });
    return () => { active = false; };
  }, [query]);

  useEffect(() => {
    if (!register?.today) return undefined;
    let timer;
    const advance = () => {
      setNotificationToday(schoolDate());
      const shifted = Date.now() + 330 * 60000;
      timer = setTimeout(advance, 86400000 - shifted % 86400000);
    };
    const resume = () => { clearTimeout(timer); advance(); };
    const shifted = Date.now() + 330 * 60000;
    timer = setTimeout(advance, 86400000 - shifted % 86400000);
    window.addEventListener('focus', resume);
    return () => { clearTimeout(timer); window.removeEventListener('focus', resume); };
  }, [register?.today]);

  useEffect(() => {
    if (allBox.current) allBox.current.indeterminate = present > 0 && present < rows.length;
  }, [present, rows.length]);

  const entries = rows.filter((s) => register.date && (!s.recorded || s.present !== marks[s.id]))
    .map(({ id }) => ({ studentId: id, present: marks[id] }));
  const noticeCutoff = notificationToday ? new Date(Date.parse(`${notificationToday}T00:00:00Z`) - 86400000).toISOString().slice(0, 10) : '';

  function changeQuery(next) {
    if (entries.length && (register?.saved || present !== rows.length) && !window.confirm('Discard unsaved attendance changes?')) return;
    setNotice('');
    setSelected(null);
    setQuery(next);
  }

  async function save() {
    setBusy(true);
    setError('');
    setNotice('');
    try {
      await saveTeacherAttendance({ className: register.className, date: register.date, saved: register.saved, entries, leaveIds: register.leaveIds || [] });
      setRegister((previous) => ({
        ...previous, saved: true, students: previous.students.map((s) => ({ ...s, recorded: true, present: marks[s.id] })),
      }));
      setNotice('Attendance saved.');
    } catch (failure) {
      setError(failure.message);
    } finally { setBusy(false); }
  }

  return (
    <article className="td-card td-card-framed td-attendance" aria-label="Class attendance">
      <h3>Class attendance</h3>
      <p>Students start marked present unless they have requested leave. Review the register and save attendance.</p>
      {error && <p role="alert">{error} <button type="button" disabled={busy} onClick={() => changeQuery({ ...query })}>Refresh register</button></p>}
      {notice && <p role="status">{notice}</p>}
      {register && <>
        <div className="td-attendance-controls">
          <label>Class <select value={register.className || ''} disabled={busy || !register.classes.length}
            onChange={(e) => changeQuery({ className: e.target.value, date: register.date || undefined })}>
            <option value="" disabled>{register.classes.length ? 'Select a class' : 'No assigned classes'}</option>
            {register.classes.map((name) => <option key={name}>{name}</option>)}
          </select></label>
          {register.date && <label>Roll-call date <input type="date" value={register.date} min={register.period.startDate}
            max={register.period.endDate < register.today ? register.period.endDate : register.today} disabled={busy}
            onChange={(e) => { if (e.target.value && e.target.validity.valid) changeQuery({ className: register.className, date: e.target.value }); }} /></label>}
        </div>
        {!register.period ? <p>Ask your school admin to set the Progress Graph dates to begin taking attendance.</p> :
          <p>School period: {formatDate(register.period.startDate)} – {formatDate(register.period.endDate)}.</p>}
        {register.date && <p>Choose today or a past date within the school period to review or edit attendance.</p>}
        {register.period && !register.date && <p>The school attendance period has not started yet.</p>}
        {!register.className && register.classes.length > 0 && <p>Select a class to view its register.</p>}
        {register.className && register.date && rows.length === 0 && <p>No students in this class register.</p>}
        {rows.length > 0 && <>
          {register.date && <div className="td-attendance-totals">
            <label><input ref={allBox} type="checkbox" checked={present === rows.length} disabled={busy}
              onChange={() => setMarks(Object.fromEntries(rows.map(({ id }) => [id, present !== rows.length])))} /> Select all present</label>
            <strong>{present} present · {rows.length - present} absent</strong>
          </div>}
          <ul className="td-attendance-list">
            {rows.map((student) => (
              <li key={student.id}>
                <div>
                  <button type="button" disabled={busy} onClick={() => setSelected(selected?.id === student.id ? null : student)}
                    aria-expanded={selected?.id === student.id} aria-label={`View attendance for ${student.name}`}>
                    {student.name}{student.leaveRequests?.filter((leave) => noticeCutoff && leave.date >= noticeCutoff).length > 0 &&
                      ` ✉ ${student.leaveRequests.filter((leave) => leave.date >= noticeCutoff).length}`}
                  </button>
                  {selected?.id === student.id && student.leaveRequests?.length > 0 && <div className="td-attendance-leaves">
                    <strong>Leave request{student.leaveRequests.length === 1 ? '' : 's'}</strong>
                    {student.leaveRequests.map((leave) => <div key={leave.id} className="td-attendance-leave">
                      <strong>{formatDate(leave.date)}{leave.date > notificationToday ? ' · Upcoming' : ''}</strong>
                      <p>{leave.message}</p>
                      {leave.hasPhoto && <LeavePhotoViewer requestId={leave.id} teacher />}
                      <LeaveSignature strokes={leave.signature} />
                      <small>Drawn signature · not independently verified</small>
                    </div>)}
                  </div>}
                </div>
                {register.date && <label><input type="checkbox" aria-label={`Present: ${student.name}`} checked={marks[student.id]} disabled={busy}
                  onChange={(e) => setMarks({ ...marks, [student.id]: e.target.checked })} /> {marks[student.id] ? 'Present' : 'Absent'}</label>}
              </li>
            ))}
          </ul>
          {selected && register.date && <fieldset className="td-attendance-edit">
            <legend>Edit attendance · {selected.name}</legend>
            <p>{formatDate(register.date)}</p>
            <button type="button" disabled={busy} onClick={() => { setMarks({ ...marks, [selected.id]: true }); setSelected(null); }}>Mark present</button>
            <button type="button" disabled={busy} onClick={() => { setMarks({ ...marks, [selected.id]: false }); setSelected(null); }}>Mark absent</button>
            <button type="button" onClick={() => setSelected(null)}>Cancel</button>
          </fieldset>}
          {register.date && <button type="button" className="td-attendance-save" disabled={busy || !entries.length} onClick={save}>
            {busy ? 'Saving…' : register.saved ? 'Save corrections' : 'Save attendance'}
          </button>}
        </>}
      </>}
    </article>
  );
}

export function StudentAttendance() {
  const [snapshot, loadSnapshot] = useStudentPageData('attendance');
  const [error, setError] = useState('');
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    let active = true;
    setError('');
    loadSnapshot(getStudentAttendance)
      .catch((failure) => { if (active) setError(failure.message); });
    return () => { active = false; };
  }, [revision, loadSnapshot]);
  return (
    <section className="eg-attendance" aria-label="My attendance">
      {error && <p role="alert">{error}</p>}
      {snapshot && <>
        <div className="eg-attendance-hero">
          <div className="eg-attendance-hero-top"><div><span>YOUR SCHOOL JOURNEY</span><h4>My attendance</h4></div>
            <button type="button" onClick={() => setRevision((value) => value + 1)}>↻ Refresh</button></div>
          {snapshot.period && <p>{formatDate(snapshot.period.startDate)} – {formatDate(snapshot.period.endDate)}</p>}
          <strong className="eg-attendance-score">{snapshot.percentage == null ? '—' : `${snapshot.percentage}%`}</strong>
          {snapshot.percentage != null && <div className="eg-attendance-progress" role="progressbar"
            aria-label="Attendance percentage" aria-valuemin={0} aria-valuemax={100} aria-valuenow={snapshot.percentage}>
            <span style={{ width: `${snapshot.percentage}%` }} />
          </div>}
          <p>{snapshot.recordedDays ? `${snapshot.presentDays} present · ${snapshot.absentDays} absent · ${snapshot.recordedDays} recorded days` :
            snapshot.period ? 'No saved attendance for you in this period yet.' : 'Your school has not set the attendance period yet.'}</p>
          <small>Only saved roll-call days count.</small>
        </div>
        {snapshot.period && <AttendanceCalendar key={`${snapshot.period.startDate}-${snapshot.period.endDate}`}
          period={snapshot.period} records={snapshot.records} />}
      </>}
      {!snapshot && <button type="button" onClick={() => setRevision((value) => value + 1)}>Refresh attendance</button>}
    </section>
  );
}

function AttendanceCalendar({ period, records }) {
  const firstMonth = period.startDate.slice(0, 7);
  const lastMonth = period.endDate.slice(0, 7);
  const [month, setMonth] = useState(() => {
    const latest = records.reduce((value, row) => row.date > value ? row.date : value, '').slice(0, 7);
    const current = latest || new Date(Date.now() + 330 * 60000).toISOString().slice(0, 7);
    return current < firstMonth ? firstMonth : current > lastMonth ? lastMonth : current;
  });
  const [year, monthNumber] = month.split('-').map(Number);
  const first = new Date(Date.UTC(year, monthNumber - 1, 1));
  const offset = (first.getUTCDay() + 6) % 7;
  const count = new Date(Date.UTC(year, monthNumber, 0)).getUTCDate();
  const byDate = new Map(records.map(({ date, present }) => [date, present]));
  const move = (delta) => {
    const next = new Date(Date.UTC(year, monthNumber - 1 + delta, 1)).toISOString().slice(0, 7);
    setMonth(next);
  };
  return <div className="eg-attendance-calendar">
    <div className="eg-attendance-calendar-title"><div><h4>Attendance history</h4><p>Your days at a glance</p></div><span aria-hidden="true">✦</span></div>
    <div className="eg-attendance-month">
      <button type="button" aria-label="Previous attendance month" disabled={month <= firstMonth} onClick={() => move(-1)}>‹</button>
      <strong aria-live="polite">{first.toLocaleDateString('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' })}</strong>
      <button type="button" aria-label="Next attendance month" disabled={month >= lastMonth} onClick={() => move(1)}>›</button>
    </div>
    <div className="eg-attendance-grid">
      {['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map((day) => <span className="eg-attendance-weekday" key={day}>{day}</span>)}
      {Array.from({ length: offset }, (_, i) => <span key={`empty-${i}`} />)}
      {Array.from({ length: count }, (_, i) => {
        const date = `${month}-${String(i + 1).padStart(2, '0')}`;
        const status = byDate.has(date) ? (byDate.get(date) ? 'present' : 'absent') : 'unrecorded';
        const outside = date < period.startDate || date > period.endDate;
        const description = outside ? 'Outside school period' : status === 'unrecorded' ? 'Not recorded' : status === 'present' ? 'Present' : 'Absent';
        return <div className={`eg-attendance-day ${status}${outside ? ' outside' : ''}`} key={date}
          role="img" aria-label={`${formatDate(date)}: ${description}`}>
          <span>{i + 1}</span>{status !== 'unrecorded' && <b aria-hidden="true">{status === 'present' ? '✓' : '✕'}</b>}
        </div>;
      })}
    </div>
    <div className="eg-attendance-legend"><span><b className="present">✓</b> Present</span><span><b className="absent">✕</b> Absent</span><span><b>–</b> Not recorded</span></div>
  </div>;
}
