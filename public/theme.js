export function setupTheme() {
  const button = document.querySelector('#theme-toggle');
  let theme = 'dark';
  try { if (localStorage.getItem('house-edit-theme') === 'light') theme = 'light'; } catch { /* Keep the default theme. */ }
  const apply = value => {
    theme = value;
    document.documentElement.dataset.theme = theme;
    button.title = theme === 'dark' ? '라이트 테마로 전환' : '다크 테마로 전환';
    button.setAttribute('aria-label', button.title);
  };
  apply(theme);
  button.addEventListener('click', () => {
    apply(theme === 'dark' ? 'light' : 'dark');
    try { localStorage.setItem('house-edit-theme', theme); } catch { /* The current theme still works. */ }
  });
}
