import React, { useEffect, useId, useMemo, useRef, useState } from 'react';

function Choice({ label, value, options, open, onToggle, onClose, onSelect, emptyMessage }) {
  const id = useId();
  const trigger = useRef(null);
  const menu = useRef(null);
  useEffect(() => {
    if (open && options.length) {
      const selected = menu.current?.querySelector('[aria-selected="true"]');
      (selected || menu.current?.querySelector('[role="option"]'))?.focus({ preventScroll: true });
    }
  }, [open, options]);

  function onKeyDown(event) {
    if (event.key === 'Escape') {
      event.preventDefault();
      onClose();
      trigger.current?.focus();
    } else if (event.key === 'Tab') {
      onClose();
    } else if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) {
      event.preventDefault();
      if (!open) { onToggle(); return; }
      const buttons = Array.from(menu.current?.querySelectorAll('[role="option"]') || []);
      const index = buttons.indexOf(document.activeElement);
      const next = event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length - 1
        : (index + (event.key === 'ArrowDown' ? 1 : -1) + buttons.length) % buttons.length;
      buttons[next]?.focus();
    } else if (open && event.key.length === 1 && event.key !== ' ') {
      const index = options.findIndex((option) => option.label.toLowerCase().startsWith(event.key.toLowerCase()));
      if (index >= 0) menu.current?.querySelectorAll('[role="option"]')[index]?.focus();
    }
  }

  return <div className="eg-ai-picker" onKeyDown={onKeyDown}>
    <button ref={trigger} type="button" className="eg-ai-select eg-ai-picker-trigger"
      role="combobox" aria-label={label} aria-haspopup="listbox" aria-expanded={open}
      aria-controls={open ? id : undefined} onClick={onToggle}>
      <span>{options.find((option) => option.value === value)?.label || `Select a ${label.toLowerCase()}`}</span>
    </button>
    {open && <div ref={menu} id={id} role="listbox" aria-label={label} className="eg-ai-picker-menu">
      {options.length ? options.map((option) => <button key={option.value} type="button"
        role="option" aria-selected={value === option.value} tabIndex={-1}
        onClick={() => onSelect(option.value)}>{option.label}</button>)
        : <p role="status">{emptyMessage}</p>}
    </div>}
  </div>;
}

export default function TutorContextPicker({ subjects, subject, units, unitId, unitsReady, unitError, onSubjectChange, onUnitChange }) {
  // Existing lesson/deep-link entry points keep their selection and conversation unobstructed.
  const [open, setOpen] = useState(unitId ? null : 'subject');
  const root = useRef(null);
  const subjectOptions = useMemo(() => subjects.map((value) => ({ value, label: value })), [subjects]);
  const unitOptions = useMemo(() => [
    ...(unitId ? [{ value: '', label: 'Select a unit' }] : []),
    ...units.map((unit) => ({ value: String(unit.id), label: unit.title })),
  ], [units, unitId]);
  useEffect(() => {
    function dismiss(event) {
      if (!root.current?.contains(event.target)) setOpen(null);
    }
    document.addEventListener('mousedown', dismiss);
    return () => document.removeEventListener('mousedown', dismiss);
  }, []);
  return <div ref={root} className="eg-ai-context-row">
    <Choice label="Subject" value={subject} options={subjectOptions} open={open === 'subject'}
      onToggle={() => setOpen(open === 'subject' ? null : 'subject')} onClose={() => setOpen(null)}
      emptyMessage="No subjects available yet."
      onSelect={(value) => { setOpen('unit'); onSubjectChange(value); }} />
    <Choice label="Unit" value={unitId} options={unitOptions} open={open === 'unit'}
      onToggle={() => setOpen(open === 'unit' ? null : 'unit')} onClose={() => setOpen(null)}
      emptyMessage={unitError || (!subject ? 'Choose a subject first.' : unitsReady
        ? 'No units available for this subject yet.' : 'Fetching available units...')}
      onSelect={(value) => { setOpen(null); onUnitChange(value); }} />
  </div>;
}
