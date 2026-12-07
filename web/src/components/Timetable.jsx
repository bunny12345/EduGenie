import React, { useEffect, useRef, useState } from 'react';
import { getStudentTimetable, getTeacherTimetable, saveTeacherTimetable } from '../api';
import { useStudentPageData } from '../studentPageCache';

const dateLabel = (date, options) => new Date(`${date}T00:00:00Z`).toLocaleDateString('en-GB', { ...options, timeZone: 'UTC' });
const shiftDate = (date, days) => {
  const value = new Date(`${date}T00:00:00Z`);
  value.setUTCDate(value.getUTCDate() + days);
  return value.toISOString().slice(0, 10);
};
const scopeLabels = {
  day: 'Only this date',
  week: 'This weekday in this week',
  month: 'This weekday throughout this month',
  year: 'This weekday throughout the school period',
};
function minutes(value) {
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(value)) return null;
  const [hours, mins] = value.split(':').map(Number);
  return hours * 60 + mins;
}
function oneHourAfter(value) {
  const start = minutes(value);
  if (start === null || start + 60 >= 1440) return null;
  return `${String(Math.floor((start + 60) / 60)).padStart(2, '0')}:${String((start + 60) % 60).padStart(2, '0')}`;
}
function newSlot(slots, subject = '') {
  const last = slots.reduce((latest, slot) => slot.end > latest ? slot.end : latest, '09:00');
  const end = oneHourAfter(last);
  return end ? { subject, start: last, end, autoEnd: true } : { subject, start: '09:00', end: '10:00', autoEnd: true };
}

function WeekControls({ data, onDate, busy }) {
  const previous = data.date && shiftDate(data.date, -7);
  const next = data.date && shiftDate(data.date, 7);
  return <div className="tt-controls">
    <button type="button" disabled={busy || !data.date || data.date <= data.period.startDate} onClick={() => onDate(previous < data.period.startDate ? data.period.startDate : previous)} aria-label="Previous week">←</button>
    <label>Choose date <input type="date" disabled={busy} value={data.date || ''} min={data.period?.startDate} max={data.period?.endDate}
      onChange={(event) => { if (event.target.value && event.target.validity.valid) onDate(event.target.value); }} /></label>
    <button type="button" disabled={busy || !data.date || data.date >= data.period.endDate} onClick={() => onDate(next > data.period.endDate ? data.period.endDate : next)} aria-label="Next week">→</button>
  </div>;
}

function Week({ days, teacher, busy, onEdit, onDropSubject }) {
  return <div className="tt-week">
    {days.map((day, index) => <section key={day.date} className={`tt-day tt-day-${index}`} onDragOver={teacher && day.inPeriod && !busy ? (event) => event.preventDefault() : undefined}
      onDrop={teacher && day.inPeriod && !busy ? (event) => { event.preventDefault(); const subject = event.dataTransfer.getData('text/plain'); if (subject) onDropSubject(day, subject); } : undefined}>
      <header><span className="tt-day-star" aria-hidden="true">✦</span><strong>{dateLabel(day.date, { weekday: 'long' })}</strong><small>{dateLabel(day.date, { day: 'numeric', month: 'short' })}</small></header>
      {!day.inPeriod ? <p className="tt-empty">Outside school period</p> : day.slots.length ? <ol>
        {day.slots.map((slot, slotIndex) => <li key={`${slot.start}-${slotIndex}`}><small>{slot.start} – {slot.end}</small><strong>{slot.subject}</strong></li>)}
      </ol> : <p className="tt-empty">No classes scheduled</p>}
      {teacher && day.inPeriod && <button type="button" disabled={busy} className="tt-edit-day" onClick={() => onEdit(day)}>Edit day</button>}
      {teacher && day.scope && day.scope !== 'year' && <small className="tt-scope">Temporary {day.scope} schedule</small>}
    </section>)}
  </div>;
}

function Timetable({ teacher }) {
  const [query, setQuery] = useState({});
  const [revision, setRevision] = useState(0);
  const [teacherData, setData] = useState(null);
  const [studentData, loadStudentData] = useStudentPageData(teacher ? null : `timetable:${query.date || 'today'}`);
  const data = teacher ? teacherData : studentData;
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [editor, setEditor] = useState(null);
  const [scope, setScope] = useState('');
  const [busy, setBusy] = useState(false);
  const [guide, setGuide] = useState(null);
  const fieldRefs = useRef({});
  const errorRef = useRef(null);
  const editorOpen = editor !== null;

  useEffect(() => {
    if (!guide) return;
    const target = fieldRefs.current[`${guide.index}-${guide.field}`];
    if (!target) return;
    target.focus({ preventScroll: true });
    const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    target.scrollIntoView?.({ behavior: reduced ? 'auto' : 'smooth', block: 'center' });
  }, [guide]);

  useEffect(() => {
    if (error && editorOpen) errorRef.current?.scrollIntoView?.({ block: 'center' });
  }, [error, editorOpen]);

  useEffect(() => {
    let active = true;
    if (teacher) setData(null);
    setError('');
    const request = teacher ? getTeacherTimetable(query.className, query.date) : loadStudentData(() => getStudentTimetable(query.date));
    request.then((result) => { if (active && teacher) setData(result); }).catch((failure) => { if (active) setError(failure.message); });
    return () => { active = false; };
  }, [teacher, query, revision, loadStudentData]);

  function openEditor(day, subject) {
    if (busy) return;
    if (editor && !window.confirm('Discard the changes you are editing?')) return;
    const slots = day.slots.map((slot) => ({ ...slot, autoEnd: oneHourAfter(slot.start) === slot.end }));
    if (subject) slots.push(newSlot(slots, subject));
    setScope('');
    setError('');
    setNotice('');
    setEditor({ date: day.date, slots });
    setGuide(subject ? { index: slots.length - 1, field: 'start' } : null);
  }

  function updateSlot(index, field, value) {
    const currentSlot = editor.slots[index];
    const end = field === 'start' && currentSlot.autoEnd ? oneHourAfter(value) : null;
    setEditor((current) => ({ ...current, slots: current.slots.map((slot, i) => i !== index ? slot : {
      ...slot, [field]: value,
      ...(field === 'end' ? { autoEnd: false } : {}),
      ...(field === 'start' && slot.autoEnd && end ? { end } : {}),
    }) }));
    if (field === 'start' && currentSlot.autoEnd && minutes(value) !== null && !end) {
      setGuide({ index, field: 'end', message: 'A one-hour class cannot end after midnight. Choose an earlier start or a shorter end time.' });
    } else {
      setGuide(null);
    }
  }

  async function save(reset = false) {
    if (!scope) { setError(''); setGuide({ index: 'scope', field: 'scope', message: 'Choose how long this change should apply.' }); return; }
    if (reset && scope === 'year') { setError('Choose a temporary scope to restore its inherited schedule.'); return; }
    if (reset && !window.confirm('Remove this temporary schedule and use the next applicable schedule?')) return;
    if (!reset) {
      if (editor.slots.length > 50) {
        setError('');
        setGuide({ index: 50, field: 'subject', message: 'A day can have at most 50 entries. Remove this or another entry.' });
        return;
      }
      for (let index = 0; index < editor.slots.length; index += 1) {
        const slot = editor.slots[index];
        let field;
        let message;
        if (!slot.subject.trim()) { field = 'subject'; message = 'Enter a subject or break name.'; }
        else if (slot.subject.trim().length > 100) { field = 'subject'; message = 'Use a subject or break name of at most 100 characters.'; }
        else if (minutes(slot.start) === null) { field = 'start'; message = 'Choose a valid start time.'; }
        else if (minutes(slot.end) === null || slot.start >= slot.end) { field = 'end'; message = 'Choose an end time after the start time.'; }
        if (field) { setError(''); setGuide({ index, field, message }); return; }
      }
      const sorted = editor.slots.map((slot, index) => ({ ...slot, index })).sort((a, b) => a.start.localeCompare(b.start));
      for (let index = 1; index < sorted.length; index += 1) {
        if (sorted[index - 1].end > sorted[index].start) {
          const previous = sorted[index - 1];
          setError('');
          setGuide({ index: sorted[index].index, field: 'start', message: `This overlaps ${previous.subject.trim()} (${previous.start}–${previous.end}). Choose a different time.` });
          return;
        }
      }
    }
    setBusy(true);
    setError('');
    setGuide(null);
    try {
      await saveTeacherTimetable({ className: data.className, date: editor.date, scope, version: data.version, ...(reset ? { reset: true } : {
        slots: editor.slots.map(({ subject, start, end }) => ({ subject, start, end })),
      }) });
      setEditor(null);
      setNotice(reset ? 'Temporary schedule removed.' : 'Timetable saved for the selected duration.');
      setRevision((value) => value + 1);
    } catch (failure) { setError(failure.message); }
    finally { setBusy(false); }
  }

  function changeQuery(next) {
    if (busy) return;
    if (editor && !window.confirm('Discard the changes you are editing?')) return;
    setEditor(null);
    setGuide(null);
    setNotice('');
    setQuery(next);
  }

  return <section className={`tt-panel${teacher ? ' tt-teacher' : ' tt-student'}`} aria-label={teacher ? 'Class timetable' : 'My class schedule'}>
    <div className="tt-hero"><span aria-hidden="true">✦ ☾ ✦</span><h3>{teacher ? 'Class timetable' : 'My Class Schedule'}</h3>
      <p>{teacher ? 'Create a weekly rhythm, with flexible changes for any date.' : 'A little plan for a brilliant week!'}</p>
      {data?.className && <strong>{data.className}</strong>}
    </div>
    {error && !editor && <p role="alert" className="tt-error">{error} <button type="button" onClick={() => setRevision((value) => value + 1)}>Try again</button></p>}
    {notice && <p role="status">{notice}</p>}
    {data && <>
      {teacher && <label className="tt-class">Class <select disabled={busy} value={data.className || ''} onChange={(event) => changeQuery({ className: event.target.value })}>
        {!data.className && <option value="">No assigned classes</option>}
        {data.classes.map((name) => <option key={name}>{name}</option>)}
      </select></label>}
      {!data.period && <p>{teacher ? 'Ask your school admin to set the Progress Graph dates before creating a timetable.' : 'Your school has not set the school period yet.'}</p>}
      {data.period && data.date && <>
        <WeekControls data={data} busy={busy} onDate={(date) => changeQuery({ ...query, date })} />
        <button type="button" disabled={busy} onClick={() => {
          if (editor && !window.confirm('Discard the changes you are editing?')) return;
          setEditor(null);
          setRevision((value) => value + 1);
        }}>Refresh schedule</button>
        {teacher && <div className="tt-subjects"><strong>Registered subjects</strong><span>Drag a subject onto a day or select Edit day. You can also add your own.</span>
          <div>{data.subjects.length ? data.subjects.map((subject) => <span className="tt-chip" key={subject} draggable={!busy} onDragStart={(event) => event.dataTransfer.setData('text/plain', subject)}>{subject}</span>) : <small>No registered subjects for this class yet.</small>}</div>
        </div>}
        <Week days={data.days} teacher={teacher} busy={busy} onEdit={openEditor} onDropSubject={openEditor} />
      </>}
    </>}
    {editor && <div className="tt-editor">
      <div className="tt-editor-heading"><div><h4>Edit {dateLabel(editor.date, { weekday: 'long', day: 'numeric', month: 'long' })}</h4>
        <p>Drag subjects between time slots, or edit the subject and times directly.</p></div>
        <button type="button" disabled={busy} onClick={() => { if (window.confirm('Discard the changes you are editing?')) setEditor(null); }}>Close</button></div>
      {editor.slots.map((slot, index) => <div className="tt-slot-editor" key={index} draggable={!busy} onDragStart={(event) => { event.dataTransfer.setData('application/x-timetable-index', String(index)); }}
        onDragOver={(event) => event.preventDefault()} onDrop={(event) => {
          event.preventDefault();
          if (busy) return;
          const value = event.dataTransfer.getData('application/x-timetable-index');
          if (!value) return;
          const from = Number(value);
          if (!Number.isInteger(from) || from < 0 || from >= editor.slots.length || from === index) return;
          setGuide(null);
          setEditor((current) => {
            const slots = current.slots.map((item) => ({ ...item }));
            [slots[from].subject, slots[index].subject] = [slots[index].subject, slots[from].subject];
            return { ...current, slots };
          });
        }}>
        <span aria-hidden="true">⠿</span>
        {['subject', 'start', 'end'].map((field) => <label key={field} className={guide?.index === index && guide.field === field ? 'tt-guided-field' : ''}>
          {field === 'subject' ? 'Subject' : field === 'start' ? 'From' : 'To'}
          <input ref={(element) => { fieldRefs.current[`${index}-${field}`] = element; }} disabled={busy}
            aria-label={field === 'subject' ? 'Subject' : field === 'start' ? 'From' : 'To'}
            aria-invalid={guide?.index === index && guide.field === field && Boolean(guide.message)}
            list={field === 'subject' ? 'tt-registered-subjects' : undefined} type={field === 'subject' ? 'text' : 'time'}
            maxLength={field === 'subject' ? 100 : undefined} value={slot[field]} onChange={(event) => updateSlot(index, field, event.target.value)} />
          {guide?.index === index && guide.field === field && (guide.message
            ? <small role="alert" className="tt-error">{guide.message}</small>
            : <small>Next: {field === 'subject' ? 'enter a subject' : 'review time'}</small>)}
        </label>)}
        <button type="button" disabled={busy} onClick={() => {
          setGuide(null);
          setEditor((current) => ({ ...current, slots: current.slots.filter((_, i) => i !== index) }));
        }} aria-label={`Remove ${slot.subject || 'class'}`}>Remove</button>
      </div>)}
      <datalist id="tt-registered-subjects">{data?.subjects.map((subject) => <option key={subject} value={subject} />)}</datalist>
      <button type="button" disabled={busy} onClick={() => {
        setGuide({ index: editor.slots.length, field: 'subject' });
        setEditor((current) => ({ ...current, slots: [...current.slots, newSlot(current.slots)] }));
      }}>+ Add class or break</button>
      <label className={`tt-duration${guide?.field === 'scope' ? ' tt-guided-field' : ''}`}>Apply this day's schedule for
        <select ref={(element) => { fieldRefs.current['scope-scope'] = element; }} aria-label="Apply this day's schedule for"
          aria-invalid={guide?.field === 'scope' && Boolean(guide.message)}
          disabled={busy} value={scope} onChange={(event) => { setScope(event.target.value); setGuide(null); }}><option value="">Choose duration</option>
          {Object.entries(scopeLabels).map(([key, label]) => <option key={key} value={key}>{label}</option>)}</select>
        {guide?.field === 'scope' && guide.message && <small role="alert" className="tt-error">{guide.message}</small>}
      </label>
      <p className="tt-hint">You are editing the displayed day. Saving replaces the whole selected weekday for that duration. Day overrides week, week overrides month, and month overrides the school-period schedule; more specific changes stay in place.</p>
      {error && <p ref={errorRef} role="alert" className="tt-error">{error}</p>}
      <div className="tt-editor-actions"><button type="button" disabled={busy} onClick={() => save(false)}>{busy ? 'Saving…' : 'Save schedule'}</button>
        <button type="button" disabled={busy || !scope || scope === 'year'} onClick={() => save(true)}>Remove temporary schedule</button></div>
    </div>}
  </section>;
}

export function TeacherTimetable() { return <Timetable teacher />; }
export function StudentTimetable() { return <Timetable teacher={false} />; }
