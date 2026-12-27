import { downloadBlob, element } from '../../dom.ts';
import { formatDuration } from '../format.ts';
import type { GreSession } from '../types.ts';
import { essayWords, sectionName } from './exam.ts';

function score(correct: number, count: number) {
  return count ? `${correct} / ${count}（${Math.round(correct * 100 / count)}%）` : '—';
}

export function showBreakdown(host: HTMLElement, session: GreSession) {
  const answers = Object.values(session.answers ?? {});
  const exam = session.exam;
  const first = answers.filter(item => item.repeat === false);
  const repeat = answers.filter(item => item.repeat === true);
  const unknown = answers.length - first.length - repeat.length;
  const total = session.queue.length;
  host.innerHTML = `<div class="gre-report-metrics">
    <div>完成率<strong>${total ? Math.round(answers.length * 100 / total) : 0}%</strong></div>
    <div>首次作答 · 正确 / 已答<strong>${score(first.filter(r => r.correct).length, first.length)}</strong></div>
    <div>重复练习 · 正确 / 已答<strong>${score(repeat.filter(r => r.correct).length, repeat.length)}</strong></div>
  </div>`;
  if (unknown) {
    const hint = document.createElement('p');
    hint.className = 'gre-help';
    hint.textContent = `有 ${unknown} 条旧记录无法区分首次和重复作答，仅计入总成绩。`;
    host.append(hint);
  }
  if (!exam) return;
  const table = document.createElement('table');
  table.className = 'gre-report';
  table.innerHTML = `<caption>分节报告 · 已标记 ${exam.marked.length} 题</caption>
    <thead><tr><th>节次</th><th>已答 / 总题</th><th>正确 / 已答</th><th>用时 / 限时</th></tr></thead>`;
  const body = table.createTBody();
  exam.sections.forEach((section, index) => {
    const issue = section.subject === 'issue';
    const rows = section.ids.map(id => session.answers?.[id]).filter(Boolean);
    const line = body.insertRow();
    const name = document.createElement('th');
    name.scope = 'row';
    name.textContent = sectionName(exam, index);
    line.append(name);
    line.insertCell().textContent = issue ? `${essayWords(exam.essay)} 词` : `${rows.length} / ${section.ids.length}`;
    line.insertCell().textContent = issue ? '未评分' : score(rows.filter(r => r?.correct).length, rows.length);
    line.insertCell().textContent = formatDuration(section.usedMs) + ' / ' + formatDuration(section.seconds * 1000);
  });
  host.append(table);
  const note = document.createElement('p');
  note.className = 'gre-help';
  note.textContent = '客观题按已答统计，未答和未选全的题不计入正确率。' +
    (exam.kind === 'mock' ? '固定组卷，未使用分节自适应，不估算官方分数。' : '') + ' ⚑ 表示本场标记。';
  host.append(note);
  if (exam.kind !== 'mock') return;
  const essay = document.createElement('details');
  essay.className = 'gre-essay-review';
  essay.innerHTML = `<summary>回看 Issue 作文 · ${essayWords(exam.essay)} 词</summary>
    <h3 lang="en"></h3><p class="gre-original-text" lang="en"></p><button type="button" class="outline-button">下载作文</button>`;
  element(essay, 'h3').textContent = exam.prompt;
  element(essay, 'p').textContent = exam.essay || '本场没有提交作文。';
  element(essay, 'button').onclick = () => downloadBlob(new Blob([exam.prompt, '\n\n', exam.essay], { type: 'text/plain;charset=utf-8' }), 'GRE-Issue.txt');
  host.append(essay);
}
