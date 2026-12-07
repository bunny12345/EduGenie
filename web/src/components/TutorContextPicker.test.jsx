import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import TutorContextPicker from './TutorContextPicker';

const props = {
  subjects: ['Science', 'Mathematics'], subject: 'Science', units: [], unitId: '',
  unitsReady: false, onSubjectChange: jest.fn(), onUnitChange: jest.fn(),
};

test('subjects appear when they arrive, and choosing one opens its units without choosing a unit', () => {
  const onSubjectChange = jest.fn();
  const onUnitChange = jest.fn();
  const { rerender } = render(<TutorContextPicker {...props} subjects={[]} onSubjectChange={onSubjectChange} onUnitChange={onUnitChange} />);
  expect(screen.getByText('No subjects available yet.')).toBeInTheDocument();
  rerender(<TutorContextPicker {...props} onSubjectChange={onSubjectChange} onUnitChange={onUnitChange} />);
  fireEvent.click(screen.getByRole('option', { name: 'Mathematics' }));
  expect(onSubjectChange).toHaveBeenCalledWith('Mathematics');
  expect(screen.getByRole('combobox', { name: 'Unit' })).toHaveAttribute('aria-expanded', 'true');
  expect(onUnitChange).not.toHaveBeenCalled();
  rerender(<TutorContextPicker {...props} subject="Mathematics" unitsReady units={[{ id: 'math', title: 'Fractions' }]}
    onSubjectChange={onSubjectChange} onUnitChange={onUnitChange} />);
  fireEvent.click(screen.getByRole('option', { name: 'Fractions' }));
  expect(onUnitChange).toHaveBeenCalledWith('math');
  expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
});

test('the existing default subject can be picked, and empty/error menus remain dismissible by keyboard', () => {
  const { rerender } = render(<TutorContextPicker {...props} unitsReady />);
  fireEvent.keyDown(screen.getByRole('option', { name: 'Science' }), { key: 'End' });
  expect(screen.getByRole('option', { name: 'Mathematics' })).toHaveFocus();
  fireEvent.click(screen.getByRole('option', { name: 'Science' }));
  expect(screen.getByText('No units available for this subject yet.')).toBeInTheDocument();
  rerender(<TutorContextPicker {...props} unitError="Units unavailable. Please try again." />);
  expect(screen.getByText('Units unavailable. Please try again.')).toBeInTheDocument();
  fireEvent.keyDown(screen.getByRole('combobox', { name: 'Unit' }), { key: 'Escape' });
  expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
  expect(screen.getByRole('combobox', { name: 'Unit' })).toHaveFocus();
});

test('an existing lesson is preserved on entry; manual pickers close on outside clicks', () => {
  const onUnitChange = jest.fn();
  render(<TutorContextPicker {...props} unitId="unit" unitsReady units={[{ id: 'unit', title: 'Plants' }]} onUnitChange={onUnitChange} />);
  expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
  expect(screen.getByRole('combobox', { name: 'Unit' })).toHaveTextContent('Plants');
  fireEvent.click(screen.getByRole('combobox', { name: 'Unit' }));
  fireEvent.mouseDown(document.body);
  expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
  expect(onUnitChange).not.toHaveBeenCalled();
});
