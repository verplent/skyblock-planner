// The dye planner: every armor piece in the game on a player you can turn, with every dye on it.
(() => {
  const { sets, skins } = DYE_DATA;
  const view = $('v7View');
  const SLOTS = ['Helmet', 'Chestplate', 'Leggings', 'Boots'];
  const ALL = -1;
  const START = 'Superior Dragon Armor';
  const COLOR_MS = 100; // An animated dye takes its next color every two ticks,
  const SLOT_LAG = 5; // and each piece is five colors ahead of the one above it.

  const dyes = new Map(DYE_DATA.dyes.map(([name, colors]) => [`${name} Dye`, colors.split(' ').map((color) => `#${color}`)]));
  const pieces = new Map(); // By id.
  for (const [set, ...parts] of sets) {
    parts.forEach((part, slot) => { if (part) pieces.set(part[0], { id: part[0], name: part[1], look: part[2], rarity: part[3], slot, set }); });
  }
  const setByName = new Map(sets.map((set) => [set[0], set.slice(1).map((part) => part && part[0])]));
  const skinById = new Map(skins.map(([id, name, look, helmets]) => [id, { id, name, look, helmets }]));

  const place = (id) => progression.libraryPlace.get(id) ?? Infinity;
  const setOrder = progression.sortBy([...setByName.keys()], (name) => [Math.min(...setByName.get(name).filter(Boolean).map(place))]);
  const pieceOrder = setOrder.flatMap((name) => setByName.get(name).filter(Boolean).map((id) => pieces.get(id)));

  const add = (parent, tag, cls, text) => parent.appendChild(el(tag, cls, text));

  let selected = ALL;
  let tab = 'armor';
  let kind = 'all';
  let fitting = false; // Shows only the skins for the helmet that is worn.
  const search = { armor: '', skins: '', dyes: '' };
  let yaw = -30;
  let pitch = 12;
  let refresh = () => {}; // Shows a change of the outfit on the open page.

  // ---- What is worn. It is saved with the rest of the progress ----

  const worn = (id = null) => ({ id, dye: '', skin: '' });
  const wearing = (set) => setByName.get(set).map((id) => worn(id));

  function outfit() {
    const saved = state.dyePlanner;
    if (!Array.isArray(saved?.slots) || saved.slots.length !== 4) {
      // The planner before this one saved the names of sets.
      const old = Array.isArray(saved?.parts) && saved.parts.length === 4 ? saved.parts : [];
      const slots = old.map((part, slot) => {
        const id = setByName.get(part?.set)?.[slot];
        return { ...worn(id || null), dye: id && dyes.has(part.dye) && dyeModel.canDye(pieces.get(id).look) ? part.dye : '' };
      });
      state.dyePlanner = { slots: slots.some((one) => one.id) ? slots : wearing(START) };
    }
    const { slots } = state.dyePlanner;
    slots.forEach((one, slot) => { if (!one || (one.id && pieces.get(one.id)?.slot !== slot)) slots[slot] = worn(); });
    return slots;
  }

  const skinsFor = (id) => [...skinById.values()].filter((skin) => skin.helmets.includes(id));
  const canDye = (one) => Boolean(one.id) && !one.skin && dyeModel.canDye(pieces.get(one.id).look);

  function change(what) {
    what(outfit());
    save();
    refresh();
  }

  function wear(id) {
    change((slots) => {
      const { slot, look } = pieces.get(id);
      const { dye } = slots[slot];
      slots[slot] = { ...worn(id), dye: dyeModel.canDye(look) ? dye : '' };
    });
  }

  function wearSet(name) {
    change((slots) => {
      const ids = setByName.get(name);
      const single = ids.filter(Boolean).length === 1; // Goes with what is worn already.
      ids.forEach((id, slot) => { if (id || !single) slots[slot] = worn(id); });
    });
  }

  // Also puts on a helmet that takes the skin, if the one that is worn doesn't.
  function wearSkin(skin) {
    change((slots) => {
      if (!skin.helmets.includes(slots[0].id)) slots[0] = worn(skin.helmets[0]);
      slots[0].skin = skin.id;
      slots[0].dye = '';
    });
  }

  function paint(dye) {
    change((slots) => slots.forEach((one, slot) => {
      if ((selected === ALL || selected === slot) && (!dye || canDye(one))) one.dye = dye;
    }));
  }

  // ---- Drawing ----

  const colorAt = (dye, slot, time) => {
    const colors = dyes.get(dye);
    return colors && colors[(Math.floor(time / COLOR_MS) + slot * SLOT_LAG) % colors.length];
  };
  const look = (one, slot, time = 0) => {
    if (!one.id) return null;
    if (one.skin && skinById.has(one.skin)) return { look: skinById.get(one.skin).look };
    return { look: pieces.get(one.id).look, color: canDye(one) ? colorAt(one.dye, slot, time) : null };
  };
  const swatch = (colors) => (colors.length > 1 ? `linear-gradient(135deg,${[0, 1, 2, 3, 4].map((i) => colors[Math.floor((i * (colors.length - 1)) / 5)]).join(',')})` : colors[0]);

  // Where to look for a picture of one piece.
  const CLOSE = [{ middle: 28.5, height: 15 }, { middle: 18, height: 19 }, { middle: 9, height: 21 }, { middle: 5, height: 14 }];

  function thumb(ids, slot = ALL, skin = '') {
    const canvas = el('canvas', 'dp-thumb');
    canvas.width = 132;
    canvas.height = 156;
    canvas.setAttribute('aria-hidden', 'true');
    canvas.show = () => dyeModel.draw(canvas, ids.map((id, i) => id && look({ ...worn(id), skin }, i)), slot === ALL ? undefined : { yaw: -30, pitch: 12, ...CLOSE[slot] });
    return canvas;
  }

  function stage() {
    const root = el('div', 'dp-stage');
    const canvas = add(root, 'canvas', 'dp-canvas');
    canvas.setAttribute('role', 'img');
    canvas.setAttribute('aria-label', 'Preview of the armor. Drag to turn it.');
    add(root, 'span', 'dp-hint', 'Drag to turn');
    let last = '';
    let time = Date.now();
    const frame = () => {
      if (!canvas.isConnected) return;
      // Smooth while it is being turned. Otherwise it only has to keep up with the colors of an animated dye.
      if (drag) requestAnimationFrame(frame);
      else setTimeout(frame, COLOR_MS);
      const box = root.getBoundingClientRect();
      if (!box.width) return;
      // At least two pixels per point, so that edges are smooth. The size of the window can change at any time.
      const scale = Math.max(2, Math.min(3, window.devicePixelRatio || 1));
      const [width, height] = [Math.round(box.width * scale), Math.round(box.height * scale)];
      if (!plannerRest.on()) time = Date.now(); // The colors stand still while nobody plays with them.
      const parts = outfit().map((one, slot) => look(one, slot, time));
      const key = JSON.stringify([parts, yaw, pitch, width, height]);
      if (key === last) return; // Nothing moved.
      last = key;
      if (canvas.width !== width || canvas.height !== height) Object.assign(canvas, { width, height });
      dyeModel.draw(canvas, parts, { yaw, pitch });
    };
    let drag = null;
    dyeModel.ready.then(() => requestAnimationFrame(frame));

    root.onpointerdown = (event) => { drag = { x: event.clientX, y: event.clientY, yaw, pitch }; root.setPointerCapture(event.pointerId); };
    root.onpointermove = (event) => {
      if (!drag) return;
      yaw = drag.yaw + (event.clientX - drag.x) * 0.7;
      pitch = Math.max(-40, Math.min(60, drag.pitch + (event.clientY - drag.y) * 0.4));
    };
    root.onpointerup = root.onpointercancel = () => { drag = null; };
    return root;
  }

  // ---- The page ----

  function wornCard() {
    const card = el('section', 'v7-card dp-worn');
    card.append(stage());
    const list = add(card, 'div', 'dp-slots');
    const extra = add(card, 'div', 'dp-skins');
    const bar = add(card, 'div', 'dp-bar');
    bar.append(
      btn('Remove dyes', () => change((slots) => slots.forEach((one) => { one.dye = ''; }))),
      btn('Take all off', () => change((slots) => slots.forEach((_, slot) => { slots[slot] = worn(); }))),
      btn('Front', () => { yaw = 0; pitch = 0; }),
      btn('Back', () => { yaw = 180; pitch = 0; }),
    );

    const fill = () => {
      const slots = outfit();
      const pick = (slot) => () => { selected = slot; refresh(); };
      const all = btn('All pieces', pick(ALL), `dp-slot dp-all${selected === ALL ? ' selected' : ''}`);
      all.setAttribute('aria-pressed', selected === ALL);
      list.replaceChildren(all, ...slots.map((one, slot) => {
        const piece = pieces.get(one.id);
        const row = el('button', `dp-slot${selected === slot ? ' selected' : ''}`);
        row.setAttribute('aria-pressed', selected === slot);
        row.onclick = pick(slot);
        const chip = add(row, 'span', 'dp-swatch');
        const shown = look(one, slot);
        if (shown?.color) chip.style.background = swatch(dyes.get(one.dye));
        else if (typeof shown?.look === 'string' && shown.look[0] === '#') chip.style.background = shown.look;
        else chip.classList.add('dp-none');
        const text = add(row, 'span', 'dp-text');
        add(text, 'strong', '', piece ? piece.name : `No ${SLOTS[slot].toLowerCase()}`);
        const skin = skinById.get(one.skin);
        const note = !piece ? SLOTS[slot] : skin ? skin.name : canDye(one) ? one.dye || 'Not dyed' : 'Can’t be dyed';
        add(text, 'small', '', note);
        if (piece && window.GUIDES_DB.items[piece.id]) row.dataset.libraryItem = piece.id; // For the right-click menu.
        return row;
      }));

      const found = slots[0].id ? skinsFor(slots[0].id) : [];
      extra.hidden = !found.length;
      extra.replaceChildren(btn(`Helmet skins (${found.length})`, () => { tab = 'skins'; fitting = true; search.skins = ''; refresh(); }));
      if (slots[0].skin) extra.append(btn('Remove skin', () => change((now) => { now[0].skin = ''; })));
    };
    return { card, fill };
  }

  function choices(count, grid) {
    const slots = outfit();
    const words = search[tab].trim().toLowerCase().split(/\s+/);
    const has = (...names) => { const text = names.join(' ').toLowerCase(); return words.every((word) => text.includes(word)); };
    const card = (cls, on, action) => {
      const button = btn('', action, cls + (on ? ' selected' : ''));
      button.setAttribute('aria-pressed', on);
      return button;
    };

    if (tab === 'dyes') {
      const able = slots.some((one, slot) => (selected === ALL || selected === slot) && canDye(one));
      const used = slots.filter((one, slot) => (selected === ALL || selected === slot) && canDye(one));
      const shown = [...dyes].filter(([name, colors]) => has(name) && (kind === 'all' || (kind === 'animated') === colors.length > 1));
      count.textContent = able ? `${shown.length} dyes` : 'This piece can’t be dyed. Only leather and metal armor takes a dye, heads and blocks don’t.';
      grid.className = 'dp-dyes';
      grid.replaceChildren(...shown.map(([name, colors]) => {
        const button = card('dp-dye', used.length > 0 && used.every((one) => one.dye === name), () => paint(name));
        button.disabled = !able;
        add(button, 'span', 'dp-swatch').style.background = swatch(colors);
        const text = add(button, 'span', 'dp-text');
        add(text, 'strong', '', name);
        add(text, 'small', '', colors.length > 1 ? 'Animated' : colors[0]);
        return button;
      }));
      return;
    }

    grid.className = 'dp-armor';
    let cards;
    if (tab === 'skins') {
      const fits = (skin) => skin.helmets.includes(slots[0].id);
      const names = (skin) => skin.helmets.map((id) => pieces.get(id).name);
      const all = [...skinById.values()].filter((skin) => has(skin.name, ...names(skin)) && (!fitting || fits(skin)));
      const shown = [...all.filter(fits), ...all.filter((skin) => !fits(skin))];
      count.textContent = fitting && !shown.length ? 'No skin fits the helmet you wear.' : `${shown.length} helmet skin${shown.length === 1 ? '' : 's'}. A skin for another helmet puts that helmet on too.`;
      cards = shown.map((skin) => {
        const button = card('dp-set dp-skin', slots[0].skin === skin.id, () => wearSkin(skin));
        const helmet = fits(skin) ? slots[0].id : skin.helmets[0];
        button.append(thumb([helmet, null, null, null], 0, skin.id));
        add(button, 'span', '', skin.name);
        add(button, 'small', '', pieces.get(helmet).name);
        button.title = `Fits ${names(skin).join(', ')}`;
        return button;
      });
    } else if (selected === ALL) {
      const shown = setOrder.filter((name) => has(name, ...setByName.get(name).map((id) => (id ? pieces.get(id).name : ''))));
      count.textContent = `${shown.length} sets and single pieces. Pick a slot on the left to mix pieces.`;
      cards = shown.map((name) => {
        const ids = setByName.get(name);
        const single = ids.filter(Boolean).length === 1 ? ids.findIndex(Boolean) : ALL;
        const button = card('dp-set', ids.every((id, slot) => !id || slots[slot].id === id), () => wearSet(name));
        button.append(thumb(ids, single));
        add(button, 'span', '', name);
        return button;
      });
    } else {
      const shown = pieceOrder.filter((piece) => piece.slot === selected && has(piece.name, piece.set));
      count.textContent = `${shown.length} ${SLOTS[selected].toLowerCase()}${selected < 2 ? 's' : ''}`;
      cards = shown.map((piece) => {
        const button = card('dp-set', slots[selected].id === piece.id, () => wear(piece.id));
        button.append(thumb(SLOTS.map((_, slot) => (slot === piece.slot ? piece.id : null)), piece.slot));
        add(button, 'span', '', piece.name);
        if (window.GUIDES_DB.items[piece.id]) button.dataset.libraryItem = piece.id;
        return button;
      });
    }
    grid.replaceChildren(...cards);
    // Draws a picture once it comes into view.
    const seen = new IntersectionObserver((entries) => {
      for (const { isIntersecting, target } of entries) {
        if (!isIntersecting) continue;
        seen.unobserve(target);
        target.show();
      }
    }, { root: grid, rootMargin: '200px' });
    dyeModel.ready.then(() => grid.querySelectorAll('.dp-thumb').forEach((canvas) => seen.observe(canvas)));
  }

  function chooser() {
    const card = el('section', 'v7-card dp-choose');
    const tabs = add(card, 'div', 'dp-bar');
    const field = add(card, 'input', 'search');
    const kinds = add(card, 'div', 'dp-bar');
    const count = add(card, 'p', 'small dp-count');
    const grid = add(card, 'div');
    let shown = '';

    const toggle = (text, on, action) => {
      const button = btn(text, action, on ? 'active' : '');
      button.setAttribute('aria-pressed', on);
      return button;
    };
    const fill = () => {
      tabs.replaceChildren(
        toggle('Armor', tab === 'armor', () => { tab = 'armor'; refresh(); }),
        toggle('Helmet skins', tab === 'skins', () => { tab = 'skins'; fitting = false; refresh(); }),
        toggle('Dyes', tab === 'dyes', () => { tab = 'dyes'; refresh(); }),
      );
      field.type = 'text';
      field.value = search[tab];
      field.placeholder = { armor: 'Search armor…', skins: 'Search helmet skins…', dyes: 'Search dyes…' }[tab];
      field.setAttribute('aria-label', field.placeholder);
      kinds.hidden = tab === 'armor';
      if (tab === 'skins') {
        kinds.replaceChildren(
          toggle('All', !fitting, () => { fitting = false; refresh(); }),
          toggle('For my helmet', fitting, () => { fitting = true; refresh(); }),
          btn('No skin', () => change((slots) => { slots[0].skin = ''; })),
        );
      } else kinds.replaceChildren(
        ...[['all', 'All'], ['static', 'One color'], ['animated', 'Animated']].map(([key, name]) => toggle(name, kind === key, () => { kind = key; refresh(); })),
        btn('No dye', () => paint('')),
      );
      // The same list keeps its place after a click.
      const list = [tab, kind, fitting, tab === 'armor' ? selected : '', search[tab]].join('|');
      const top = list === shown ? grid.scrollTop : 0;
      shown = list;
      choices(count, grid);
      grid.scrollTop = top;
    };
    field.oninput = () => { search[tab] = field.value; choices(count, grid); grid.scrollTop = 0; };
    return { card, fill };
  }

  function drawPage() {
    const head = el('header', 'hero');
    add(head, 'div', 'eyebrow', 'Cosmetics');
    add(head, 'h1', '', 'Dye Planner');
    add(head, 'p', 'small', `All ${pieces.size} armor pieces, ${skinById.size} helmet skins and ${dyes.size} dyes of the game. Pick armor, then a helmet skin and a dye for one piece or all of them.`);
    const layout = el('div', 'dp-layout');
    const left = wornCard();
    const right = chooser();
    layout.append(left.card, right.card);
    refresh = () => { left.fill(); right.fill(); };
    refresh();
    view.replaceChildren(head, layout);
  }

  const renderPage = v7Render;
  v7Render = function () {
    if (v7Page === 'dye') drawPage();
    else renderPage();
  };
})();
