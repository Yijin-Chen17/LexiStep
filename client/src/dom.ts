export const desktop = typeof document !== 'undefined' && document.documentElement.hasAttribute('data-desktop');

export function element<T extends Element = HTMLElement>(root: ParentNode, selector: string): T {
  const match = root.querySelector<T>(selector);
  if (!match) throw new Error(`找不到界面元素 ${selector}`);
  return match;
}

export function downloadBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 15_000);
}

export function showPage<T>(host: HTMLElement, items: readonly T[], page: number,
  render: (rows: readonly T[], page: number) => HTMLElement, pageSize = 20) {
  const pages = Math.ceil(items.length / pageSize);
  const current = Math.max(0, Math.min(page, pages - 1));
  const start = current * pageSize;
  const table = render(items.slice(start, start + pageSize), current);
  const summary = document.createElement('div');
  summary.className = 'list-range';
  summary.setAttribute('role', 'status');
  summary.textContent = `第 ${start + 1}–${Math.min(start + pageSize, items.length)} 项，共 ${items.length} 项`;
  if (pages <= 1) {
    host.replaceChildren(summary, table);
    return;
  }

  function navigateTo(next: number) {
    showPage(host, items, next, render, pageSize);
    host.tabIndex = -1;
    host.focus({ preventScroll: true });
    host.scrollIntoView({ block: 'start' });
  }

  function pager(label: string) {
    const form = document.createElement('form');
    form.className = 'pagination';
    form.setAttribute('aria-label', label);
    form.innerHTML = `<button class="outline-button" type="button" ${current === 0 ? 'disabled' : ''}>上一页</button>
      <label><input type="number" inputmode="numeric" min="1" max="${pages}" value="${current + 1}" required aria-label="页码"> / ${pages}</label>
      <button class="outline-button" type="submit">跳转</button>
      <button class="outline-button" type="button" ${current === pages - 1 ? 'disabled' : ''}>下一页</button>`;
    element(form, 'button:first-child').onclick = () => navigateTo(current - 1);
    element(form, 'button:last-child').onclick = () => navigateTo(current + 1);
    form.onsubmit = (event) => {
      event.preventDefault();
      navigateTo(element<HTMLInputElement>(form, 'input').valueAsNumber - 1);
    };
    return form;
  }
  const header = document.createElement('div');
  header.className = 'list-navigation';
  header.append(summary, pager('列表上方分页'));
  host.replaceChildren(header, table, pager('列表下方分页'));
}
