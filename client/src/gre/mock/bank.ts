import { BLANK_BANK_VERSION, validateBank } from '../../../../shared/gre-bank.ts';
import { verbalMaterials, verbalQuestions } from './verbal.ts';
import { quantMaterials, quantQuestions } from './quant.ts';

export const mockBank = validateBank({
  schema_version: BLANK_BANK_VERSION,
  bank_id: 'lexistep-practice-set-01',
  title: '原创模考训练卷 01',
  documents: [], assets: [],
  materials: [...verbalMaterials, ...quantMaterials],
  questions: [...verbalQuestions, ...quantQuestions],
});
