import type { CardMode } from '../../../shared/study-snapshot.ts';
import type { VocabularyWord } from './vocabulary.ts';
import { element } from '../dom.ts';
import { attachPronunciation, canPronounce, stopPronunciation } from '../app/pronunciation.ts';
import { randomItems, shuffle } from '../shuffle.ts';

export const cardLabels = { card: '看英想中', reverse: '看中想英', listen: '听音回忆' } as const;

export function mountCard(root: HTMLElement, word: VocabularyWord, mode: CardMode, rate: (known: boolean) => void) {
  root.innerHTML = `<div class="card-cue"></div>
    <button type="button" class="primary-button card-flip">翻看答案 <kbd>空格</kbd></button>
    <div class="card-back" hidden>
      <div class="card-answer" aria-live="polite"></div>
      <div class="card-grades">
        <button type="button" class="outline-button" data-known="no"><kbd>1</kbd> 没想起</button>
        <button type="button" class="primary-button" data-known="yes"><kbd>2</kbd> 想起了</button>
      </div>
    </div>`;
  const cue = element(root, '.card-cue');
  const answer = element(root, '.card-answer');
  const reveal = element<HTMLButtonElement>(root, '.card-flip');
  const back = element(root, '.card-back');
  const term = document.createElement('h2');
  term.className = 'card-term';
  term.lang = 'en';
  term.textContent = word.term;
  const meaning = document.createElement('p');
  meaning.className = 'card-meaning';
  meaning.textContent = word.lines.join('\n');
  if (mode === 'reverse') cue.append(meaning);
  else if (mode === 'listen') {
    const instruction = document.createElement('p');
    instruction.textContent = '听发音，回想单词和释义';
    cue.append(instruction);
    attachPronunciation(instruction, word.term, reveal);
  } else {
    cue.append(term);
    attachPronunciation(term, word.term, reveal);
  }

  reveal.onclick = () => {
    reveal.hidden = true;
    back.hidden = false;
    if (mode !== 'card') answer.append(term);
    if (mode === 'reverse') attachPronunciation(term, word.term);
    else answer.append(meaning);
    answer.tabIndex = -1;
    answer.focus({ preventScroll: true });
    back.scrollIntoView({ block: 'nearest' });
  };
  let graded = false;
  for (const button of root.querySelectorAll<HTMLButtonElement>('[data-known]')) {
    button.onclick = () => {
      if (graded || back.hidden) return;
      graded = true;
      stopPronunciation();
      rate(button.dataset.known === 'yes');
    };
  }
  root.onkeydown = (event) => {
    if (event.isComposing || event.ctrlKey || event.metaKey || event.altKey) return;
    if (event.target instanceof Element && event.target.closest('input, select, dialog')) return;
    if (event.key === ' ' && !reveal.hidden && event.target === reveal) {
      event.preventDefault();
      if (!event.repeat) reveal.click();
    }
    if (!back.hidden && ['1', '2'].includes(event.key)) {
      event.preventDefault();
      if (!event.repeat) element(root, event.key === '1' ? '[data-known="no"]' : '[data-known="yes"]').click();
    }
  };
  reveal.focus({ preventScroll: true });
  if (reveal.getBoundingClientRect().bottom > window.innerHeight || root.closest('dialog')) {
    reveal.scrollIntoView({ block: 'nearest' });
  }
}

export interface CardPool {
  label: string;
  words: readonly VocabularyWord[];
}

export function openSprint(host: HTMLElement, pools: CardPool[], saveRating: (word: VocabularyWord, known: boolean) => void) {
  const dialog = document.createElement('dialog');
  dialog.className = 'sprint-dialog';
  dialog.setAttribute('aria-labelledby', 'sprint-title');
  dialog.innerHTML = `<div class="dialog-heading"><h2 id="sprint-title">闪卡快练</h2>
    <button type="button" class="text-button">关闭</button></div>
    <form class="sprint-options">
      <label>练习范围<select name="pool"></select></label>
      <label>回忆方式<select name="direction"></select></label>
      <label>每组词数<select name="size"><option>5</option><option selected>10</option><option>20</option><option>40</option></select></label>
      <label class="sprint-preview-option"><input type="checkbox" name="preview">先预览每组词义，再打乱回忆</label>
      <p>翻卡自评后，没想起的词会加入「待巩固」，下次在快练中想起后移出。快练不改变每日进度和复习日期。</p>
      <button class="primary-button" type="submit">开始快练</button>
    </form><div class="sprint-body" hidden></div>`;
  const form = element<HTMLFormElement>(dialog, 'form');
  const body = element(dialog, '.sprint-body');
  const source = element<HTMLSelectElement>(form, '[name="pool"]');
  const direction = element<HTMLSelectElement>(form, '[name="direction"]');
  for (const [i, pool] of pools.entries()) {
    const option = new Option(`${pool.label} · ${pool.words.length} 词`, String(i));
    option.disabled = !pool.words.length;
    source.add(option);
  }
  source.selectedIndex = pools.findIndex((pool) => pool.words.length > 0);
  element<HTMLButtonElement>(form, '[type="submit"]').disabled = source.selectedIndex < 0;
  for (const [key, label] of Object.entries(cardLabels)) {
    const option = new Option(label, key);
    option.disabled = key === 'listen' && !canPronounce();
    direction.add(option);
  }
  element(dialog, '.dialog-heading button').onclick = () => dialog.close();
  dialog.onclose = () => { stopPronunciation(); dialog.remove(); };
  host.append(dialog);
  dialog.showModal();
  form.onsubmit = (event) => {
    event.preventDefault();
    const words = pools[source.selectedIndex].words;
    const draw = randomItems(words);
    const preview = element<HTMLInputElement>(form, '[name="preview"]').checked;
    const mode = direction.value as CardMode;
    const size = Number(element<HTMLSelectElement>(form, '[name="size"]').value);
    let offset = 0;
    form.hidden = true;
    body.hidden = false;

    function nextGroup() {
      const group: VocabularyWord[] = [];
      while (group.length < size) {
        const item = draw.next();
        if (item.done) break;
        group.push(item.value);
      }
      offset += group.length;
      if (!preview) return run(group);
      body.innerHTML = `<h3 tabindex="-1">本组速览 · ${group.length} 词</h3>
        <dl class="sprint-preview"></dl>
        <button class="primary-button" type="button">开始回忆</button>`;
      const list = element(body, 'dl');
      for (const word of group) {
        const term = document.createElement('dt');
        term.lang = 'en';
        term.textContent = word.term;
        const meaning = document.createElement('dd');
        meaning.textContent = word.lines.join('\n');
        list.append(term, meaning);
      }
      element(body, 'button').onclick = () => run(shuffle(group));
      element(body, 'h3').focus();
    }

    function run(group: VocabularyWord[]) {
      const missed: VocabularyWord[] = [];
      const started = performance.now();
      let index = 0;
      body.innerHTML = `<div class="sprint-meta"><span>${cardLabels[mode]}</span><strong></strong></div>
        <progress max="${group.length}" value="0" aria-label="本组进度"></progress>
        <div class="recall-card"></div>`;
      function show() {
        dialog.scrollTop = 0;
        const word = group[index];
        element(body, 'strong').textContent = `${index + 1} / ${group.length}`;
        element<HTMLProgressElement>(body, 'progress').value = index;
        mountCard(element(body, '.recall-card'), word, mode, (known) => {
          saveRating(word, known);
          if (!known) missed.push(word);
          index += 1;
          if (index < group.length) show();
          else finish();
        });
      }
      function finish() {
        const elapsed = Math.round((performance.now() - started) / 1000);
        body.innerHTML = `<h3 tabindex="-1">想起 ${group.length - missed.length} / ${group.length} 词 · 用时 ${elapsed} 秒</h3>
          <ul></ul><div class="gre-actions">
          ${missed.length ? '<button class="primary-button" type="button" id="sprint-retry">只练没想起的词</button>' : ''}
          ${offset < words.length ? `<button class="outline-button" type="button" id="sprint-next">下一组（剩 ${words.length - offset} 词）</button>` : ''}
          <button class="outline-button" type="button" id="sprint-done">完成</button></div>`;
        for (const word of missed) {
          const row = document.createElement('li');
          row.textContent = `${word.term} · ${word.senses[0].meaning}`;
          element(body, 'ul').append(row);
        }
        body.querySelector('#sprint-retry')?.addEventListener('click', () => run(shuffle(missed)));
        body.querySelector('#sprint-next')?.addEventListener('click', nextGroup);
        element(body, '#sprint-done').onclick = () => dialog.close();
        element(body, 'h3').focus();
      }
      show();
    }
    nextGroup();
  };
  return dialog;
}
