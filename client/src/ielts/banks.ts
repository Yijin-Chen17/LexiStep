import { BANK_VERSION, type BankQuestion, type GreBank } from '../../../shared/gre-bank.ts';

const content = (text: string) => ({ text, asset_ids: [] });
const judgement = ['TRUE', 'FALSE', 'NOT GIVEN'];

function choice(number: number, prompt: string, labels: string[], answer: string, explanation: string): BankQuestion {
  return {
    id: 'q' + number, number: String(number), group: 'Set 1', section: 'verbal', type: 'single_choice',
    material_ids: ['passage'], prompt: content(prompt), selection: { min: 1, max: 1 },
    options: labels.map((text, index) => {
      const label = String.fromCharCode(65 + index);
      return { id: label, label, text };
    }),
    answer: [answer], explanation: content(explanation), source: [],
    answer_evidence: { kind: 'original', source: [], note: 'LexiStep 原创专项练习' },
  };
}

export const readingBank: GreBank = {
  schema_version: BANK_VERSION, category: 'ielts-reading', bank_id: 'lexistep-ielts-reading-01',
  title: '雅思阅读 · The library of things', assets: [], documents: [],
  materials: [{ id: 'passage', title: 'The library of things', source: [], content: content(
    'In 2022, the Eastford library began lending tools alongside books. The original aim was to help residents save money on equipment they would rarely use. Staff expected electric drills to be the most popular items. In fact, during the first year, sewing machines were borrowed twice as often as drills.\n\nAt first, tools had to be returned within three days. After borrowers reported that this was too short for weekend projects, the library extended the loan period to a week. The change applied to all tools except carpet cleaners, for which there was already a long waiting list.\n\nA survey found that most borrowers had postponed buying a tool since joining the scheme. The library has not yet tracked whether these purchases were eventually made.'
  ) }],
  questions: [
    choice(1, 'Sewing machines were borrowed more often than drills in the first year.', judgement, 'A',
      '第一段的 twice as often 表明缝纫机的借用次数是电钻的两倍。'),
    choice(2, 'Carpet cleaners can now be borrowed for a full week.', judgement, 'B',
      '第二段的 except carpet cleaners 明确排除了地毯清洗机。'),
    choice(3, 'The library charges a fee for returning tools late.', judgement, 'C',
      '文章说明了借期，但没有提到逾期费用，无法判断是否收费。'),
    choice(4, 'What does the survey show about buying tools?',
      ['Most borrowers delayed a purchase.', 'No borrower bought a tool.', 'Most people bought cheaper tools.'], 'A',
      'postponed 表示推迟。图书馆尚未追踪这些人最终是否购买。'),
  ],
};

export const listeningBank: GreBank = {
  schema_version: BANK_VERSION, category: 'ielts-listening', bank_id: 'lexistep-ielts-listening-01',
  title: '雅思听力 · A change of plan', assets: [], documents: [],
  materials: [{ id: 'passage', title: 'A message for volunteers', source: [], content: content(
    "Hi, this is Sam with a quick update about Saturday's river clean-up. We usually meet by the footbridge, but the path there is closed. Please come to the entrance of the rowing club instead. The car park opposite the club is free until noon. I'll be there from eight thirty to unload the van. Everyone else should arrive at a quarter to nine, so we can get started at nine. We've got gloves and rubbish bags for everyone this time. Just remember to bring your own drinking water."
  ) }],
  questions: [
    choice(1, 'Where should the volunteers meet?', ['By the footbridge', 'At the rowing club entrance', 'In the car park'], 'B',
      '往常集合的步行桥附近道路封闭，这次改在赛艇俱乐部门口集合。'),
    choice(2, 'When should the volunteers arrive?', ['8:30', '8:45', '9:00'], 'B',
      'a quarter to nine 是 8:45。8:30 是 Sam 卸货的时间，9:00 才开始活动。'),
    choice(3, 'What should volunteers bring?', ['Gloves', 'Rubbish bags', 'Drinking water'], 'C',
      '组织方会提供手套和垃圾袋，志愿者需要自带饮用水。'),
  ],
};
