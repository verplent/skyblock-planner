// What the settings menu says about updates. They need no click: src-tauri/src/updater.rs downloads them by itself, the
// next start runs them, and it reports its state here.
(() => {
  const updates = window.plannerUpdates;
  if (!updates) return; // Opened in a normal browser.
  const status = document.getElementById('updateStatus');
  const actions = document.getElementById('actionsBuilds');
  const texts = {
    idle: (state) => `Version ${state.current}`,
    checking: (state) => `Version ${state.current}. Looking for a new one…`,
    latest: (state) => `Version ${state.current} is the newest.`,
    downloading: (state) => `Downloading version ${state.version}: ${state.progress}%`,
    ready: (state) => `The next start runs version ${state.version}.`,
    installer: (state) => `Version ${state.version} could not be installed by itself. `,
    error: (state) => `Version ${state.current}. Looking for a new one did not work and is tried again later.`,
  };

  function show(state) {
    const text = texts[state.status];
    document.getElementById('updateSettings').hidden = !text;
    if (!text) return;
    actions.checked = state.channel === 'actions';
    actions.disabled = state.status === 'checking' || state.status === 'downloading';
    status.textContent = text(state);
    if (state.status !== 'installer') return;
    const page = state.channel === 'actions' ? 'tag/actions-build' : 'latest';
    status.append(Object.assign(document.createElement('a'), {
      href: `https://github.com/verplent/skyblock-planner/releases/${page}`, target: '_blank', rel: 'noopener', textContent: 'Download it',
    }));
  }

  actions.onchange = () => updates.useActions(actions.checked);
  updates.onChange(show);
  updates.state().then(show);
})();
