import { wordForPractice } from './study.ts';
import type { VocabularyProgress } from './study.ts';
import { normalizeTerm } from './vocabulary.ts';
import type { VocabularyWord } from './vocabulary.ts';

export function indexWords(words: readonly VocabularyWord[], progress: VocabularyProgress) {
  return words.map((base) => {
    const word = wordForPractice(progress, base);
    return { word, term: normalizeTerm(word.term), definitions: normalizeTerm(word.lines.join('\n')) };
  });
}

export function searchWords(index: ReturnType<typeof indexWords>, query: string) {
  const term = normalizeTerm(query);
  const matches: VocabularyWord[] = [];
  for (const entry of index) {
    if (!term || entry.term.includes(term) || entry.definitions.includes(term)) matches.push(entry.word);
  }
  return matches;
}
