import type { StudySnapshot } from '../../../shared/study-snapshot.ts';
import { isRecord } from '../../../shared/validation.ts';
import { element } from '../dom.ts';

export interface AccountUser {
  id: string;
  username: string;
  nickname: string;
  email: string | null;
}

interface AccountSession {
  user: AccountUser | null;
  emailVerification: boolean;
  revision: number;
  snapshot: StudySnapshot | null;
}

interface AccountResponses {
  'auth/me': AccountSession;
  'auth/login': { user: AccountUser };
  'auth/register': { user: AccountUser };
  'auth/profile': { user: AccountUser };
  'auth/password': { ok: true };
  'auth/reset-password': { ok: true };
  'auth/send-code': { ok: true };
  'auth/logout': { ok: true };
  progress: { revision: number };
}

interface AccountUiOptions {
  initial: AccountSession;
  canMigrate: () => boolean;
  migrate: () => Promise<boolean>;
  flushProgress: () => Promise<boolean>;
}

type Screen = 'profile' | 'password' | 'login' | 'register' | 'reset';

export class AccountRequestError extends Error {
  readonly status: number;

  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

export async function accountRequest<P extends keyof AccountResponses>(path: P, { method = 'GET', body }: { method?: 'GET' | 'POST' | 'PUT'; body?: object } = {}): Promise<AccountResponses[P]> {
  const serialized = body === undefined ? undefined : JSON.stringify(body);
  const response = await fetch(`/api/${path}`, {
    method,
    headers: serialized ? { 'Content-Type': 'application/json' } : undefined,
    body: serialized,
    keepalive: serialized !== undefined && new TextEncoder().encode(serialized).length < 60_000,
    signal: AbortSignal.timeout(15000),
  });
  const data: unknown = await response.json().catch(() => null);
  if (!response.ok || !data) {
    throw new AccountRequestError(isRecord(data) && typeof data.error === 'string' ? data.error : '账号服务暂时不可用，请稍后重试。', response.status);
  }
  return data as AccountResponses[P];
}

const emailFields = `<label>邮箱<input name="email" type="email" autocomplete="email" maxlength="254" required></label>
  <div class="account-code"><label>邮箱验证码<input name="code" type="text" inputmode="numeric" autocomplete="one-time-code" maxlength="6" pattern="[0-9]{6}" required></label>
  <button class="outline-button" type="button" data-account-action="send-code">发送验证码</button></div>`;
const newPassword = '<label>密码<input name="password" type="password" autocomplete="new-password" minlength="15" maxlength="512" required></label><p class="account-hint">至少 15 个字符。</p>';

export function setupAccountUi({ initial, canMigrate, migrate, flushProgress }: AccountUiOptions) {
  const dialog = element<HTMLDialogElement>(document, '#account-dialog');
  const button = element<HTMLButtonElement>(document, '#account-button');
  const title = element(document, '#account-title');
  const content = element(document, '#account-content');
  const status = element(document, '#account-status');
  const { emailVerification } = initial;
  let user = initial.user;
  let screen: Screen = user ? 'profile' : 'login';
  let busy = false;
  const changes = typeof BroadcastChannel === 'undefined' ? null : new BroadcastChannel('lexistep.account');

  changes?.addEventListener('message', () => location.reload());

  function refreshSession() {
    changes?.postMessage('session-changed');
    location.reload();
  }

  function setStatus(message: string, error = false) {
    status.textContent = message;
    status.classList.toggle('is-error', error);
  }

  function setButton() {
    element(button, 'span').textContent = user?.nickname || user?.username || '登录';
    button.setAttribute('aria-label', user ? '我的账号' : '登录');
  }

  function render() {
    setStatus('');
    if (screen === 'profile' && user) {
      title.textContent = '我的账号';
      content.innerHTML = `<p id="account-identity" class="account-identity"></p>
        <form class="account-form" data-account-form="profile"><label>昵称<input type="text" name="nickname" maxlength="48" autocomplete="nickname" placeholder="默认使用用户名"></label>
        <button type="submit" class="primary-button">保存昵称</button></form>
        <div class="account-links"><button type="button" class="outline-button" data-account-action="password">修改密码</button>
          ${canMigrate() ? '<button type="button" class="outline-button" data-account-action="migrate">导入此浏览器的游客进度</button>' : ''}
          <button type="button" class="text-button" data-account-action="logout">退出登录</button></div>`;
      element(content, '#account-identity').textContent = user.email ? `${user.username} · ${user.email}` : user.username;
      element<HTMLInputElement>(content, '[name="nickname"]').value = user.nickname;
      return;
    }
    if (screen === 'password') {
      title.textContent = '修改密码';
      content.innerHTML = `<form class="account-form" data-account-form="password">
        <label>当前密码<input type="password" name="currentPassword" autocomplete="current-password" maxlength="512" required></label>
        ${newPassword.replace('>密码<', '>新密码<')}
        <button type="submit" class="primary-button">更新密码</button></form>
        <div class="account-links"><button type="button" class="text-button" data-account-action="profile">返回账号</button></div>`;
      return;
    }
    if (screen === 'register' || screen === 'reset') {
      const registering = screen === 'register';
      title.textContent = registering ? '创建账号' : '找回密码';
      content.innerHTML = `<form class="account-form" data-account-form="${screen}">
        ${registering ? '<label>用户名<input name="username" autocomplete="username" minlength="3" maxlength="24" required></label><p class="account-hint">3–24 位字母、数字、点、下划线或短横线，以字母或数字开头。</p>' : ''}
        ${emailVerification ? emailFields : ''}${newPassword}
        <button type="submit" class="primary-button">${registering ? '注册并登录' : '重置密码'}</button></form>
        <div class="account-links"><button type="button" class="text-button" data-account-action="login">返回登录</button></div>`;
      return;
    }
    title.textContent = '登录 LexiStep';
    content.innerHTML = `<p class="account-identity">登录后可在同一服务中继续自己的进度和错题。</p>
      <form class="account-form" data-account-form="login">
        <label>${emailVerification ? '用户名或邮箱' : '用户名'}<input name="login" type="text" autocomplete="username" maxlength="254" required></label>
        <label>密码<input name="password" type="password" autocomplete="current-password" maxlength="512" required></label>
        <button type="submit" class="primary-button">登录</button></form>
      <div class="account-links"><button type="button" class="text-button" data-account-action="register">创建账号</button>
        ${emailVerification ? '<button type="button" class="text-button" data-account-action="reset">忘记密码</button>' : ''}</div>`;
  }

  async function run(operation: () => Promise<void>) {
    if (busy) return;
    busy = true;
    content.setAttribute('inert', '');
    content.setAttribute('aria-busy', 'true');
    setStatus('正在处理…');
    try {
      await operation();
    } catch (error) {
      setStatus(error instanceof AccountRequestError && error.status ? error.message : '操作未完成，请检查连接后重试。', true);
    } finally {
      content.removeAttribute('inert');
      content.removeAttribute('aria-busy');
      busy = false;
    }
  }

  button.disabled = false;
  setButton();
  button.addEventListener('click', () => {
    screen = user ? 'profile' : 'login';
    render();
    dialog.showModal();
  });
  element(document, '#close-account').addEventListener('click', () => { if (!busy) dialog.close(); });
  dialog.addEventListener('close', () => { content.replaceChildren(); setStatus(''); });
  dialog.addEventListener('cancel', (event) => { if (busy) event.preventDefault(); });
  dialog.addEventListener('submit', (event) => {
    event.preventDefault();
    const form = event.target;
    if (!(form instanceof HTMLFormElement)) return;
    void run(async () => {
      const body = Object.fromEntries(new FormData(form));
      const mode = form.dataset.accountForm;
      if (mode === 'login' || mode === 'register') {
        await accountRequest(`auth/${mode}`, { method: 'POST', body });
        refreshSession();
        return;
      }
      if (mode === 'reset') {
        await accountRequest('auth/reset-password', { method: 'POST', body });
        screen = 'login';
        render();
        setStatus('密码已重置，请用新密码登录。');
        return;
      }
      if (!user || (mode !== 'profile' && mode !== 'password')) return;
      body.accountId = user.id;
      if (mode === 'password' && !await flushProgress()) {
        setStatus('请先保存进度，再修改密码。', true);
        return;
      }
      const result = await accountRequest(`auth/${mode}`, { method: 'PUT', body });
      if ('user' in result) user = result.user;
      screen = 'profile';
      setButton();
      render();
      setStatus(mode === 'password' ? '密码已更新，其他会话已退出。' : '昵称已保存。');
    });
  });
  dialog.addEventListener('click', (event) => {
    const action = event.target instanceof Element ? event.target.closest<HTMLElement>('[data-account-action]')?.dataset.accountAction : undefined;
    if (!action || busy) return;
    if (action === 'send-code') {
      const email = element<HTMLInputElement>(content, '[name="email"]');
      if (!email.reportValidity()) return;
      void run(async () => {
        await accountRequest('auth/send-code', { method: 'POST', body: { email: email.value, purpose: screen === 'reset' ? 'reset' : 'register' } });
        setStatus(screen === 'reset' ? '若邮箱已绑定账号，验证码将发送至该邮箱。' : '验证码已发送，10 分钟内有效。');
      });
    } else if (action === 'logout' && user) {
      const accountId = user.id;
      void run(async () => {
        if (!await flushProgress()) {
          setStatus('进度未能保存，请重试。', true);
          return;
        }
        await accountRequest('auth/logout', { method: 'POST', body: { accountId } });
        refreshSession();
      });
    } else if (action === 'migrate') {
      void run(async () => {
        if (!await migrate()) {
          setStatus('未能导入游客进度。请检查账号是否已有进度。', true);
          return;
        }
        render();
        setStatus('游客进度已复制到当前账号。');
      });
    } else if (action === 'login' || action === 'register' || action === 'reset' || action === 'profile' || action === 'password') {
      screen = action;
      render();
      content.querySelector('input')?.focus();
    }
  });
}
