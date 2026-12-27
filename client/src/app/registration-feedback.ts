import { getPasswordStrength } from './password-strength.ts';

export function usernameError(value: string) {
  const name = value.trim();
  if (!/^[a-z0-9][a-z0-9_.-]{2,23}$/i.test(name)) return '请输入 3–24 位字母、数字、点、下划线或短横线，并以字母或数字开头。';
  return name.toLowerCase() === 'admin' ? '该用户名为系统保留。' : '';
}

export function nicknameError(value: string) {
  const name = value.trim();
  if ([...name].length > 24) return '昵称最多可输入 24 个字符。';
  return /\p{C}/u.test(name) ? '昵称不能包含控制字符或不可见字符。' : '';
}

export function setupRegistrationFeedback(root: HTMLElement, checkUsername?: (username: string) => Promise<{valid: boolean; available: boolean}>) {
  const password = root.querySelector<HTMLInputElement>('[name="password"]');
  const confirm = root.querySelector<HTMLInputElement>('[name="confirmPassword"]');
  const strength = root.querySelector<HTMLElement>('#password-strength');
  const match = root.querySelector<HTMLElement>('#password-match');
  function updatePassword() {
    if (!password || !confirm || !strength || !match) return;
    const level = getPasswordStrength(password.value);
    strength.hidden = !password.value;
    strength.dataset.level = level;
    strength.querySelector('p')!.textContent = `密码安全程度：${{ low: '低', medium: '中', high: '高' }[level]}`;
    const matches = password.value === confirm.value;
    confirm.setCustomValidity(confirm.value && !matches ? '两次输入的密码不一致。' : '');
    match.textContent = confirm.value ? matches ? '两次密码一致' : '两次输入的密码不一致' : '';
    match.className = matches ? 'field-feedback is-success' : 'field-feedback is-error';
  }
  password?.addEventListener('input', updatePassword);
  confirm?.addEventListener('input', updatePassword);
  password?.addEventListener('change', updatePassword);
  confirm?.addEventListener('change', updatePassword);
  updatePassword();
  const username = root.querySelector<HTMLInputElement>('[name="username"]');
  const feedback = root.querySelector<HTMLElement>('#username-feedback');
  if (!username || !feedback || !checkUsername) return;
  let sequence = 0; let timer: number | undefined;
  username.addEventListener('input', () => {
    const current = ++sequence; window.clearTimeout(timer);
    const value = username.value.trim();
    username.setCustomValidity('');
    if (!value) { feedback.textContent = ''; return; }
    const error = usernameError(value);
    if (error) {
      feedback.textContent = error;
      feedback.className = 'field-feedback is-error';
      username.setCustomValidity(error);
      return;
    }
    feedback.className = 'field-feedback'; feedback.textContent = '正在检查用户名…';
    // Registration checks availability atomically. A slow preview must not
    // prevent the user from submitting a syntactically valid username.
    timer = window.setTimeout(async () => {
      if (!username.isConnected) return;
      try {
        const result = await checkUsername(value);
        if (current !== sequence || !username.isConnected) return;
        feedback.textContent = !result.valid ? '用户名格式无效' : result.available ? '用户名可用' : '用户名已被占用';
        feedback.className = result.available ? 'field-feedback is-success' : 'field-feedback is-error';
        username.setCustomValidity(result.available ? '' : feedback.textContent);
      } catch {
        if (current !== sequence || !username.isConnected) return;
        feedback.textContent = '暂时无法检查，提交时将再次校验。'; username.setCustomValidity('');
      }
    }, 350);
  });
}
