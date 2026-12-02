import type { GreBank } from '../../../shared/gre-bank.ts';
import { BANK_VERSION, COMPARISON_LABELS } from '../../../shared/gre-bank.ts';

const content = (text: string) => ({ text, asset_ids: [] });
const base = { group: 'Demo', source: [], answer_evidence: { kind: 'original' as const, source: [], note: 'LexiStep 原创演示题。' } };
const options = (...labels: string[]) => labels.map((text, index) => ({ id: `option-${index}`, label: String.fromCharCode(65 + index), text }));

export const sampleBank: GreBank = {
  schema_version: BANK_VERSION,
  bank_id: 'lexistep-gre-demo',
  title: 'GRE 刷题演示',
  assets: [], documents: [],
  materials: [{ id: 'library', title: 'Reading passage', content: content('A public library replaced its annual reading competition with weekly discussion groups. The number of participants fell at first, but attendance at the groups became more consistent over the semester.'), source: [] }],
  questions: [
    { ...base, id: 'reading-1', number: '1', section: 'verbal', type: 'single_choice', material_ids: ['library'],
      prompt: content('Which statement is supported by the passage?'),
      options: options('The competition was held weekly.', 'Attendance at the new groups became more consistent.', 'The library closed during the semester.'),
      selection: { min: 1, max: 1 }, answer: ['option-1'], explanation: content('The last sentence describes the improvement in consistency.') },
    { ...base, id: 'quant-2', number: '2', section: 'quant', type: 'quantitative_comparison', material_ids: [],
      prompt: content('Quantity A: 3/8 of 24\nQuantity B: 30% of 30'),
      options: Object.entries(COMPARISON_LABELS).map(([id, text], index) => ({ id, label: String.fromCharCode(65 + index), text })),
      selection: { min: 1, max: 1 }, answer: ['equal'], explanation: content('Each quantity is 9.') },
    { ...base, id: 'verbal-3', number: '3', section: 'verbal', type: 'sentence_equivalence', material_ids: [],
      prompt: content('Since the itinerary was still subject to change, the dates should be considered ____.'),
      options: options('permanent', 'provisional', 'unrelated', 'tentative', 'redundant', 'inevitable'),
      selection: { min: 2, max: 2 }, answer: ['option-1', 'option-3'] },
    { ...base, id: 'quant-4', number: '4', section: 'quant', type: 'multiple_choice', material_ids: [],
      prompt: content('Select every integer that is a multiple of both 3 and 4.'),
      options: options('12', '18', '24', '30'), selection: { min: 1, max: 4 }, answer: ['option-0', 'option-2'] },
  ],
};
