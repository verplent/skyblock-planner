// The setting for the box with the pinned recipes, which the mod shows over the game while you play.
(() => {
  const api = window.plannerPinsOverlay;
  if (!api) return; // Not in the game.
  const box = document.getElementById('pinsOverlay');
  document.getElementById('pinsOverlaySettings').hidden = false;
  box.onchange = () => api.set(box.checked);
  api.isOn().then((on) => { box.checked = on; });
})();
