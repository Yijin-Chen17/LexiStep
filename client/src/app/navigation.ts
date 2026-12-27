import { element } from '../dom.ts';

export function setupNavigation(app: HTMLElement, view: HTMLElement) {
  const sidebar = element(app, '.sidebar');
  const scroll = element(sidebar, '.sidebar-scroll');
  const opener = element<HTMLButtonElement>(app, '#open-nav');
  const drawer = element<HTMLDialogElement>(document, '#nav-drawer');
  const close = element<HTMLButtonElement>(sidebar, '#close-nav');
  const compact = matchMedia('(max-width: 960px)');
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  const links = sidebar.querySelectorAll<HTMLAnchorElement>('a[data-page]');
  const words = element<HTMLButtonElement>(sidebar, '[aria-controls="module-nav"]');
  const groups = [...sidebar.querySelectorAll<HTMLElement>('.nav-group')].map(group => ({
    group,
    button: element<HTMLButtonElement>(group, '.nav-toggle'),
    panel: element(group, '.nav-panel'),
  }));

  // Use the same controls, event handlers and current account in both layouts.
  function dismiss() {
    if (drawer.open) drawer.close();
    opener.setAttribute('aria-expanded', 'false');
  }
  function layout() {
    dismiss();
    if (compact.matches) drawer.append(sidebar);
    else app.prepend(sidebar);
  }
  layout();
  compact.addEventListener('change', layout);
  opener.onclick = () => {
    drawer.showModal();
    opener.setAttribute('aria-expanded', 'true');
    close.focus({ preventScroll: true });
    const current = sidebar.querySelector<HTMLElement>('[aria-current], .sidebar-account.is-active');
    if (current) reveal(current);
  };
  close.onclick = dismiss;
  drawer.oncancel = dismiss;
  drawer.onclick = event => { if (event.target === drawer) dismiss(); };
  sidebar.addEventListener('click', event => {
    if (event.target instanceof Element && event.target.closest('a, #import-button, #account-button') &&
        !event.altKey && !event.ctrlKey && !event.shiftKey && !event.metaKey) dismiss();
  }, true);

  // Only scroll the navigation area. Opening a group must not move the lesson.
  function reveal(item: HTMLElement) {
    const bounds = scroll.getBoundingClientRect();
    const rect = item.getBoundingClientRect();
    if (!rect.height) return;
    if (rect.top < bounds.top || rect.height > bounds.height) scroll.scrollTop += rect.top - bounds.top;
    else if (rect.bottom > bounds.bottom) scroll.scrollTop += rect.bottom - bounds.bottom;
  }
  function toggle({ button, panel }: typeof groups[number], open: boolean) {
    button.setAttribute('aria-expanded', String(open));
    panel.inert = !open;
  }
  for (const item of groups) {
    const { group, button, panel } = item;
    button.onclick = () => {
      // Keep the clicked header in place. Close unrelated groups when a page is chosen.
      toggle(item, panel.inert);
      if (!panel.inert) requestAnimationFrame(() => reveal(group));
    };
    panel.ontransitionend = event => {
      if (!panel.inert && event.propertyName === 'grid-template-rows') reveal(group);
    };
    group.onkeydown = event => {
      if (event.key === 'Escape' && !panel.inert && !drawer.open) {
        toggle(item, false);
        button.focus();
      }
    };
  }

  let lastRoute: string | undefined;
  let motion: Animation | undefined;
  return function updateNavigation(route: string, page: string, canStudy: boolean, focused: boolean) {
    const changed = route !== lastRoute;
    if (changed) {
      dismiss();
      motion?.cancel();
      if (lastRoute && !focused && !reduced.matches) {
        motion = view.animate([{ opacity: .55, transform: 'translateY(6px)' }, { opacity: 1, transform: 'none' }],
          { duration: 200, easing: 'ease-out' });
      }
      lastRoute = route;
    }
    let active: HTMLAnchorElement | undefined;
    for (const link of links) {
      if (link.dataset.page === page) {
        link.setAttribute('aria-current', 'page');
        active = link;
      } else link.removeAttribute('aria-current');
    }
    const planChanged = !words.hidden !== canStudy;
    words.hidden = !canStudy;
    const parent = active?.closest<HTMLElement>('.nav-group');
    if (changed || planChanged || active?.closest('[inert]')) {
      for (const item of groups) toggle(item, item.group === parent && !item.button.hidden);
    }
    const category = parent?.querySelector<HTMLElement>('.nav-link');
    element(app, '#page-section').textContent = category && category !== active
      ? category.textContent!.trim() : page.startsWith('admin-') ? '系统管理'
        : route.startsWith('gre/') ? 'GRE 刷题' : '学习空间';
    if (changed && active && !compact.matches) requestAnimationFrame(() => reveal(active));
  };
}
