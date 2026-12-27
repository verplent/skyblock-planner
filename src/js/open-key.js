// The setting for the key that opens the planner in Minecraft. The mod waits for the key itself, so that it can be any
// key or mouse button that the game knows.
(() => {
  const api = window.plannerOpenKey;
  if (!api) return; // Not in the game.
  const button = document.getElementById('openKey');
  const reset = document.getElementById('openKeyReset');

  function show({ name, choosing, isDefault }) {
    button.textContent = choosing ? 'Press a key, or Esc to cancel' : name;
    button.title = choosing ? '' : 'Click to choose another key';
    button.setAttribute('aria-pressed', String(choosing));
    reset.disabled = isDefault;
  }

  document.getElementById('openKeySettings').hidden = false;
  button.onclick = () => api.choose();
  reset.onclick = () => api.reset();
  api.onChange(show);
  api.state().then(show);
})();
