import { existsSync, readFileSync, copyFileSync, chmodSync } from 'node:fs';
import { parse } from 'yaml';
import nodemailer from 'nodemailer';

export function loadMailConfig(root = new URL('../', import.meta.url)) {
  const yamlFile = new URL('config.yaml', root);
  const jsonFile = new URL('config.json', root);
  if (!existsSync(yamlFile) && !existsSync(jsonFile)) {
    copyFileSync(new URL('../config.example.yaml', import.meta.url), yamlFile);
    chmodSync(yamlFile, 0o600);
  }
  const data = existsSync(yamlFile) ? parse(readFileSync(yamlFile, 'utf8')) : JSON.parse(readFileSync(jsonFile, 'utf8'));
  const smtp = data?.smtp ?? {};
  return { host: smtp.host || process.env.SMTP_HOST || '', port: Number(smtp.port || process.env.SMTP_PORT || 465),
    secure: smtp.secure ?? true, user: smtp.user || process.env.SMTP_USER || '',
    pass: smtp.pass || process.env.SMTP_PASS || '', from: smtp.from || process.env.SMTP_FROM || '' };
}

export function createSmtpSender(smtp, createTransport = nodemailer.createTransport) {
  if (!smtp.pass) return undefined;
  if (!smtp.host || !smtp.user || !Number.isInteger(smtp.port) || smtp.port < 1 || smtp.port > 65535 || typeof smtp.secure !== 'boolean') throw new Error('请在 config.yaml 填写正确的 SMTP host、port、secure、user 和 pass。');
  const transport = createTransport({ host: smtp.host, port: smtp.port, secure: smtp.secure,
    requireTLS: !smtp.secure, auth: { user: smtp.user, pass: smtp.pass },
    connectionTimeout: 8000, greetingTimeout: 8000, socketTimeout: 12000 });
  return async (email, code, purpose) => {
    const label = purpose === 'reset' ? '密码重置' : purpose === 'bind' ? '绑定邮箱' : '注册';
    await transport.sendMail({ from: smtp.from || smtp.user, to: email,
      subject: `LexiStep ${label}验证码`, text: `你的${label}验证码为 ${code}，10 分钟内有效。请勿将验证码告知他人。` });
  };
}
