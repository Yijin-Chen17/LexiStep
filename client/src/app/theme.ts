import { element } from '../dom.ts';

const THEME_KEY = 'lexistep.theme';

export function setupTheme() {
  const picker = element<HTMLDetailsElement>(document, '#theme-picker');
  const summary = element(picker, 'summary');
  const symbol = element(picker, 'use');
  const themeColor = element<HTMLMetaElement>(document, 'meta[name="theme-color"]');
  const system = window.matchMedia('(prefers-color-scheme: dark)');
  const inputs = [...picker.querySelectorAll<HTMLInputElement>('input[name="theme"]')];

  function selectTheme(value: string | null) {
    const option = value === 'dark' || value === 'light' ? value : 'system';
    const theme = option === 'system' ? (system.matches ? 'dark' : 'light') : option;
    const root = document.documentElement;
    root.dataset.theme = theme;
    themeColor.content = getComputedStyle(root).getPropertyValue('--frame').trim();
    symbol.setAttribute('href', theme === 'dark' ? '#i-moon' : '#i-sun');
    element<HTMLInputElement>(picker, `input[value="${option}"]`).checked = true;
  }

  let saved: string | null = null;
  try { saved = localStorage.getItem(THEME_KEY); } catch { /* The picker still works for this page. */ }
  selectTheme(saved);

  picker.addEventListener('change', (event) => {
    const input = event.target;
    if (!(input instanceof HTMLInputElement)) return;
    selectTheme(input.value);
    try { localStorage.setItem(THEME_KEY, input.value); } catch { /* Keep the active theme in memory. */ }
  });
  system.addEventListener('change', () => {
    if (inputs.find((input) => input.checked)?.value === 'system') selectTheme('system');
  });
  window.addEventListener('storage', (event) => {
    if (event.key === THEME_KEY || event.key === null) selectTheme(event.newValue);
  });
  document.addEventListener('click', (event) => {
    if (picker.open && event.target instanceof Node && !picker.contains(event.target)) picker.open = false;
  });
  picker.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape' || !picker.open) return;
    event.stopPropagation();
    picker.open = false;
    summary.focus();
  });
}
