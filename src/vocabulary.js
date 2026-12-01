const han = /\p{Script=Han}/u;
const partOfSpeech = /^\s*(n|adj|a|adv|v|vt|vi|prep|conj|pron|num|int|art|aux|det)\.\s*/i;
const termHeader = /^(word|term|english|单词|英文|英文单词)$/i;
const meaningHeader = /^(definition|meaning|translation|chinese|释义|中文|中文释义|翻译|定义)$/i;

function parseRows(text) {
  const rows = [];
  let row = [];
  let field = '';
  let quoted = false;
  let closedQuote = false;
  const source = text.replace(/^\ufeff/, '').replace(/\r\n?/g, '\n');

  for (let index = 0; index < source.length; index += 1) {
    const character = source[index];
    if (character === '"' && quoted) {
      if (source[index + 1] === '"') {
        field += '"';
        index += 1;
      } else {
        quoted = false;
        closedQuote = true;
      }
    } else if (character === '"' && !field && !quoted && !closedQuote) {
      quoted = true;
    } else if (character === ',' && !quoted) {
      row.push(field);
      field = '';
      closedQuote = false;
    } else if (character === '\n' && !quoted) {
      rows.push([...row, field]);
      row = [];
      field = '';
      closedQuote = false;
    } else {
      if (!quoted && (closedQuote || character === '"')) {
        throw new Error(`第 ${rows.length + 1} 条记录中的 CSV 引号格式有误。`);
      }
      field += character;
    }
  }
  if (quoted) throw new Error('CSV 中有未闭合的引号，请检查文件后重试。');
  if (field || row.length) rows.push([...row, field]);
  return rows;
}

function splitMeanings(text) {
  const items = [];
  let depth = 0;
  let start = 0;
  for (let index = 0; index < text.length; index += 1) {
    const character = text[index];
    if (/[（(【\[]/.test(character)) depth += 1;
    if (/[）)】\]]/.test(character) && depth > 0) depth -= 1;
    if (depth === 0 && /[；;，,、。!！?？/／|｜]/.test(character)) {
      items.push(text.slice(start, index).trim());
      start = index + 1;
    }
  }
  items.push(text.slice(start).trim());
  return items.filter(Boolean);
}

export function normalizeAnswer(value) {
  return value
    .replace(/[！-～]/g, (character) => String.fromCharCode(character.charCodeAt(0) - 0xfee0))
    .replace(/[\p{P}\s]/gu, '');
}

export function readVocabulary(text) {
  const records = new Map();
  const rows = parseRows(text).filter((row) => row.some((value) => value.trim()));
  if (!rows.length) throw new Error('词库文件是空的。');

  rows.forEach(([rawTerm, definition, ...extra], index) => {
    const term = rawTerm.trim();
    if (!term || definition === undefined || extra.length) throw new Error(`第 ${index + 1} 条记录需要英文单词和中文释义两列。`);
    if (index === 0 && termHeader.test(term) && meaningHeader.test(definition.trim())) return;
    if (!/[a-z]/i.test(term.normalize('NFKC')) || /[\r\n]/.test(term)) {
      throw new Error(`第 ${index + 1} 条记录的第一列需要英文单词。`);
    }
    const id = term.normalize('NFKC').toLowerCase();
    const record = records.get(id) ?? { id, term, lines: new Set() };
    for (const line of definition.split('\n')) {
      if (line.trim()) record.lines.add(line.trim());
    }
    records.set(id, record);
  });

  const words = [...records.values()].map(({ id, term, lines }) => {
    const senses = [...lines].flatMap((line) => {
      const kind = line.match(partOfSpeech)?.[1].toLowerCase() ?? '';
      return splitMeanings(line.replace(partOfSpeech, ''))
        .map((meaning) => ({ meaning, kind, key: normalizeAnswer(meaning) }))
        .filter(({ key }) => han.test(key));
    });
    const keys = new Set(senses.map((sense) => sense.key));
    return { id, term, lines: [...lines], senses, keys };
  });
  if (!words.some((word) => word.keys.size)) throw new Error('词库需要至少一个带中文释义的单词。');
  return words;
}

export function isCorrect(input, word) {
  return word.keys.has(normalizeAnswer(input));
}

function shuffle(items, random) {
  const shuffled = [...items];
  for (let index = shuffled.length - 1; index > 0; index -= 1) {
    const other = Math.floor(random() * (index + 1));
    [shuffled[index], shuffled[other]] = [shuffled[other], shuffled[index]];
  }
  return shuffled;
}

export function makeChoices(word, words, random = Math.random) {
  const correct = word.senses[0];
  const candidates = shuffle(words.filter((candidate) => candidate.id !== word.id && candidate.keys.size), random);
  const choices = [{ label: correct.meaning, correct: true }];
  const usedKeys = new Set(word.keys);
  const usedWords = new Set();
  for (const sameKind of [true, false]) {
    for (const candidate of candidates) {
      if (choices.length === 4) break;
      if (usedWords.has(candidate.id)) continue;
      const sense = candidate.senses.find((option) => {
        if (sameKind && option.kind !== correct.kind) return false;
        return !usedKeys.has(option.key);
      });
      if (!sense) continue;
      choices.push({ label: sense.meaning, correct: false });
      usedKeys.add(sense.key);
      usedWords.add(candidate.id);
    }
  }
  return choices.length >= 2 ? shuffle(choices, random) : [];
}
