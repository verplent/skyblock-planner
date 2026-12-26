// Connects the pages to the app (src-tauri). Runs before every other script. In a normal browser none of this exists.
(() => {
  if (!window.__TAURI__) return;
  const { invoke } = window.__TAURI__.core;
  const { platform, import: old } = window.plannerStart;
  const on = (name, listener) => window.__TAURI__.event.listen(name, ({ payload }) => listener(payload));

  // What was saved before the planner was rebuilt in Rust, see src-tauri/src/import.rs.
  if (old) {
    try {
      for (const [name, value] of Object.entries(old)) {
        if (localStorage.getItem(name) === null) localStorage.setItem(name, value);
      }
      invoke('import_done');
    } catch (error) {
      console.error('Import:', error);
    }
  }

  // The progress is shared with the planner mod in Minecraft, through a file in the app's folder: see
  // src-tauri/src/shared.rs, and SharedProgress.java of the mod. Whoever saved last wins. An app without it leaves
  // plannerStart.shared out, and then nothing is shared.
  if (window.plannerStart.shared !== undefined) shareProgress(window.plannerStart.shared);

  function shareProgress(start) {
    const SEEN = 'planner-shared-seen'; // The save of the file that this copy has.
    const DIRTY = 'planner-shared-dirty'; // A change that is not in the file yet.
    // Only of use where it was saved.
    const OWN = new Set([SEEN, DIRTY, 'verplent-mining-mayor-cache-v1']);
    const { setItem, removeItem } = Storage.prototype;
    const mark = (name, value) => setItem.call(localStorage, name, value);
    const seen = () => Number(localStorage.getItem(SEEN)) || 0;
    let applying = false;
    let pushing = false;
    let timer;

    function saved() {
      const data = {};
      for (let i = 0; i < localStorage.length; i++) {
        const name = localStorage.key(i);
        if (!OWN.has(name)) data[name] = localStorage.getItem(name);
      }
      return data;
    }

    function apply(shared) {
      applying = true;
      try {
        for (const name of Object.keys(saved())) {
          if (!(name in shared.data)) localStorage.removeItem(name);
        }
        for (const [name, value] of Object.entries(shared.data)) {
          if (!OWN.has(name) && localStorage.getItem(name) !== value) localStorage.setItem(name, value);
        }
      } finally {
        applying = false;
      }
      mark(SEEN, String(shared.changed));
      removeItem.call(localStorage, DIRTY);
    }

    async function push() {
      clearTimeout(timer);
      timer = undefined;
      pushing = true;
      try {
        mark(SEEN, String(await invoke('shared_write', { data: saved() })));
        removeItem.call(localStorage, DIRTY);
      } catch (error) {
        console.error('Shared progress:', error);
      } finally {
        pushing = false;
      }
    }

    function changed(name) {
      if (applying || OWN.has(name)) return;
      mark(DIRTY, '1');
      clearTimeout(timer);
      timer = setTimeout(push, 800);
    }
    Storage.prototype.setItem = function (name, value) {
      setItem.call(this, name, value);
      if (this === localStorage) changed(String(name));
    };
    Storage.prototype.removeItem = function (name) {
      removeItem.call(this, name);
      if (this === localStorage) changed(String(name));
    };

    // Before the other scripts read anything.
    const latest = start && start.data ? start.changed : 0;
    if (latest > seen()) apply(start);
    else if (latest < seen() || latest === 0 || localStorage.getItem(DIRTY)) push();

    // While the planner is open, a save of the other one replaces what it shows.
    if (!/\/(index\.html)?$/.test(location.pathname)) return;
    function reloadWhenIdle() {
      if (document.activeElement?.matches('input, textarea, select')) setTimeout(reloadWhenIdle, 1000);
      else location.reload();
    }
    let checking = false;
    async function check() {
      if (checking || pushing || timer !== undefined) return;
      checking = true;
      try {
        if (localStorage.getItem(DIRTY)) await push(); // The last try failed.
        else if ((await invoke('shared_changed')) > seen()) {
          const shared = await invoke('shared_read');
          if (shared?.data && shared.changed > seen() && !pushing && timer === undefined) {
            apply(shared);
            reloadWhenIdle();
          }
        }
      } catch (error) {
        console.error('Shared progress:', error);
      } finally {
        checking = false;
      }
    }
    setInterval(check, 4000);
    addEventListener('focus', check);
    document.addEventListener('visibilitychange', check);
  }

  window.plannerUpdates = {
    state: () => invoke('update_state'),
    install: () => invoke('update_install'),
    useActions: (actions) => invoke('update_channel', { channel: actions ? 'actions' : 'releases' }),
    onChange: (listener) => on('update-state', listener),
  };

  window.plannerWindow = {
    platform,
    setGlass: (glass) => invoke('window_glass', { on: glass }),
    minimize: () => invoke('window_minimize'),
    maximize: () => invoke('window_maximize'),
    close: () => invoke('window_close'),
    onMaximized: (listener) => on('window-maximized', listener),
  };

  window.plannerTimer = {
    isOpen: () => invoke('timer_open'),
    toggle: () => invoke('timer_toggle'),
    onChange: (listener) => on('timer-open', listener),
  };

  window.plannerNotifications = {
    show: (notes, sound) => invoke('notifications_show', { notes, sound: Boolean(sound) }),
    // For the pop-up itself.
    current: () => invoke('notifications_current'),
    dismiss: (id) => invoke('notifications_dismiss', { id }),
    onChange: (listener) => on('notifications-current', listener),
  };

  // Every call answers { ok: true, value } or { ok: false, code }. The page never gets to see the API key.
  const answer = (work) => work.then((value) => ({ ok: true, value }), (code) => ({ ok: false, code: typeof code === 'string' ? code : 'unknown' }));
  let worker;
  let calls = 0;
  const waiting = new Map();
  window.plannerPlayers = {
    // players-worker/index.js. It is large, so it only starts once a player is loaded.
    load(name, profileId, refresh) {
      if (!worker) {
        worker = new Worker('js/players-worker.js');
        worker.onmessage = ({ data }) => {
          waiting.get(data.call)(data.answer);
          waiting.delete(data.call);
        };
        worker.onerror = (error) => {
          console.error('Player inspector:', error.message);
          for (const done of waiting.values()) done({ ok: false, code: 'unknown' });
          waiting.clear();
          worker = null;
        };
      }
      const call = ++calls;
      return new Promise((done) => {
        waiting.set(call, done);
        worker.postMessage({ call, name, profileId, refresh });
      });
    },
    hasKey: () => answer(invoke('player_has_key')),
    saveKey: (key) => answer(invoke('player_save_key', { key: String(key) })),
    removeKey: () => answer(invoke('player_remove_key')),
  };

  // The browser's own menu has nothing for an app, except in text boxes.
  addEventListener('contextmenu', (event) => {
    if (!event.target.closest('input, textarea')) event.preventDefault();
  });
  // Windows does this by itself, from -webkit-app-region in the styles.
  if (platform !== 'win32') {
    addEventListener('mousedown', (event) => {
      const glass = document.documentElement.dataset.mpTheme === 'glass';
      const bar = event.target.matches('.grip') || (glass && (event.target.matches('.top') || event.target.closest('.brand')));
      if (event.button === 0 && bar) invoke('window_drag');
    });
  }
})();
