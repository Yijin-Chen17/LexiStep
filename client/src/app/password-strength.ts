export type PasswordStrength = 'low' | 'medium' | 'high';

// Advisory only: never use this estimate to reject a password or change auth behavior.
export function getPasswordStrength(password: string): PasswordStrength {
  const length = Array.from(password).length;
  const commonPattern = /password|qwerty|letmein|admin|123456|654321|abcdef/i;
  if (length < 8 || commonPattern.test(password) || /^(.+)\1+$/u.test(password)) {
    return 'low';
  }

  const characterTypes = [
    /\p{Ll}/u,
    /\p{Lu}/u,
    /\p{N}/u,
    /[^\p{L}\p{N}\s]/u,
    /[\p{Lo}\p{Lt}]/u,
  ].filter((pattern) => pattern.test(password)).length;

  if (length >= 12 && characterTypes >= 3) return 'high';
  if (characterTypes >= 2) return 'medium';
  return 'low';
}
