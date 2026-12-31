// Keeps the planner cheap. Everything is drawn on the processor (see src-tauri/src/window.rs), next to a game that
// needs it, so nothing moves while the user is in another program, and what moves does so in few steps.
window.plannerRest = (() => {
  const root = document.documentElement;
  const STEP = 100; // Ten pictures a second instead of one for every refresh of the screen.
  const ENDLESS = new Set(['shine26', 'sheen9', 'v713Haste', 'v713Swing']); // The styles start these paused.
  const listeners = [];
  let resting = false;
  let timer = null;
  let focused = null; // What the app says about its window. Missing in a browser and in the mod.

  function step() {
    // The timeline is the same for all of them, so equal animations stay together.
    const now = document.timeline.currentTime;
    for (const animation of document.getAnimations()) if (ENDLESS.has(animation.animationName)) animation.currentTime = now;
  }

  // An animated picture can't be paused, so its first frame takes its place.
  const frames = new Map(); // address of the picture -> its first frame
  function still(image) {
    const from = image.getAttribute('src');
    if (!/\.gif$/.test(from || '') || !image.complete || !image.naturalWidth) return;
    if (!frames.has(from)) {
      const canvas = document.createElement('canvas');
      canvas.width = image.naturalWidth;
      canvas.height = image.naturalHeight;
      canvas.getContext('2d').drawImage(image, 0, 0);
      frames.set(from, canvas.toDataURL());
    }
    image.dataset.moving = from;
    image.src = frames.get(from);
  }
  function move(image) {
    // Something else may have changed the picture in the meantime.
    if (image.getAttribute('src') === frames.get(image.dataset.moving)) image.src = image.dataset.moving;
    delete image.dataset.moving;
  }

  function update() {
    // The mod shows these pages inside the game, where a page never has the focus.
    const next = document.hidden || (!window.plannerGame && !(focused ?? document.hasFocus()));
    if (next === resting && (timer !== null) === !next) return;
    resting = next;
    root.toggleAttribute('data-resting', resting);
    clearInterval(timer);
    timer = resting ? null : setInterval(step, STEP);
    if (resting) document.querySelectorAll('img[src$=".gif"]').forEach(still);
    else document.querySelectorAll('img[data-moving]').forEach(move);
    for (const listener of listeners) listener(resting);
  }

  document.addEventListener('load', ({ target }) => { if (resting && target.matches?.('img')) still(target); }, true);
  window.plannerWindow?.onFocused((now) => { focused = now; update(); });
  addEventListener('focus', update);
  addEventListener('blur', update);
  document.addEventListener('visibilitychange', update);
  update();
  return { on: () => resting, onChange: (listener) => listeners.push(listener) };
})();
