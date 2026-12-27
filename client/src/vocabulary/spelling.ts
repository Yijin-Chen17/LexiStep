import { element } from '../dom.ts';
import { practiceGroups, showPracticeMisses } from './practice-groups.ts';
import { normalizeTerm as normalizeSpelling } from './vocabulary.ts';
import type { VocabularyWord } from './vocabulary.ts';

const GROUP_SIZE = 5;

export { normalizeSpelling };

export function spellingRound(words: readonly VocabularyWord[], random = Math.random) {
  return practiceGroups(words, GROUP_SIZE, random).nextGroup();
}

export function spellingFeedback(answer: string, term: string) {
  const actual = [...normalizeSpelling(answer)];
  const expected = [...normalizeSpelling(term)];
  let i = 0;
  while (i < actual.length && actual[i] === expected[i]) i += 1;
  if (i === actual.length && i === expected.length) return '';
  if (i === actual.length) return `末尾少写了 ${expected.length - i} 个字符`;
  if (i === expected.length) return `末尾多写了 ${actual.length - i} 个字符`;
  return `第 ${i + 1} 位应为${expected[i] === ' ' ? '空格' : `「${expected[i]}」`}`;
}

export function openSpellingChallenge(host: HTMLElement, words: readonly VocabularyWord[]) {
  let session = practiceGroups(words, GROUP_SIZE);
  let round = session.nextGroup();
  if (!round.length) return;

  const dialog = document.createElement('dialog');
  dialog.className = 'spelling-dialog';
  dialog.setAttribute('aria-labelledby', 'spelling-title');
  dialog.innerHTML = `<div class="dialog-heading"><h2 id="spelling-title">拼词挑战</h2>
    <button class="text-button" type="button" id="spelling-close">关闭</button></div>
    <div id="spelling-body"></div>`;
  const body = element(dialog, '#spelling-body');
  element(dialog, '#spelling-close').onclick = () => dialog.close();
  dialog.addEventListener('close', () => dialog.remove(), { once: true });
  host.append(dialog);

  let index = 0;
  let missed: VocabularyWord[] = [];
  let streak = 0;
  let best = 0;

  function finish() {
    const { remaining, total } = session;
    const retry = remaining ? missed : [...session.missed];
    body.innerHTML = `<h3 tabindex="-1">${remaining ? '本组完成' : '本轮完成'}</h3>
      <p>本组拼对 ${round.length - missed.length} / ${round.length} 词 · 最长连对 ${best} 个</p>
      <p>本次已练 ${total - remaining} / ${total} 词 · 待重练 ${session.missed.size} 词</p>
      <ul class="spelling-missed"></ul><div class="gre-actions">
      ${retry.length ? `<button class="primary-button" id="retry-spelling">重练${remaining ? '本组' : '本次'}失误词（${retry.length}）</button>` : ''}
      <button class="outline-button" id="again-spelling">${remaining ? `下一组（剩 ${remaining} 词）` : '再练一轮'}</button>
      <button class="outline-button" id="finish-spelling">完成</button></div>`;
    showPracticeMisses(element(body, 'ul'), retry, GROUP_SIZE);
    function restart(next: VocabularyWord[]) {
      round = next;
      index = 0;
      streak = 0;
      best = 0;
      missed = [];
      prompt();
    }
    body.querySelector('#retry-spelling')?.addEventListener('click', () => {
      if (remaining) return restart(spellingRound(retry));
      session = practiceGroups(retry, GROUP_SIZE);
      restart(session.nextGroup());
    });
    element(body, '#again-spelling').onclick = () => {
      if (!remaining) session = practiceGroups(words, GROUP_SIZE);
      restart(session.nextGroup());
    };
    element(body, '#finish-spelling').onclick = () => dialog.close();
    element(body, 'h3').focus();
  }

  function prompt() {
    const word = round[index];
    body.innerHTML = `<p class="spelling-meta">第 ${session.groupNumber} 组 · 第 ${index + 1} / ${round.length} 词 · 当前连对 <span>${streak}</span> 个</p>
      <progress aria-label="拼词进度" max="${round.length}" value="${index}"></progress>
      <p class="spelling-clue"></p>
      <form><label class="field-label" for="spelling-answer">根据释义拼写英文</label>
        <input id="spelling-answer" lang="en" autocomplete="off" autocorrect="off" autocapitalize="none" spellcheck="false" required>
        <p class="spelling-hint" role="status"></p>
        <div class="gre-actions"><button type="submit" class="primary-button">核对拼写</button>
        <button type="button" class="outline-button" id="spelling-hint">字母提示</button>
        <button type="button" class="text-button" id="spelling-reveal">看答案</button></div></form>
      <div class="spelling-result" hidden><p class="spelling-attempt" hidden></p><p role="status"></p><button class="primary-button" id="spelling-next"></button></div>`;
    element(body, '.spelling-clue').textContent = word.lines.join('\n');
    const form = element<HTMLFormElement>(body, 'form');
    const input = element<HTMLInputElement>(form, 'input');
    const hint = element<HTMLButtonElement>(form, '#spelling-hint');
    hint.onclick = () => {
      const letters = Array.from(normalizeSpelling(word.term));
      const first = letters.find((letter) => /\p{L}/u.test(letter));
      element(form, '.spelling-hint').textContent = `首字母 ${first} · 共 ${letters.filter((letter) => /\p{L}/u.test(letter)).length} 个字母`;
      hint.disabled = true;
      input.focus();
    };
    function grade(answer: string) {
      if (form.hidden) return;
      const feedback = spellingFeedback(answer, word.term);
      const correct = !feedback;
      session.record(word, correct);
      form.hidden = true;
      element<HTMLProgressElement>(body, 'progress').value = index + 1;
      if (!correct) missed.push(word);
      streak = correct ? streak + 1 : 0;
      element(body, '.spelling-meta span').textContent = String(streak);
      best = Math.max(best, streak);
      const result = element(body, '.spelling-result');
      result.hidden = false;
      if (!correct && answer) {
        const attempt = element(result, '.spelling-attempt');
        attempt.hidden = false;
        attempt.textContent = `你的拼写 · ${answer}（${feedback}）`;
      }
      const status = element(result, '[role="status"]');
      status.className = correct ? 'is-right' : 'is-wrong';
      status.textContent = `${correct ? '拼对了' : '正确拼写'} · ${word.term}`;
      const next = element<HTMLButtonElement>(result, '#spelling-next');
      next.textContent = index + 1 === round.length ? '查看成绩' : '下一个词';
      next.onclick = () => {
        index += 1;
        if (index === round.length) finish();
        else prompt();
      };
      next.focus();
    }
    form.onsubmit = (event) => {
      event.preventDefault();
      if (input.value.trim()) grade(input.value.trim());
      else input.focus();
    };
    element(form, '#spelling-reveal').onclick = () => grade('');
    input.focus();
  }

  dialog.showModal();
  prompt();
}
