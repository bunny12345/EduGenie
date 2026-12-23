import { ServiceUnavailableException } from '@nestjs/common';
import { subjectLanguageName } from './sam-languages';
import type { MasteryStep } from './mastery-path';

const scripts: Record<string, string> = {
  English: 'Latin', French: 'Latin', German: 'Latin', Spanish: 'Latin',
  Hindi: 'Devanagari', Marathi: 'Devanagari', Sanskrit: 'Devanagari', Nepali: 'Devanagari',
  Konkani: 'Devanagari', Maithili: 'Devanagari', Dogri: 'Devanagari',
  Malayalam: 'Malayalam', Tamil: 'Tamil', Telugu: 'Telugu', Kannada: 'Kannada',
  Assamese: 'Bengali', Bengali: 'Bengali', Gujarati: 'Gujarati', Punjabi: 'Gurmukhi',
  Urdu: 'Arabic', Arabic: 'Arabic', Sindhi: 'Arabic|Devanagari', Kashmiri: 'Arabic|Devanagari',
  Odia: 'Oriya', Manipuri: 'Meetei_Mayek|Bengali', Santali: 'Ol_Chiki',
  Chinese: 'Han', Japanese: 'Han|Hiragana|Katakana',
};

export function masteryLanguage(subject: string) {
  const name = subjectLanguageName(subject);
  if (!name) return undefined;
  const script = scripts[name];
  const expected = new RegExp(script.split('|').map((s) => `\\p{Script=${s}}`).join('|'), 'u');
  const instruction = `OUTPUT LANGUAGE: ${name} only (${script.replace(/\|/g, ' or ')} script). Write every topic title, objective, lesson, bullet, example, visual label and detail, question, option, hint, explanation, rubric and feedback in ${name}. Do not switch languages based on the source, location or student input. Keep JSON keys and enum values in English.`;
  function matches(value?: string) {
    if (!value) return true;
    // A short original quotation inside a lesson is not the language of the surrounding explanation.
    const prose = value.replace(/“[^”\n]{1,80}”|"[^"\n]{1,80}"|‘[^’\n]{1,80}’/gu, '');
    const letters = (expected.test(prose) ? prose : value).match(/\p{L}/gu) ?? [];
    return letters.every((letter) => expected.test(letter) || /\p{Script=Common}/u.test(letter));
  }
  return { name, instruction, matches };
}

type Language = ReturnType<typeof masteryLanguage>;

export function checkMasteryLanguage(language: Language, fields: Record<string, string | undefined>) {
  if (!language) return;
  for (const [field, value] of Object.entries(fields)) {
    if (!language.matches(value)) {
      throw new ServiceUnavailableException(`Wrong language in ${field}. ${language.instruction}`);
    }
  }
}

export function stepLanguageFields(step: MasteryStep): Record<string, string> {
  const { title, teach, example, question, hint, explain, rubric, visual } = step;
  const fields: Record<string, string> = { title, teach, example, question, hint, explain, rubric };
  step.points?.forEach((point, i) => { fields[`points[${i}]`] = point; });
  step.options?.forEach((option, i) => { fields[`options[${i}]`] = option; });
  if (visual) fields['visual.title'] = visual.title;
  if (visual?.type === 'explore') {
    visual.items.forEach(({ label, detail, tag }, i) => {
      fields[`visual.items[${i}].label`] = label;
      fields[`visual.items[${i}].detail`] = detail;
      if (tag) fields[`visual.items[${i}].tag`] = tag;
    });
  }
  return fields;
}

const text = { type: 'string' };
const object = (properties: Record<string, unknown>) => ({
  type: 'object', properties, required: Object.keys(properties), additionalProperties: false,
});
const list = (items: object, minItems: number, maxItems = minItems) => ({ type: 'array', items, minItems, maxItems });
const textbook = { type: 'string', enum: ['textbook'] };
// Language subjects practise on the text itself, so every check is textbook-based.
const check = {
  title: text, question: text, kind: textbook, sourceIndex: { type: 'integer' },
};
const choice = {
  ...check, type: { type: 'string', enum: ['choice'] }, options: list(text, 3),
  correct: { type: 'integer', enum: [0, 1, 2] }, hint: text, explain: text,
};
const writtenFields = {
  ...check, type: { type: 'string', enum: ['written'] }, written: { type: 'boolean', enum: [true] }, rubric: text,
};
const written = object(writtenFields);
const explore = object({
  type: { type: 'string', enum: ['explore'] }, title: text,
  layout: { type: 'string', enum: ['grid', 'flow', 'timeline'] },
  items: list(object({ label: text, detail: text }), 2, 6),
});
const teaching = {
  teach: text, points: list(text, 2, 3), example: text,
  visual: { anyOf: [{ type: 'null' }, explore] },
};

const numericFields = {
  ...check, type: { type: 'string', enum: ['number'] }, answer: { type: 'number' },
  tolerance: { type: 'number', minimum: 0 }, unit: text, hint: text, explain: text,
};
const formula = object({
  type: { type: 'string', enum: ['formula'] }, title: text, display: text, result: text, unit: text, expression: text,
  variables: list(object({
    name: text, label: text, min: { type: 'number' }, max: { type: 'number' },
    step: { type: 'number' }, value: { type: 'number' }, unit: text,
  }), 1, 4),
  view: { type: 'string', enum: ['graph', 'dots', 'line'] }, xVar: text,
  scaleMin: { type: 'number' }, scaleMax: { type: 'number' },
});
const generalExplore = object({
  ...explore.properties,
  items: list(object({ label: text, detail: text, tag: text }), 2, 6),
});
const generalTeaching = { ...teaching, visual: { anyOf: [{ type: 'null' }, generalExplore, formula] } };

function masteryChecks(textbookOnly: boolean, teach = false, allowChoice = true) {
  const kind = { type: 'string', enum: textbookOnly ? ['textbook'] : ['textbook', 'scenario'] };
  const fields = [numericFields, writtenFields, ...(allowChoice ? [choice] : [])];
  return { anyOf: fields.map((grading) => object({ ...grading, ...(teach ? generalTeaching : {}), kind })) };
}

export function masterySessionSchema(textbookOnly: boolean) {
  return {
    name: 'mastery_session',
    schema: object({ sessions: list(object({
      id: { type: 'integer' },
      basic: masteryChecks(textbookOnly, true),
      application: masteryChecks(textbookOnly),
      reasoning: masteryChecks(textbookOnly, false, false),
      recovery: masteryChecks(textbookOnly),
    }), 1) }),
  };
}

export function masteryAssessmentSchema(textbookOnly: boolean) {
  return {
    name: 'mastery_assessment',
    schema: object({
      final: list(masteryChecks(textbookOnly, false, false), 2),
      review: list(masteryChecks(textbookOnly), 3),
    }),
  };
}

export function masteryBiteSizeSchema(textbookOnly: boolean) {
  return {
    name: 'mastery_bite_size',
    schema: object({
      concepts: list(masteryChecks(textbookOnly, true), 4, 5),
      final: list(masteryChecks(textbookOnly, false, false), 2),
    }),
  };
}

export const languageSession = {
  name: 'language_session',
  schema: object({ sessions: list(object({
    id: { type: 'integer' },
    basic: object({ ...teaching, ...choice }),
    application: object(choice),
    reasoning: written,
    recovery: object(choice),
  }), 1) }),
};

export const languageAssessment = {
  name: 'language_assessment',
  schema: object({ final: list(written, 2), review: list({ anyOf: [object(choice), written] }, 3) }),
};

export const languageBiteSize = {
  name: 'language_bite_size',
  schema: object({ concepts: list(object({ ...teaching, ...choice }), 4, 5), final: list(written, 2) }),
};

export const languageInstructions = `Write all teaching, questions, choices, hints, explanations and rubrics in the subject language and its script. Keep JSON keys, type and kind values in English. Use integer excerpt IDs.
For "choice" give exactly three different plausible options with one unambiguous answer and its zero-based "correct" index. Do not use true/false, matching or fill-in check types. Use "written" with a specific marking rubric for interpretation, accepting alternative answers supported by the text. Never use numeric checks.`;
