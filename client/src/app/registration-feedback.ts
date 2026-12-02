import { getPasswordStrength } from './password-strength.ts';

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
    feedback.className = 'field-feedback'; feedback.textContent = '正在检查用户名…';
    username.setCustomValidity('正在检查用户名，请稍候。');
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
