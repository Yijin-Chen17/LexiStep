import type { Box } from '../../../../shared/gre-bank.ts';

export interface PdfText {
  text: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface TextRow {
  x: number;
  y: number;
  right: number;
  bottom: number;
  text: string;
  parts: PdfText[];
}

const anchor = /^(?:question\s+)?(\d{1,3})\s*[.)．、](?:\s*|$)/i;
const option = /^(?:\(([A-L])\)|([A-L])[.)．])(?:\s*|$)/i;

export function textRows(items: readonly PdfText[]): TextRow[] {
  const rows: { y: number; items: PdfText[] }[] = [];
  for (const item of [...items].sort((first, second) => first.y - second.y || first.x - second.x)) {
    const last = rows.at(-1);
    if (last && Math.abs(last.y - item.y) <= 0.006) last.items.push(item);
    else rows.push({ y: item.y, items: [item] });
  }
  return rows.map(({ items: row, y }) => {
    row.sort((first, second) => first.x - second.x);
    const parts: PdfText[] = [];
    let text = '';
    for (const item of row) {
      const previous = parts.at(-1);
      if (previous && previous.text === item.text && Math.abs(previous.x - item.x) < 0.001 &&
          Math.abs(previous.y - item.y) < 0.001 && Math.abs((previous.width || 0) - (item.width || 0)) < 0.001) continue;
      const gap = previous ? item.x - previous.x - previous.width : Infinity;
      // Tight adjacent pieces can be fragments of one printed word in PDF.js.
      const joined = previous && previous.width > 0 && gap >= -0.001 && gap <= 0.0008 &&
        /[a-z]$/i.test(previous.text) && /^[a-z]/i.test(item.text);
      text += (parts.length && !joined ? ' ' : '') + item.text;
      parts.push(item);
    }
    const right = Math.max(...parts.map((item) => item.x + (item.width || 0)));
    const bottom = Math.max(...parts.map((item) => item.y + (item.height || 0.014)));
    return { x: parts[0].x, y, right, bottom, parts, text };
  });
}

export function suggestQuestionBoxes(items: readonly PdfText[], columns = 1): { number: string; labels: string[]; box: Box }[] {
  const ranges = columns === 2 ? [[0.025, 0.5], [0.5, 0.975]] : [[0.025, 0.975]];
  return ranges.flatMap(([left, right]) => {
    const rows = textRows(items.filter((item) => item.x >= left && item.x < right));
    const starters = rows.flatMap((row) => {
      const match = row.x <= left + 0.23 * (right - left) && row.y >= 0.035 && row.y < 0.955 && anchor.exec(row.text);
      return match ? [{ ...row, number: match[1] }] : [];
    });
    return starters.flatMap((row, index) => {
      const top = Math.max(0, row.y - 0.008);
      const last = rows.at(-1)?.y ?? row.y;
      const bottom = Math.min(0.99, starters[index + 1] ? starters[index + 1].y - 0.011 : last + 0.043);
      if (bottom - top < 0.02) return [];
      const labels = [...new Set(rows.filter((entry) => entry.y > row.y && entry.y < bottom).flatMap((entry) => {
        const match = option.exec(entry.text);
        return match ? [(match[1] ?? match[2]).toUpperCase()] : [];
      }))];
      return [{ number: row.number, labels, box: [left, top, right - left, bottom - top] }];
    });
  });
}

// This key is produced internally by parseAnswerTable, never supplied by a PDF.
export function splitAnswerKey(key: string): [group: string, number: string] {
  return JSON.parse(key);
}

export function parseAnswerTable(source: string, group: string) {
  const answers = new Map<string, string[]>();
  const issues: string[] = [];
  const conflicted = new Set<string>();
  source.split(/\r?\n/).forEach((raw, index) => {
    const line = raw.trim();
    if (!line) return;
    const parsed = /^(?:(.+?)\s*\|\s*)?(\d{1,4}[a-z]?)\s*[:：.)\-]\s*([a-l](?:(?:\s*[,，、/]\s*|\s+)[a-l])*)\s*$/i.exec(line);
    if (!parsed) { issues.push(`第 ${index + 1} 行格式有误。`); return; }
    const key = JSON.stringify([(parsed[1] ?? group).trim(), parsed[2]]);
    const options = parsed[3].toUpperCase().split(/[,，、/\s]+/);
    if (answers.has(key) || conflicted.has(key) || options.length !== new Set(options).size) {
      issues.push(`第 ${index + 1} 行题号或选项重复，请核对。`);
      answers.delete(key);
      conflicted.add(key);
      return;
    }
    answers.set(key, options);
  });
  return { answers, issues };
}
