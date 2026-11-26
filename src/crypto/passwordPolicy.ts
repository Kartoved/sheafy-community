// One rule for every place a seed password is chosen — account creation,
// recovery, Settings. They drifted once: Settings demanded 8 characters while
// setup took anything.
//
// The floor is low on purpose (THREAT_MODEL S13). Any password takes the seed
// out of plaintext, which is what mass harvesting of browser profiles greps
// for; only a long one survives someone brute-forcing a copy of the files, and
// 8 human-chosen characters don't either. A high floor buys little and pushes
// people to "no password", the worst option. So: a floor against slips, an
// honest note on short ones, and the browser's password manager to make a long
// one cost nothing to use.

export const MIN_PASSWORD_LENGTH = 4;

/** Below this the note says what a short password does not stop. */
const SHORT_BELOW = 12;

export const REMEMBER_HINT = 'Пусть браузер предложит и запомнит пароль — вводить его не придётся.';

export function newPasswordError(next: string, repeat: string): string | null {
  if (next.length < MIN_PASSWORD_LENGTH) return `Не короче ${MIN_PASSWORD_LENGTH} символов`;
  if (next !== repeat) return 'Пароли не совпадают';
  return null;
}

export function shortPasswordNote(password: string): string | null {
  if (!password || password.length >= SHORT_BELOW) return null;
  return 'Короткий пароль закрывает от чужих глаз и автоматического сбора, но не от того, кто будет подбирать его по копии файлов браузера.';
}

const LABEL_KEY = 'sn_pw_label';

/**
 * The "username" the browser's password manager files this device's password
 * under. Per device on purpose: the password is per device, but password
 * managers sync — under one shared name, setting a password on a second device
 * offers to overwrite the first device's entry, and that device then autofills
 * a password that no longer opens its seed.
 */
export function passwordManagerLabel(): string {
  try {
    const saved = localStorage.getItem(LABEL_KEY);
    if (saved) return saved;
    const tag = Array.from(crypto.getRandomValues(new Uint8Array(2)), b => b.toString(16).padStart(2, '0')).join('');
    const label = `Sheafy · ${platformName(navigator.userAgent)} · ${tag}`;
    localStorage.setItem(LABEL_KEY, label);
    return label;
  } catch {
    return 'Sheafy';
  }
}

function platformName(ua: string): string {
  if (/Android/.test(ua)) return 'Android';
  if (/iPhone/.test(ua)) return 'iPhone';
  if (/iPad/.test(ua)) return 'iPad';
  if (/Mac OS X|Macintosh/.test(ua)) return 'Mac';
  if (/Windows/.test(ua)) return 'Windows';
  if (/Linux/.test(ua)) return 'Linux';
  return 'устройство';
}
