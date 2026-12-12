import { wordForPractice } from './study.ts';
import type { VocabularyProgress } from './study.ts';
import type { VocabularyWord } from './vocabulary.ts';

export function indexWords(words: readonly VocabularyWord[], progress: VocabularyProgress) {
  return words.map((base) => {
    const word = wordForPractice(progress, base);
    return { word, definitions: word.lines.join('\n').normalize('NFKC').toLowerCase() };
  });
}

export function searchWords(index: ReturnType<typeof indexWords>, query: string) {
  const term = query.trim().normalize('NFKC').toLowerCase();
  const matches: VocabularyWord[] = [];
  for (const { word, definitions } of index) {
    if (!term || word.id.includes(term) || definitions.includes(term)) matches.push(word);
  }
  return matches;
}
