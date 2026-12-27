import { randomItems } from '../shuffle.ts';
import type { VocabularyWord } from './vocabulary.ts';

// Flashcards and spelling share the same draw. Retrying a miss must not consume
// a word from the next group or count the same word twice in the total.
export function practiceGroups(words: readonly VocabularyWord[], size: number, random = Math.random) {
  if (!Number.isInteger(size) || size <= 0) throw new RangeError('每组词数必须为正整数。');
  const pool = words.filter((word) => word.senses.length);
  const draw = randomItems(pool, random);
  const missed = new Set<VocabularyWord>();
  let drawn = 0;

  return {
    total: pool.length,
    get remaining() { return pool.length - drawn; },
    get groupNumber() { return Math.ceil(drawn / size); },
    get missed(): ReadonlySet<VocabularyWord> { return missed; },
    nextGroup() {
      const group: VocabularyWord[] = [];
      while (group.length < size) {
        const item = draw.next();
        if (item.done) break;
        group.push(item.value);
      }
      drawn += group.length;
      return group;
    },
    record(word: VocabularyWord, correct: boolean) {
      if (correct) missed.delete(word);
      else missed.add(word);
    },
  };
}

export function showPracticeMisses(list: HTMLElement, words: readonly VocabularyWord[], limit: number) {
  list.hidden = !words.length;
  for (const word of words.slice(0, limit)) {
    const row = document.createElement('li');
    row.textContent = `${word.term} · ${word.senses[0].meaning}`;
    list.append(row);
  }
  if (words.length > limit) {
    const more = document.createElement('li');
    more.textContent = `还有 ${words.length - limit} 个词，可分组重练`;
    list.append(more);
  }
}
