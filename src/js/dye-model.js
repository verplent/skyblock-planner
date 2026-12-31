// Draws a player who wears armor, pixel for pixel like the game does. It is a small renderer of its own, so it looks the
// same everywhere the planner runs, also where WebGL is missing.
window.dyeModel = (() => {
  // images/dye-armor.png: the armor textures, one material per row, then the player's skin and the blocks.
  const ROWS = ['leather', 'overlay', 'chainmail', 'iron', 'gold', 'diamond', 'copper', 'netherite'];
  const BLOCKS = ['sponge', 'clay', 'glass', 'leaves', 'ice', 'emerald', 'hay', 'hayTop', 'lantern', 'carpet'];
  const SKIN = [0, 256];
  const HEADS_PER_ROW = 8; // In images/dye-heads.png, 64 × 16 each.
  let armor;
  let heads;

  async function pixels(src) {
    const image = new Image();
    image.src = src;
    await image.decode();
    const canvas = document.createElement('canvas');
    canvas.width = image.width;
    canvas.height = image.height;
    const context = canvas.getContext('2d', { willReadFrequently: true });
    context.drawImage(image, 0, 0);
    return context.getImageData(0, 0, image.width, image.height);
  }

  const ready = Promise.all([pixels('/images/dye-armor.png'), pixels('/images/dye-heads.png')]).then((all) => { [armor, heads] = all; });

  const rgb = (hex) => [1, 3, 5].map((at) => parseInt(hex.slice(at, at + 2), 16));

  // ---- The boxes of the model, in the game's pixels: feet at 0, 32 high, the face looks to +z ----

  // size: before it is inflated, which is what the texture is laid out for. uv: where that layout starts.
  function box(list, texture, [x, y, z], [w, h, d], grow, uv, { mirror = false, tint = null, scale = 1, solid = false } = {}) {
    const [hw, hh, hd] = [w, h, d].map((side) => (side / 2 + grow) * scale);
    const [u, v] = uv;
    const corner = (sx, sy, sz) => [x + sx * hw, y + sy * hh, z + sz * hd];
    // Each side: its corners from the top left of its picture (then right, then down), the picture and the direction.
    const sides = [
      [[-1, 1, 1], [1, 1, 1], [-1, -1, 1], [d, d, w, h], [0, 0, 1]], // Front
      [[1, 1, -1], [-1, 1, -1], [1, -1, -1], [d + w + d, d, w, h], [0, 0, -1]], // Back
      [[-1, 1, -1], [-1, 1, 1], [-1, -1, -1], [0, d, d, h], [-1, 0, 0]], // The player's right
      [[1, 1, 1], [1, 1, -1], [1, -1, 1], [d + w, d, d, h], [1, 0, 0]], // The player's left
      [[-1, 1, -1], [1, 1, -1], [-1, 1, 1], [d, 0, w, d], [0, 1, 0]], // Top
      [[-1, -1, -1], [1, -1, -1], [-1, -1, 1], [d + w, 0, w, d], [0, -1, 0]], // Bottom
    ];
    for (const [a, b, c, [su, sv, sw, sh], normal] of sides) {
      const flip = ([sx, sy, sz]) => corner(mirror ? -sx : sx, sy, sz);
      list.push({ texture, tint, solid, at: [flip(a), flip(b), flip(c)], uv: [u + su, v + sv, sw, sh], normal: mirror ? [-normal[0], normal[1], normal[2]] : normal });
    }
  }

  function block(list, name, height = 1) {
    const cell = (which) => { const at = BLOCKS.indexOf(which); return [64 + (at % 4) * 16, 256 + Math.floor(at / 4) * 16]; };
    const from = list.length;
    box(list, armor, [0, 23 + 5 * height, 0], [10, 10 * height, 10], 0, [0, 0]);
    for (const side of list.slice(from)) {
      const flat = side.normal[1] !== 0;
      side.uv = [...cell(name === 'hay' && flat ? 'hayTop' : name), 16, flat ? 16 : 16 * height];
    }
  }

  const HEAD = [[0, 28, 0], [8, 8, 8]];
  const BODY = [[0, 18, 0], [8, 12, 4]];
  const limbs = (x, y) => [[[-x, y, 0], [4, 12, 4], false], [[x, y, 0], [4, 12, 4], true]];
  const ARMS = limbs(6, 18);
  const LEGS = limbs(2, 6);

  function piece(list, slot, look, color) {
    if (slot === 0 && typeof look === 'number') {
      const from = [(look % HEADS_PER_ROW) * 64, Math.floor(look / HEADS_PER_ROW) * 16];
      box(list, heads, [0, 24 + 4.75, 0], [8, 8, 8], 0, from, { scale: 1.1875 });
      box(list, heads, [0, 24 + 4.75, 0], [8, 8, 8], 0.25, [from[0] + 32, from[1]], { scale: 1.1875 });
      return;
    }
    if (BLOCKS.includes(look)) {
      block(list, look, look === 'carpet' ? 1 / 16 : 1);
      return;
    }
    // Dyed armor is leather in the game, whatever it was before.
    const tint = color || (look[0] === '#' ? look : null);
    const layers = tint ? [['leather', rgb(tint)], ['overlay', null]] : [[look, null]];
    for (const [material, paint] of layers) {
      const row = ROWS.indexOf(material) * 32;
      const part = ([at, size, mirror], grow, u, v, x = 0) => box(list, armor, at, size, grow, [x + u, row + v], { mirror, tint: paint });
      if (slot === 0) part([...HEAD], 1, 0, 0);
      if (slot === 1) {
        part([...BODY], 1, 16, 16);
        // A hair bigger than the chest, so that two sides are never in exactly the same place.
        ARMS.forEach((arm, i) => part(arm, 1.01 + i / 100, 40, 16));
      }
      if (slot === 2) {
        part([...BODY], 0.5, 16, 16, 64);
        LEGS.forEach((leg, i) => part(leg, 0.51 + i / 100, 0, 16, 64));
      }
      if (slot === 3) LEGS.forEach((leg, i) => part(leg, 1.01 + i / 100, 0, 16));
    }
  }

  function player(list) {
    const part = ([at, size], u, v) => box(list, armor, at, size, 0, [SKIN[0] + u, SKIN[1] + v], { solid: true });
    part(HEAD, 0, 0);
    part(BODY, 16, 16);
    part(ARMS[0], 40, 16);
    part(ARMS[1], 32, 48);
    part(LEGS[0], 0, 16);
    part(LEGS[1], 16, 48);
  }

  // ---- Drawing ----

  // canvas: its width and height are the size of the picture. pieces: { look, color } per slot, or null. view: the turn
  // in degrees, the middle of the picture and how much of the model's height it shows.
  function draw(canvas, pieces, { yaw = -30, pitch = 12, middle = 16.7, height = 37 } = {}) {
    if (!armor) return;
    const { width, height: tall } = canvas;
    const context = canvas.getContext('2d');
    if (canvas.dyeBuffer?.image.width !== width || canvas.dyeBuffer.image.height !== tall) {
      canvas.dyeBuffer = { image: context.createImageData(width, tall), depth: new Float32Array(width * tall) };
    }
    const { image, depth } = canvas.dyeBuffer;
    const out = image.data;
    out.fill(0);
    depth.fill(0);

    const sides = [];
    player(sides);
    pieces.forEach((one, slot) => { if (one) piece(sides, slot, one.look, one.color); });

    const turn = (yaw * Math.PI) / 180;
    const tilt = (pitch * Math.PI) / 180;
    const [sinY, cosY, sinP, cosP] = [Math.sin(turn), Math.cos(turn), Math.sin(tilt), Math.cos(tilt)];
    const rotate = ([x, y, z]) => {
      const x1 = x * cosY + z * sinY;
      const z1 = z * cosY - x * sinY;
      return [x1, y * cosP - z1 * sinP, z1 * cosP + y * sinP];
    };
    const away = 110; // How far the eye is from the middle.
    const zoom = (tall / height) * away;
    const project = ([x, y, z]) => {
      const [x1, y1, z1] = rotate([x, y - middle, z]);
      const near = 1 / (away - z1);
      return [width / 2 + x1 * zoom * near, tall / 2 - y1 * zoom * near, near];
    };

    for (const side of sides) {
      const [a, b, c] = side.at.map(project);
      const d = project(side.at[1].map((value, i) => value + side.at[2][i] - side.at[0][i]));
      const [, up, front] = rotate(side.normal);
      // Two lights from above like in the game: one from the front, one from behind.
      const lit = Math.min(1, 0.5 + 0.6 * (Math.max(0, 0.81 * up + 0.58 * front) + Math.max(0, 0.81 * up - 0.58 * front)) + 0.1 * Math.abs(front));
      const [u, v, w, h] = side.uv;
      triangle(a, b, c, [0, 0], [w, 0], [0, h]);
      triangle(b, d, c, [w, 0], [w, h], [0, h]);

      function triangle(p, q, r, [pu, pv], [qu, qv], [ru, rv]) {
        const area = (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]);
        if (Math.abs(area) < 1e-6 || (side.solid && area < 0)) return; // Nobody sees the inside of a solid box.
        const top = Math.max(0, Math.floor(Math.min(p[1], q[1], r[1])));
        const bottom = Math.min(tall - 1, Math.ceil(Math.max(p[1], q[1], r[1])));
        const { data, width: stride } = side.texture;
        const [red, green, blue] = side.tint || [255, 255, 255];
        const [mr, mg, mb] = [(red / 255) * lit, (green / 255) * lit, (blue / 255) * lit];
        // How much of q and r is in a point, and how that changes from one point to the next.
        const stepQ = (r[1] - p[1]) / area;
        const stepR = (p[1] - q[1]) / area;
        const stepP = -stepQ - stepR;
        const stepNear = stepP * p[2] + stepQ * q[2] + stepR * r[2];
        const stepU = stepP * pu * p[2] + stepQ * qu * q[2] + stepR * ru * r[2];
        const stepV = stepP * pv * p[2] + stepQ * qv * q[2] + stepR * rv * r[2];
        for (let y = top; y <= bottom; y++) {
          const py = y + 0.5 - p[1];
          const q0 = ((0.5 - p[0]) * (r[1] - p[1]) - py * (r[0] - p[0])) / area;
          const r0 = ((q[0] - p[0]) * py - (q[1] - p[1]) * (0.5 - p[0])) / area;
          const p0 = 1 - q0 - r0;
          // The part of this line that is inside the triangle.
          let from = 0;
          let to = width - 1;
          for (const [start, step] of [[p0, stepP], [q0, stepQ], [r0, stepR]]) {
            if (step > 0) from = Math.max(from, Math.ceil(-start / step));
            else if (step < 0) to = Math.min(to, Math.floor(-start / step));
            else if (start < 0) to = -1;
          }
          let near = p0 * p[2] + q0 * q[2] + r0 * r[2] + from * stepNear;
          let tu = p0 * pu * p[2] + q0 * qu * q[2] + r0 * ru * r[2] + from * stepU;
          let tv = p0 * pv * p[2] + q0 * qv * q[2] + r0 * rv * r[2] + from * stepV;
          for (let x = from; x <= to; x++, near += stepNear, tu += stepU, tv += stepV) {
            const at = y * width + x;
            // The second layer of leather lies exactly on the first.
            if (near < depth[at] - 1e-7) continue;
            const iu = Math.min(w - 1, Math.max(0, Math.floor(tu / near)));
            const iv = Math.min(Math.ceil(h) - 1, Math.max(0, Math.floor(tv / near)));
            const pixel = ((v + iv) * stride + u + iu) * 4;
            const alpha = data[pixel + 3];
            if (alpha < 26) continue;
            const spot = at * 4;
            if (alpha === 255 || !out[spot + 3]) {
              out[spot] = data[pixel] * mr;
              out[spot + 1] = data[pixel + 1] * mg;
              out[spot + 2] = data[pixel + 2] * mb;
              out[spot + 3] = alpha;
            } else { // Something shows through, like behind glass.
              const own = alpha / 255;
              out[spot] = data[pixel] * mr * own + out[spot] * (1 - own);
              out[spot + 1] = data[pixel + 1] * mg * own + out[spot + 1] * (1 - own);
              out[spot + 2] = data[pixel + 2] * mb * own + out[spot + 2] * (1 - own);
              out[spot + 3] = Math.max(out[spot + 3], alpha);
            }
            depth[at] = near;
          }
        }
      }
    }
    context.putImageData(image, 0, 0);
  }

  // Only leather and metal armor takes a dye. Heads and blocks don't.
  const canDye = (look) => typeof look === 'string' && (look[0] === '#' || ROWS.includes(look));

  return { ready, draw, canDye };
})();
