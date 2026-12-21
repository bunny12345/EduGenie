import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { unitMasteryPath } from '../api';
import UnitMasteryPath from './UnitMasteryPath';

jest.mock('../api', () => ({ unitMasteryPath: jest.fn() }));

test('teaches with a worked example before revealing the independent check', async () => {
  unitMasteryPath.mockReset().mockResolvedValue({ path: {
    version: 0, completed: 0, total: 5, final: false, concepts: ['One', 'Two', 'Three'], turns: [],
    step: { title: 'Focus', teach: 'A lens bends light.', example: 'A magnifying glass gathers light.', question: 'Where do the rays meet?',
      kind: 'textbook', source: 'Light.pdf, page 8' },
  } });
  render(<UnitMasteryPath unit={{ id: 'physics-unit', title: 'Lenses' }} />);
  expect(await screen.findByText('A lens bends light.')).toBeInTheDocument();
  expect(screen.getByText('A magnifying glass gathers light.')).toBeInTheDocument();
  expect(screen.queryByText('Where do the rays meet?')).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Try the check' }));
  expect(screen.getByText('Where do the rays meet?')).toBeInTheDocument();
  expect(screen.getByText('Unit reference: Light.pdf, page 8')).toBeInTheDocument();
});

test('resumes the saved check, submits handwritten work, and shows the Unit badge', async () => {
  unitMasteryPath.mockReset();
  const path = {
    version: 9, completed: 4, total: 5, final: true, concepts: ['One', 'Two', 'Three'],
    step: { title: 'Apply the idea', question: 'Explain your diagram.', written: true },
    turns: [],
  };
  unitMasteryPath.mockResolvedValueOnce({ path }).mockResolvedValueOnce({
    path: { ...path, completed: 5, mastered: true, orchardCredited: true, step: null },
  });
  const url = 'data:image/png;base64,YQ==';
  render(<UnitMasteryPath unit={{ id: 'physics-unit', title: 'Lenses' }}
    preparePhoto={jest.fn().mockResolvedValue(url)} onAskSam={jest.fn()} />);
  expect(await screen.findByText('FINAL CHALLENGE · 2 OF 2')).toBeInTheDocument();
  expect(screen.getByRole('progressbar')).toHaveValue(4);
  fireEvent.change(screen.getByLabelText('Add a photo of your written work'), {
    target: { files: [new File(['work'], 'work.png', { type: 'image/png' })] },
  });
  expect(await screen.findByAltText('Your written work')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Check my answer' }));
  await waitFor(() => expect(unitMasteryPath).toHaveBeenLastCalledWith('physics-unit', expect.anything(), {
    action: 'answer', version: 9, answer: '', imageDataUrl: url,
  }));
  expect(await screen.findByText('🏅 Unit Mastered')).toBeInTheDocument();
  expect(screen.getByText('This Unit’s Orchard roots grew.')).toBeInTheDocument();
});
