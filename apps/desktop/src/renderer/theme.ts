export type Theme = 'system' | 'light' | 'dark';

/** The user's theme choice, kept on this computer; 'system' follows macOS. */
export function getTheme(): Theme {
  const t = localStorage.getItem('theme');
  return t === 'light' || t === 'dark' ? t : 'system';
}

export function setTheme(t: Theme): void {
  localStorage.setItem('theme', t);
  document.documentElement.dataset.theme = t;
}
