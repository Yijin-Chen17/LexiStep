import { isCorrect, normalizeAnswer } from '../../client/src/vocabulary/vocabulary.ts';

const negators = new Set(['不', '没', '没有', '未', '无', '非', '并非', '不能', '无法', '毫无']);
const opposites = [
  [['上坡', '上坡路', '向上的斜坡', '上斜'], ['下坡', '下坡路', '向下的斜坡', '下斜']],
  [['上升', '升高'], ['下降', '降低']],
  [['增加', '增多', '增大'], ['减少', '减小']],
  [['变强', '增强', '加强'], ['变弱', '减弱', '削弱']],
  [['宽容', '宽厚'], ['苛刻', '严苛']],
  [['贪婪', '贪得无厌'], ['知足', '慷慨']],
];
const adjectiveKinds = new Set(['a', 'adj']);

export function parseCilin(text) {
  const index = new Map();
  for (const line of text.split(/\r?\n/)) {
    const [code, ...words] = line.trim().split(/\s+/);
    if (!/^[A-Z][a-z]\d{2}[A-Z]\d{2}[=#@]$/.test(code)) continue;
    for (const word of words) {
      const key = normalizeAnswer(word);
      if (!key) continue;
      if (!index.has(key)) index.set(key, new Set());
      index.get(key).add(code);
    }
  }
  if (!index.size) throw new Error('词林文件中没有可识别的编码行。');
  return index;
}

function describe(text, jieba) {
  const key = normalizeAnswer(text);
  const tokens = key ? jieba.tag(key, true) : [];
  const last = tokens.at(-1);
  const hasDe = last?.word === '的';
  return {
    key,
    base: hasDe ? key.slice(0, -1) : key,
    hasDe,
    adverbialDe: last?.word === '地' && last.tag === 'uv',
    adjective: tokens.length === (hasDe ? 2 : 1) && /^a/.test(tokens[0]?.tag ?? ''),
    negated: tokens.some(({ word }) => negators.has(word)),
    causative: tokens.length > 1 && ['使', '让', '令'].includes(tokens[0].word),
    tokens,
  };
}

function overlap(a, b) {
  if (!a || !b) return 0;
  const counts = new Map();
  for (const char of a) counts.set(char, (counts.get(char) ?? 0) + 1);
  let common = 0;
  for (const char of b) {
    const count = counts.get(char);
    if (count) {
      common += 1;
      counts.set(char, count - 1);
    }
  }
  return (2 * common) / ([...a].length + [...b].length);
}

function compare(input, reference, cilin) {
  const answer = input.base;
  const target = reference.base;
  const answerGroups = cilin.get(answer);
  const targetGroups = cilin.get(target);
  const common = [...(answerGroups ?? [])].filter((code) => targetGroups?.has(code));
  const sameGroup = common.some((code) => code.endsWith('='));
  const related = common.some((code) => code.endsWith('#'));
  const unambiguous = sameGroup && answerGroups.size === 1 && targetGroups.size === 1;
  const antonym = opposites.some(([first, second]) => (
    (first.includes(answer) && second.includes(target)) || (second.includes(answer) && first.includes(target))
  ));
  const inverted = answer !== target && [...negators].some((word) => answer === word + target || target === word + answer);
  const conflicts = [
    antonym && '反义',
    (inverted || input.negated !== reference.negated) && '否定形式不同',
    input.causative !== reference.causative && '使动形式不同',
    input.adverbialDe !== reference.adverbialDe && '地字形式不同',
  ].filter(Boolean);
  const suffixChanged = input.hasDe !== reference.hasDe;
  const safeSuffix = !suffixChanged || (adjectiveKinds.has(reference.kind) && input.adjective && reference.adjective);
  const suffixMatch = answer === target && suffixChanged && safeSuffix;
  const literal = overlap(answer, target);
  const acceptedBy = conflicts.length || !safeSuffix ? null
    : suffixMatch ? '形容词的字变体' : unambiguous ? '唯一词林同义组' : null;
  return {
    meaning: reference.meaning,
    literal,
    sameGroup,
    related,
    conflicts,
    acceptedBy,
    score: 0.65 * (sameGroup ? 1 : related ? 0.5 : 0) + 0.35 * literal,
  };
}

export function createGrader(words, jieba, cilin) {
  const byId = new Map();
  for (const word of words) {
    const senses = word.senses.map((sense) => ({ ...sense, ...describe(sense.meaning, jieba) }));
    byId.set(word.id, { word, senses });
  }

  return (term, answer) => {
    const entry = byId.get(term.trim().toLowerCase());
    if (!entry?.senses.length) return { decision: 'review', reason: '没有可比对的释义', exact: false, loose: false };
    if (isCorrect(answer, entry.word)) return { decision: 'accept', reason: '匹配词库释义', exact: true, loose: true };
    const input = describe(answer, jieba);
    const candidates = entry.senses.map((sense) => compare(input, sense, cilin));
    candidates.sort((a, b) => Number(Boolean(b.acceptedBy)) - Number(Boolean(a.acceptedBy)) ||
      Number(Boolean(a.conflicts.length)) - Number(Boolean(b.conflicts.length)) || b.score - a.score);
    const best = candidates[0];
    return {
      decision: best.acceptedBy ? 'accept' : 'review',
      reason: best.acceptedBy ?? '需要人工确认',
      exact: false,
      loose: candidates.some((sense) => sense.sameGroup || sense.literal >= 0.75),
      tokens: input.tokens,
      candidates,
    };
  };
}
