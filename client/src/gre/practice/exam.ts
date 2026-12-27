import { gradeQuestion } from '../../../../shared/gre-bank.ts';
import type { BankQuestion } from '../../../../shared/gre-bank.ts';
import type { GreExam, GreFeedback, GreSession } from '../types.ts';

const issues = [
  'Universities should require every student to take at least one course outside their chosen field each year.',
  'The best way for cities to improve quality of life is to invest in public spaces that are free for everyone to use.',
  'Schools should give students more opportunities to solve problems without first showing them a method.',
  'A society benefits more from preserving existing knowledge than from pursuing new discoveries.',
];

export function beginExam(plan: Pick<GreExam, 'sections' | 'kind' | 'shortened'>, prompt: string | null, now: number): GreExam {
  return {
    ...plan, section: 0, deadline: now + plan.sections[0].seconds * 1000,
    marked: [], essay: '', prompt: plan.kind === 'mock' ? prompt?.trim().slice(0, 1200) || issues[Math.floor(Math.random() * issues.length)] : '',
  };
}

export function sectionName(exam: GreExam, index: number) {
  const { subject } = exam.sections[index];
  const name = { issue: 'Issue 写作', verbal: 'Verbal', quant: 'Quant', mixed: '综合练习' }[subject];
  if (subject === 'issue' || exam.kind === 'timed') return name;
  return name + ' ' + exam.sections.slice(0, index + 1).filter(s => s.subject === subject).length;
}

export function essayWords(text: string) {
  return text.match(/[a-z0-9]+(?:['’-][a-z0-9]+)*/gi)?.length ?? 0;
}

export function responseState(question: BankQuestion, ids: string[]) {
  if (!ids.length) return '未答';
  const { min, max } = question.selection;
  if (ids.length < min || ids.length > max) return '未完成';
  if (question.type === 'text_completion' && question.blanks.some(blank => !blank.some(id => ids.includes(id)))) return '未完成';
  return '已答';
}

export function examFeedback(session: GreSession, questions: ReadonlyMap<string, BankQuestion>) {
  const records: GreFeedback[] = [];
  for (const questionId of session.queue) {
    const question = questions.get(questionId);
    if (!question) throw new Error('找不到本场试题，请检查题库。');
    const submitted = session.selections?.[questionId] ?? [];
    if (responseState(question, submitted) !== '已答') continue;
    records.push({ questionId, submitted, correct: gradeQuestion(question, submitted), durationMs: session.pendingTimes?.[questionId] ?? 0 });
  }
  return records;
}

// Attribute wall-clock time since the last navigation to the active question, including reloads.
export function trackTime(session: GreSession, now: number) {
  const exam = session.exam!;
  const section = exam.sections[exam.section];
  const max = section.seconds * 1000;
  const used = Math.max(section.usedMs ?? 0, Math.min(max, max + now - exam.deadline));
  if (section.subject !== 'issue') {
    const id = session.queue[session.index];
    const times = session.pendingTimes ??= Object.create(null);
    times[id] = (times[id] ?? 0) + used - (section.usedMs ?? 0);
  }
  session.elapsedMs = (session.elapsedMs ?? 0) + used - (section.usedMs ?? 0);
  section.usedMs = used;
}

export function selectQuestion(session: GreSession, id: string, now: number) {
  const exam = session.exam!;
  if (now >= exam.deadline || !exam.sections[exam.section].ids.includes(id)) return false;
  trackTime(session, now);
  session.index = session.queue.indexOf(id);
  session.selection = session.selections?.[id] ?? [];
  return true;
}

// On a late wake-up, subsequent sections start at the previous deadline. No free time on refresh.
export function advanceExam(session: GreSession, now: number) {
  const exam = session.exam!;
  do {
    trackTime(session, now);
    if (exam.section + 1 === exam.sections.length) return 'submit';
    const section = exam.sections[++exam.section];
    exam.deadline = Math.min(now, exam.deadline) + section.seconds * 1000;
    session.index = session.queue.indexOf(section.ids[0]);
    session.selection = session.selections?.[section.ids[0]] ?? [];
  } while (now >= exam.deadline);
  return 'continue';
}
