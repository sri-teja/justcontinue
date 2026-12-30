for (const button of document.querySelectorAll('[data-copy]')) {
  button.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(button.dataset.copy);
      button.textContent = 'Copied';
    } catch {
      button.textContent = 'Press Ctrl or ⌘ C';
      getSelection().selectAllChildren(button.previousElementSibling);
    }
    setTimeout(() => (button.textContent = 'Copy'), 2000);
  });
}

// Star count: one request per visit. Hidden until there is at least one star; the button works without it.
const count = document.getElementById('star-count');
if (count) {
  const show = (n) => {
    if (!(n > 0)) return;
    count.textContent = n >= 1000 ? `${(n / 1000).toFixed(1).replace(/\.0$/, '')}k` : n;
    count.hidden = false;
  };
  let saved = null;
  try { saved = sessionStorage.getItem('jc-stars'); } catch {}
  if (saved !== null) show(Number(saved));
  else {
    fetch('https://api.github.com/repos/sri-teja/justcontinue')
      .then((r) => (r.ok ? r.json() : null))
      .then((repo) => {
        if (!Number.isInteger(repo?.stargazers_count)) return;
        show(repo.stargazers_count);
        try { sessionStorage.setItem('jc-stars', repo.stargazers_count); } catch {}
      })
      .catch(() => {});
  }
}
