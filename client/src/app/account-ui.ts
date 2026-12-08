import type { StudySnapshot } from '../../../shared/study-snapshot.ts';
import { isRecord } from '../../../shared/validation.ts';
import { element } from '../dom.ts';
import { renderShared } from './shared-ui.ts';
import { setupRegistrationFeedback } from './registration-feedback.ts';

export interface AccountUser {
  id: string;
  username: string;
  nickname: string;
  email: string | null;
  role: 'user' | 'admin';
  avatar: string;
}

interface AccountSession {
  user: AccountUser | null;
  emailVerification: boolean;
  revision: number;
  snapshot: StudySnapshot | null;
}

interface AccountResponses {
  'auth/me': AccountSession;
  'auth/check-username': { valid: boolean; available: boolean };
  'auth/login': { user: AccountUser };
  'auth/register': { user: AccountUser };
  'auth/profile': { user: AccountUser };
  'auth/avatar': { user: AccountUser };
  'auth/email': { user: AccountUser };
  'admin/users': { users: { id: string; username: string; email: string | null; role: string; status: string }[] };
  'admin/user': { ok: true };
  'admin/role': { ok: true };
  'admin/reset-password': { ok: true };
  'shared/digest': { digest: string };
  'auth/password': { ok: true };
  'auth/reset-password': { ok: true };
  'auth/send-code': { ok: true };
  'auth/logout': { ok: true };
  progress: { revision: number };
}

interface AccountUiOptions {
  initial: AccountSession;
  canMigrate: () => boolean;
  canMigrateAsync?: () => Promise<boolean>;
  migrate: () => Promise<boolean>;
  flushProgress: () => Promise<boolean>;
  importVocabulary: (name: string, csv: string) => Promise<void>;
  navigate: (page: string) => void;
}

type Screen = 'profile' | 'password' | 'login' | 'register' | 'reset' | 'shared' | 'admin' | 'books';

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
const newPassword = `<label>密码<input name="password" type="password" autocomplete="new-password" required></label>
  <div id="password-strength" class="password-strength" role="status" aria-live="polite" hidden><div aria-hidden="true"><i></i><i></i><i></i></div><p></p></div>
  <label>确认密码<input name="confirmPassword" type="password" autocomplete="new-password" required></label><p id="password-match" class="field-feedback" role="status" aria-live="polite"></p>`;

export function setupAccountUi({ initial, canMigrate, canMigrateAsync, migrate, flushProgress, importVocabulary, navigate }: AccountUiOptions) {
  const dialog = element<HTMLDialogElement>(document, '#account-dialog');
  const button = element<HTMLButtonElement>(document, '#account-button');
  const title = element(document, '#account-title');
  const content = element(document, '#account-content');
  const status = element(document, '#account-status');
  const navigation = element(document, '#account-navigation');
  const layout = element<HTMLElement>(dialog, '.account-layout');
  const dialogHeading = element(dialog, '.dialog-heading');
  const { emailVerification } = initial;
  let user = initial.user;
  let screen: Screen = user ? 'profile' : 'login';
  let sharedKind: 'vocabulary' | 'questions' | undefined;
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
    for (const target of [button, element<HTMLButtonElement>(document, '#account-mobile')]) {
      target.disabled = false;
      const name = user?.nickname || user?.username || '登录 / 注册';
      const label = target.querySelector<HTMLElement>('.account-copy strong') ?? element<HTMLElement>(target, 'span');
      label.textContent = name;
      const subtitle = target.querySelector<HTMLElement>('.account-copy small');
      if (subtitle) subtitle.textContent = user ? `@${user.username}${user.role === 'admin' ? ' · 管理员' : ''}` : '登录以同步学习进度';
      target.setAttribute('aria-label', user ? '我的账号' : '登录');
      target.querySelector('img')?.remove();
      const placeholder = target.querySelector<HTMLElement>('.account-avatar');
      if (placeholder) { placeholder.textContent = (user?.nickname || user?.username || '访').slice(0, 1).toUpperCase(); placeholder.hidden = !!user?.avatar; }
      const svg = target.querySelector<SVGElement>('svg:not(.account-gear)');
      if (svg) svg.style.display = user?.avatar ? 'none' : '';
      if (user?.avatar) { const image = document.createElement('img'); image.src = user.avatar; image.alt = ''; target.prepend(image); }
    }
    element(document, '#admin-nav').hidden = user?.role !== 'admin';
  }

  function render() {
    setStatus('');
    const authScreen = screen === 'login' || screen === 'register' || screen === 'reset';
    dialog.classList.toggle('auth-dialog', authScreen);
    dialog.classList.toggle('settings-dialog', !authScreen && !!user);
    navigation.hidden = authScreen || !user || screen === 'admin' || screen === 'shared' || screen === 'books';
    navigation.innerHTML = !navigation.hidden ? [
      ['profile', '个人账号', '头像、昵称和邮箱'], ['password', '安全设置', '修改登录密码'],
    ].map(([key, label, description]) => `<button type="button" data-account-action="${key}" class="settings-nav-item ${screen === key ? 'is-active' : ''}"><span class="settings-nav-icon"><svg aria-hidden="true"><use href="#i-${key === 'profile' ? 'user' : 'lock'}"/></svg></span><span><strong>${label}</strong><small>${description}</small></span></button>`).join('') : '';
    if (screen === 'shared' || screen === 'books') {
      title.textContent = screen === 'books' ? '公共资料管理' : '公共资料库';
      void renderShared(content, user, importVocabulary, setStatus, navigate, screen === 'books', sharedKind);
      return;
    }
    if (screen === 'admin' && user?.role === 'admin') {
      title.textContent = '管理面板';
      content.innerHTML = '<p class="account-identity">查看用户并管理账号状态。</p><div id="admin-users"></div>';
      void accountRequest('admin/users').then(({ users }) => {
        if (screen !== 'admin' || !content.querySelector('#admin-users')) return;
        const list = element(content, '#admin-users');
        for (const entry of users) {
          const row = document.createElement('div'); row.className = 'shared-row';
          const name = document.createElement('span'); name.textContent = `${entry.username} · ${entry.role === 'admin' ? '管理员' : entry.status === 'banned' ? '已停用' : '正常'}`; row.append(name);
          if (entry.role !== 'admin') {
            const promote = document.createElement('button'); promote.type = 'button'; promote.className = 'outline-button'; promote.textContent = '设为管理员';
            promote.onclick = () => {
              if (!confirm(`将 ${entry.username} 设为管理员？该用户将可管理所有用户和公共资料，停用账号也会恢复启用。`)) return;
              void run(async () => { await accountRequest('admin/role', { method: 'PUT', body: { id: entry.id, role: 'admin' } }); render(); setStatus('管理员权限已授予，用户需重新登录。'); });
            };
            row.append(promote);
            const toggle = document.createElement('button'); toggle.type = 'button'; toggle.className = 'outline-button'; toggle.textContent = entry.status === 'banned' ? '启用' : '停用';
            toggle.onclick = () => { void run(async () => { await accountRequest('admin/user', { method: 'PUT', body: { id: entry.id, status: entry.status === 'banned' ? 'active' : 'banned' } }); render(); setStatus('账号状态已更新。'); }); };
            row.append(toggle);
            const reset = document.createElement('button'); reset.type = 'button'; reset.className = 'text-button'; reset.textContent = '重置密码';
            reset.onclick = () => {
              const password = prompt(`为 ${entry.username} 设置临时密码：`);
              if (!password) return;
              void run(async () => { await accountRequest('admin/reset-password', { method: 'PUT', body: { id: entry.id, password } }); setStatus('密码已重置，该用户的会话已退出。'); });
            };
            row.append(reset);
          }
          list.append(row);
        }
      }).catch((error: unknown) => setStatus(error instanceof Error ? error.message : '无法读取用户。', true));
      return;
    }
    if (screen === 'profile' && user) {
      title.textContent = '我的账号';
      content.innerHTML = `<p id="account-identity" class="account-identity"></p>
        <section class="account-card"><h3>个人头像</h3><div class="profile-avatar-row"><div id="profile-image"></div><div><label class="avatar-upload">上传新头像<input type="file" id="avatar-file" accept="image/png,image/jpeg,image/webp"></label><p>支持 PNG、JPG 或 WebP，最大 256 KB。</p></div></div></section>
        <form class="account-form account-card" data-account-form="profile"><h3>账号信息</h3><label>登录账号<input type="text" name="usernameDisplay" disabled></label><label>展示昵称<input type="text" name="nickname" maxlength="48" autocomplete="nickname" placeholder="默认使用用户名"></label>
        <button type="submit" class="primary-button">保存昵称</button></form>
        ${emailVerification && !user.email ? `<form class="account-form account-card" data-account-form="email"><h3>绑定邮箱</h3>${emailFields}<button type="submit" class="primary-button">绑定邮箱</button></form>` : ''}
        <div class="account-links"><button type="button" class="outline-button" data-account-action="password">修改密码</button>
          <button type="button" class="outline-button" data-account-action="migrate" ${canMigrate() ? '' : 'hidden'}>导入此浏览器的游客进度</button>
          <button type="button" class="text-button" data-account-action="logout">退出登录</button></div>`;
      if (!canMigrate() && canMigrateAsync) {
        const migrateButton = element<HTMLButtonElement>(content, '[data-account-action="migrate"]');
        void canMigrateAsync().then((available) => {
          if (screen === 'profile' && migrateButton.isConnected) migrateButton.hidden = !available;
        }).catch(() => {});
      }
      element(content, '#account-identity').textContent = user.email ? `${user.username} · ${user.email}` : user.username;
      element<HTMLInputElement>(content, '[name="nickname"]').value = user.nickname;
      element<HTMLInputElement>(content, '[name="usernameDisplay"]').value = user.username;
      if (user.avatar) { const img = document.createElement('img'); img.className = 'profile-avatar'; img.alt = '当前头像'; img.src = user.avatar; element(content, '#profile-image').append(img); }
      else { const fallback = document.createElement('span'); fallback.className = 'profile-avatar profile-avatar-fallback'; fallback.textContent = (user.nickname || user.username).slice(0, 1).toUpperCase(); element(content, '#profile-image').append(fallback); }
      element<HTMLInputElement>(content, '#avatar-file').addEventListener('change', (event) => {
        const file = (event.target as HTMLInputElement).files?.[0];
        if (!file || !user) return;
        if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type) || file.size > 256_000) return setStatus('请选择 256 KB 以内的 PNG、JPG 或 WebP 图片。', true);
        void run(async () => {
          const avatar = await new Promise<string>((resolve, reject) => { const reader = new FileReader(); reader.onload = () => resolve(String(reader.result)); reader.onerror = () => reject(reader.error); reader.readAsDataURL(file); });
          user = (await accountRequest('auth/avatar', { method: 'PUT', body: { accountId: user!.id, avatar } })).user;
          setButton(); render(); setStatus('头像已更新。');
        });
      });
      return;
    }
    if (screen === 'password') {
      title.textContent = '修改密码';
      content.innerHTML = `<form class="account-form" data-account-form="password">
        <label>当前密码<input type="password" name="currentPassword" autocomplete="current-password"  required></label>
        ${newPassword.replace('>密码<', '>新密码<')}
        <button type="submit" class="primary-button">更新密码</button></form>
        <div class="account-links"><button type="button" class="text-button" data-account-action="profile">返回账号</button></div>`;
      setupRegistrationFeedback(content);
      return;
    }
    if (screen === 'register' || screen === 'reset') {
      const registering = screen === 'register';
      title.textContent = registering ? '创建账号' : '找回密码';
      content.innerHTML = `<p class="auth-intro">${registering ? '创建你的学习账号，随时继续学习。' : '通过绑定的邮箱重置密码。'}</p><form class="account-form" data-account-form="${screen}">
        ${registering ? '<label>用户名<input name="username" autocomplete="username" minlength="3" maxlength="24" required aria-describedby="username-feedback"></label><p id="username-feedback" class="field-feedback" role="status" aria-live="polite"></p>' : ''}
        ${emailVerification ? emailFields : ''}${newPassword}
        <button type="submit" class="primary-button">${registering ? '注册并登录' : '重置密码'}</button></form>
        <div class="account-links"><button type="button" class="text-button" data-account-action="login">返回登录</button></div>`;
      setupRegistrationFeedback(content, (username) => accountRequest('auth/check-username', { method: 'POST', body: { username } }));
      return;
    }
    title.textContent = '登录 LexiStep';
    content.innerHTML = `<p class="auth-intro">欢迎回来，继续你的学习旅程。</p>
      <form class="account-form" data-account-form="login">
        <label>${emailVerification ? '用户名或邮箱' : '用户名'}<input name="login" type="text" autocomplete="username" maxlength="254" required></label>
        <label>密码<input name="password" type="password" autocomplete="current-password"  required></label>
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
  function openLogin() {
    dialogHeading.prepend(title);
    dialog.append(status);
    dialog.insertBefore(layout, status);
    screen = 'login';
    render();
    dialog.showModal();
  }
  for (const accountButton of [button, element<HTMLButtonElement>(document, '#account-mobile')]) accountButton.addEventListener('click', () => {
    if (user) navigate('account-settings'); else openLogin();
  });
  element(document, '#shared-mobile').addEventListener('click', () => navigate('public-words'));
  element(document, '#close-account').addEventListener('click', () => { if (!busy) dialog.close(); });
  dialog.addEventListener('close', () => { content.replaceChildren(); setStatus(''); });
  dialog.addEventListener('cancel', (event) => { if (busy) event.preventDefault(); });
  layout.addEventListener('submit', (event) => {
    const form = event.target;
    if (!(form instanceof HTMLFormElement) || !form.dataset.accountForm) return;
    event.preventDefault();
    void run(async () => {
      const body = Object.fromEntries(new FormData(form));
      const mode = form.dataset.accountForm;
      if (mode === 'register' || mode === 'reset' || mode === 'password') {
        if (body.password !== body.confirmPassword) { setStatus('两次输入的密码不一致。', true); return; }
        delete body.confirmPassword;
      }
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
      if (mode === 'email' && user) {
        body.accountId = user.id;
        user = (await accountRequest('auth/email', { method: 'PUT', body })).user;
        render(); setStatus('邮箱已绑定，可用于找回密码。');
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
  layout.addEventListener('click', (event) => {
    const action = event.target instanceof Element ? event.target.closest<HTMLElement>('[data-account-action]')?.dataset.accountAction : undefined;
    if (!action || busy) return;
    if (action === 'send-code') {
      const email = element<HTMLInputElement>(content, '[name="email"]');
      if (!email.reportValidity()) return;
      void run(async () => {
        await accountRequest('auth/send-code', { method: 'POST', body: { email: email.value, purpose: screen === 'reset' ? 'reset' : screen === 'profile' ? 'bind' : 'register' } });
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
    } else if (action === 'login' || action === 'register' || action === 'reset' || action === 'profile' || action === 'password' || action === 'shared' || action === 'admin') {
      screen = action;
      render();
      content.querySelector('input')?.focus();
    }
  });
  return {
    openPage(page: string, view: HTMLElement) {
      if ((page === 'admin-users' || page === 'admin-books') && user?.role !== 'admin') {
        view.innerHTML = '<div class="account-denied"><h1>无权访问</h1><p>此页面仅供管理员使用。</p></div>';
        return;
      }
      if (page === 'account-settings' && !user) { navigate('home'); openLogin(); return; }
      sharedKind = page === 'public-words' ? 'vocabulary' : page === 'public-banks' ? 'questions' : undefined;
      screen = page === 'admin-users' ? 'admin' : page === 'admin-books' ? 'books' : page === 'library' || sharedKind ? 'shared' : 'profile';
      view.innerHTML = '<div class="settings-page"><header class="settings-page-heading"></header><div class="settings-page-body"></div></div>';
      const heading = element(view, '.settings-page-heading');
      const body = element(view, '.settings-page-body');
      heading.append(title);
      body.append(layout, status);
      layout.classList.toggle('settings-split', screen === 'profile');
      render();
    },
  };
}
