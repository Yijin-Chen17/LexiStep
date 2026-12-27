import '../../../styles/gre-tools.css';
import { element } from '../../dom.ts';
import { calculatorKey, createCalculator } from './math.ts';

interface QuestionToolsOptions {
  quant: boolean;
  note: string;
  onNote: (value: string) => void;
}

const NOTE_LIMIT = 2000;
const keys = [
  ['C', 'C', '清除'], ['Backspace', '⌫', '退格'], ['√', '√', '开平方'], ['/', '÷', '除'],
  ['7'], ['8'], ['9'], ['*', '×', '乘'],
  ['4'], ['5'], ['6'], ['-', '−', '减'],
  ['1'], ['2'], ['3'], ['+', '+', '加'],
  ['±', '±', '切换正负'], ['0'], ['.', '.', '小数点'], ['=', '=', '等于'],
];

function calculatorPanel() {
  return `<section class="gre-calculator" hidden>
    <div class="gre-calc-screen">
      <div class="gre-calc-expression"></div>
      <output class="gre-calc-display" tabindex="0" aria-label="计算结果" aria-live="polite">0</output>
    </div>
    <div class="gre-calc-keys">${keys.map(([key, label, name]) =>
      `<button type="button" data-calc-key="${key}"${name ? ` aria-label="${name}" title="${name}"` : ''}>${label ?? key}</button>`
    ).join('')}</div>
    <p class="gre-tool-hint">先乘除后加减 · 每个数最多 12 位<span> · 回车求值，R 开方</span></p>
    <button type="button" class="outline-button" data-record-result>将结果记入草稿</button>
    <p class="gre-calc-warning" role="status"></p>
  </section>`;
}

export function mountQuestionTools(host: HTMLElement, { quant, note, onNote }: QuestionToolsOptions): void {
  host.classList.add('gre-question-tools');
  host.innerHTML = `<button type="button" class="outline-button" data-gre-note aria-haspopup="dialog">草稿</button>
    ${quant ? '<button type="button" class="outline-button" data-gre-calculator aria-haspopup="dialog">计算器</button>' : ''}
    <dialog class="gre-tool-dialog">
      <div class="dialog-heading"><h2></h2><button type="button" class="text-button" data-tool-close>关闭</button></div>
      <section class="gre-note-panel">
        <textarea aria-label="本题草稿" maxlength="${NOTE_LIMIT}" placeholder="写下解题思路和计算过程…" spellcheck="false"></textarea>
        <div class="gre-note-meta"><span>草稿不计入答案</span><span data-note-count></span></div>
      </section>
      ${quant ? calculatorPanel() + '<button type="button" class="text-button" data-tool-switch></button>' : ''}
    </dialog>`;
  const noteButton = element(host, '[data-gre-note]');
  const dialog = element<HTMLDialogElement>(host, '.gre-tool-dialog');
  const panel = element(dialog, '.gre-note-panel');
  const area = element<HTMLTextAreaElement>(panel, 'textarea');
  const count = element(panel, '[data-note-count]');

  function refreshNote() {
    if (area.value.length > NOTE_LIMIT) area.value = area.value.slice(0, NOTE_LIMIT).replace(/[\uD800-\uDBFF]$/, '');
    count.textContent = `${area.value.length} / ${NOTE_LIMIT}`;
    noteButton.classList.toggle('has-note', !!area.value);
    noteButton.setAttribute('aria-label', area.value ? '草稿，已有内容' : '草稿');
  }
  area.value = note;
  refreshNote();
  area.oninput = () => { refreshNote(); onNote(area.value); };

  const calculator = dialog.querySelector<HTMLElement>('.gre-calculator');
  const switchTool = dialog.querySelector<HTMLButtonElement>('[data-tool-switch]');
  function show(math: boolean) {
    const title = math ? '计算器' : '本题草稿';
    element(dialog, 'h2').textContent = title;
    dialog.setAttribute('aria-label', title);
    dialog.classList.toggle('is-calculator', math);
    panel.hidden = math;
    if (calculator) calculator.hidden = !math;
    if (switchTool) switchTool.textContent = math ? '查看草稿' : '打开计算器';
    if (!dialog.open) dialog.showModal();
    (math ? element(dialog, '.gre-calc-display') : area).focus({ preventScroll: true });
  }
  noteButton.onclick = () => show(false);
  element(dialog, '[data-tool-close]').onclick = () => dialog.close();
  if (!calculator || !switchTool) return;

  element(host, '[data-gre-calculator]').onclick = () => show(true);
  switchTool.onclick = () => show(calculator.hidden);
  const calc = createCalculator();
  const display = element(calculator, '.gre-calc-display');
  const expression = element(calculator, '.gre-calc-expression');
  const record = element<HTMLButtonElement>(calculator, '[data-record-result]');
  const warning = element(calculator, '.gre-calc-warning');

  function press(key: string) {
    calc.press(key);
    warning.textContent = '';
    display.textContent = calc.display;
    display.classList.toggle('is-error', calc.error);
    expression.textContent = calc.expression;
    expression.scrollLeft = expression.scrollWidth;
    record.disabled = !calc.canRecord;
  }
  for (const button of calculator.querySelectorAll<HTMLButtonElement>('[data-calc-key]')) {
    button.onclick = () => press(button.dataset.calcKey!);
  }
  dialog.onkeydown = (event) => {
    if (calculator.hidden || event.isComposing || event.altKey || event.metaKey || event.ctrlKey) return;
    if (event.key === 'Enter' && event.target instanceof HTMLButtonElement) return;
    const key = calculatorKey(event.key);
    if (!key) return;
    event.preventDefault();
    if (event.repeat && key !== 'Backspace') return;
    display.focus({ preventScroll: true });
    press(key);
  };
  record.onclick = () => {
    press('=');
    if (!calc.canRecord) return;
    const line = calc.expression ? `${calc.expression} ${calc.display}` : calc.display;
    const next = area.value + (area.value && !area.value.endsWith('\n') ? '\n' : '') + line;
    if (next.length > NOTE_LIMIT) {
      warning.textContent = '草稿剩余空间不足，请先精简内容。';
      return;
    }
    area.value = next;
    refreshNote();
    onNote(next);
    show(false);
    area.setSelectionRange(next.length, next.length);
    area.scrollTop = area.scrollHeight;
  };
}
