import { element, showPage } from '../dom.ts';

export function matchesSearch(query: string, ...fields: (string | null)[]) {
  const text = fields.join(' ').normalize('NFKC').toLowerCase();
  return query.normalize('NFKC').trim().toLowerCase().split(/\s+/).every(term => text.includes(term));
}

interface ListOptions<T> {
  placeholder: string;
  filterLabel: string;
  filters: Record<string, string>;
  matches: (item: T, query: string, filter: string) => boolean;
  row: (item: T) => HTMLElement;
  empty: string;
}

// Keep the search controls mounted when an action changes a row or the list is refreshed.
export function accountList<T>(host: HTMLElement, items: T[], options: ListOptions<T>) {
  host.innerHTML = `<div class="account-filters"><input type="search"><select></select></div>
    <div class="account-results"></div>`;
  const search = element<HTMLInputElement>(host, 'input');
  search.placeholder = options.placeholder;
  search.setAttribute('aria-label', options.placeholder);
  const select = element<HTMLSelectElement>(host, 'select');
  select.setAttribute('aria-label', options.filterLabel);
  for (const [value, label] of Object.entries(options.filters)) select.add(new Option(label, value));
  const results = element(host, '.account-results');
  let page = 0;
  function refresh() {
    const visible = items.filter(item => options.matches(item, search.value, select.value));
    if (!visible.length) {
      results.innerHTML = '<p class="list-range" role="status"></p>';
      element(results, 'p').textContent = items.length ? '没有符合条件的结果。' : options.empty;
      if (items.length) {
        const clear = document.createElement('button');
        clear.className = 'outline-button';
        clear.type = 'button';
        clear.textContent = '清除筛选';
        clear.onclick = () => { search.value = ''; select.selectedIndex = 0; reset(); search.focus(); };
        results.append(clear);
      }
      return;
    }
    showPage(results, visible, page, (entries, currentPage) => {
      page = currentPage;
      const rows = document.createElement('div');
      rows.append(...entries.map(options.row));
      return rows;
    });
  }
  function reset() { page = 0; refresh(); }
  search.addEventListener('input', reset);
  select.addEventListener('change', reset);
  refresh();
  return refresh;
}

export function accountAction(label: string, click: () => void, secondary = false) {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = secondary ? 'text-button' : 'outline-button';
  button.textContent = label;
  button.onclick = click;
  return button;
}
