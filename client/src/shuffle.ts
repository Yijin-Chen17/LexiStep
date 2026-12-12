export function shuffle<T>(items: readonly T[], random = Math.random) {
  const shuffled = [...items];
  for (let index = shuffled.length - 1; index > 0; index -= 1) {
    const other = Math.floor(random() * (index + 1));
    [shuffled[index], shuffled[other]] = [shuffled[other], shuffled[index]];
  }
  return shuffled;
}

// Lazy Fisher–Yates. Only remember swaps for positions that have been sampled.
export function* randomItems<T>(items: readonly T[], random = Math.random) {
  const swaps = new Map<number, number>();
  for (let end = items.length - 1; end >= 0; end -= 1) {
    const index = Math.floor(random() * (end + 1));
    const selected = swaps.get(index) ?? index;
    swaps.set(index, swaps.get(end) ?? end);
    swaps.delete(end);
    yield items[selected];
  }
}
