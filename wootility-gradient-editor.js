// ==UserScript==
// @name         Wootility Mod: Gradient Tools
// @namespace    wootility-mod
// @version      1.41.0
// @description  Gradient tools for Wootility: a live multi-stop gradient editor for the keys and the light bar (RGB Settings).
// @match        https://wootility.io/*
// @grant        none
// @inject-into  page
// @run-at       document-idle
// ==/UserScript==

// =====================================================================
// WootCore: pure colour and gradient logic (no DOM, no Wootility).
// The userscript below uses it; in Node it's exported for the Jest tests.
// =====================================================================
const WootCore = (() => {
  'use strict';

  const hexToRgb = h => { h = h.replace('#', ''); return { red: parseInt(h.slice(0, 2), 16), green: parseInt(h.slice(2, 4), 16), blue: parseInt(h.slice(4, 6), 16) }; };
  const rgbToHex = c => '#' + [c.red, c.green, c.blue].map(v => Math.round(v).toString(16).padStart(2, '0')).join('');
  const toLin = v => { v /= 255; return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); };
  const fromLin = v => { v = v <= 0.0031308 ? 12.92 * v : 1.055 * Math.pow(v, 1 / 2.4) - 0.055; return Math.round(Math.min(1, Math.max(0, v)) * 255); };

  function toOklab(c) {
    const r = toLin(c.red), g = toLin(c.green), b = toLin(c.blue);
    const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
    const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
    const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
    return [0.2104542553 * l + 0.7936177850 * m - 0.0040720468 * s,
            1.9779984951 * l - 2.4285922050 * m + 0.4505937099 * s,
            0.0259040371 * l + 0.7827717662 * m - 0.8086757660 * s];
  }
  function fromOklab([L, a, b]) {
    const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
    const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
    const s = (L - 0.0894841775 * a - 1.2914855480 * b) ** 3;
    return { red: fromLin(4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s),
             green: fromLin(-1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s),
             blue: fromLin(-0.0041960863 * l - 0.7034186147 * m + 1.7076147010 * s) };
  }

  function mix(c1, c2, t, blend) {
    if (blend === 'rgb') return { red: Math.round(c1.red + (c2.red - c1.red) * t), green: Math.round(c1.green + (c2.green - c1.green) * t), blue: Math.round(c1.blue + (c2.blue - c1.blue) * t) };
    const a = toOklab(c1), b = toOklab(c2);
    return fromOklab(a.map((v, i) => v + (b[i] - v) * t));
  }

  function sampleGradient(stops, t, blend) {
    const s = [...stops].sort((a, b) => a.pos - b.pos);
    if (t <= s[0].pos) return hexToRgb(s[0].color);
    if (t >= s[s.length - 1].pos) return hexToRgb(s[s.length - 1].color);
    for (let i = 0; i < s.length - 1; i++) {
      if (t >= s[i].pos && t <= s[i + 1].pos) {
        const span = s[i + 1].pos - s[i].pos || 1;
        return mix(hexToRgb(s[i].color), hexToRgb(s[i + 1].color), (t - s[i].pos) / span, blend);
      }
    }
    return hexToRgb(s[0].color);
  }

  function rgbToHsv({ red, green, blue }) {
    const r = red / 255, g = green / 255, b = blue / 255, max = Math.max(r, g, b), min = Math.min(r, g, b), d = max - min;
    let h = 0;
    if (d) h = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
    return { h: ((h * 60) + 360) % 360, s: max ? d / max : 0, v: max };
  }
  function hsvToRgb({ h, s, v }) {
    const f = n => { const k = (n + h / 60) % 6; return Math.round(255 * (v - v * s * Math.max(0, Math.min(k, 4 - k, 1)))); };
    return { red: f(5), green: f(3), blue: f(1) };
  }


  function bbox(rects) {
    const minX = Math.min(...rects.map(k => k.x)), maxX = Math.max(...rects.map(k => k.x + k.w));
    const minY = Math.min(...rects.map(k => k.y)), maxY = Math.max(...rects.map(k => k.y + k.h));
    return { minX, maxX, minY, maxY };
  }

  // Gradient parameter t (0..1) for each key rect { x, y, w, h }, for a gradient g = { mode, angle, cx, cy }.
  function keyParams(keys, g) {
    const pts = keys.map(k => ({ k, x: k.x + k.w / 2, y: k.y + k.h / 2 }));
    const { minX, maxX, minY, maxY } = bbox(keys);
    if (g.mode === 'radial') {
      const cx = minX + g.cx * (maxX - minX), cy = minY + g.cy * (maxY - minY);
      const d = pts.map(p => Math.hypot(p.x - cx, p.y - cy));
      const max = Math.max(...d) || 1;
      return pts.map((p, i) => ({ k: p.k, t: d[i] / max }));
    }
    const a = g.angle * Math.PI / 180, dx = Math.cos(a), dy = Math.sin(a);
    const proj = pts.map(p => p.x * dx + p.y * dy);
    const lo = Math.min(...proj), hi = Math.max(...proj), span = hi - lo || 1;
    return pts.map((p, i) => ({ k: p.k, t: (proj[i] - lo) / span }));
  }

  // n evenly spaced colours along a gradient (the light bar has 10 LEDs).
  const ledColours = (stops, blend, n = 10) => [...Array(n)].map((_, i) => sampleGradient(stops, n === 1 ? 0 : i / (n - 1), blend));

  // Angles are whole degrees, 0–359. 0° runs left to right, 90° top to bottom.
  const wrapAngle = v => ((Math.round(v) % 360) + 360) % 360;
  const nextRotation = a => (Math.floor(wrapAngle(a) / 45) + 1) * 45 % 360;   // next multiple of 45°, clockwise
  const angleFromVector = (dx, dy) => wrapAngle(Math.atan2(dy, dx) * 180 / Math.PI);

  // Stops: { pos: 0..1, color: '#rrggbb' }
  const nudgePos = (pos, dir, big) => Math.min(1, Math.max(0, Math.round((pos + dir * (big ? 0.1 : 0.01)) * 1000) / 1000));
  const reverseStops = stops => stops.map(s => ({ ...s, pos: 1 - s.pos }));
  const spaceEvenly = stops => {
    const order = stops.map((s, i) => i).sort((a, b) => stops[a].pos - stops[b].pos);
    const out = stops.map(s => ({ ...s }));
    order.forEach((idx, n) => { out[idx].pos = order.length > 1 ? n / (order.length - 1) : 0; });
    return out;
  };

  // CSS for previewing a gradient left to right (OKLab blending where the browser supports it).
  const gradientCss = (stops, blend, oklabSupported) => {
    const st = [...stops].sort((a, b) => a.pos - b.pos).map(x => `${x.color} ${(x.pos * 100).toFixed(1)}%`).join(', ');
    return blend === 'oklab' && oklabSupported ? `linear-gradient(in oklab 90deg, ${st})` : `linear-gradient(90deg, ${st})`;
  };

  // Starter presets, added once (so renaming or deleting them sticks). Existing presets are kept, and a
  // starter whose name is already taken is skipped.
  const STARTER_PRESETS = [
    { name: 'Sunset', mode: 'linear', angle: 0, cx: 0.5, cy: 0.5, blend: 'oklab',
      stops: [{ pos: 0, color: '#ffb000' }, { pos: 0.5, color: '#ff3d5a' }, { pos: 1, color: '#8a2be2' }] },
    { name: 'Ocean', mode: 'linear', angle: 0, cx: 0.5, cy: 0.5, blend: 'oklab',
      stops: [{ pos: 0, color: '#00e5ff' }, { pos: 0.5, color: '#0072ff' }, { pos: 1, color: '#1b1bb3' }] },
    { name: 'Aurora', mode: 'linear', angle: 0, cx: 0.5, cy: 0.5, blend: 'oklab',
      stops: [{ pos: 0, color: '#00ff9c' }, { pos: 0.35, color: '#00c8ff' }, { pos: 0.7, color: '#7a3cff' }, { pos: 1, color: '#ff3cc8' }] },
    { name: 'Synthwave', mode: 'linear', angle: 45, cx: 0.5, cy: 0.5, blend: 'oklab',
      stops: [{ pos: 0, color: '#ff00d4' }, { pos: 0.5, color: '#7b2ff7' }, { pos: 1, color: '#00e5ff' }] },
    { name: 'Ember', mode: 'radial', angle: 0, cx: 0.5, cy: 0.5, blend: 'oklab',
      stops: [{ pos: 0, color: '#ffd000' }, { pos: 0.5, color: '#ff6a00' }, { pos: 1, color: '#b30000' }] },
    { name: 'New Wave', mode: 'linear', angle: 0, cx: 0.5, cy: 0.5, blend: 'oklab',
      stops: [{ pos: 0, color: '#eca24a' }, { pos: 0.3534, color: '#ffb4b9' }, { pos: 0.3952, color: '#ffb3ba' }, { pos: 1, color: '#ff00ff' }] },
  ];
  const seedPresets = (mine, starters = STARTER_PRESETS) => [...starters.filter(st => !mine.some(p => p.name === st.name)), ...mine];

  // Checks the parts of Wootility's Redux state this mod relies on. Returns a list of problems
  // ([] = all good). No keyboard selected yet isn't a problem: there's just nothing to edit.
  const isObj = v => v !== null && typeof v === 'object';
  function checkState(s) {
    if (!isObj(s)) return ['store state missing'];
    const bad = [];
    if (!isObj(s.profiles)) bad.push('state.profiles missing');
    if (!isObj(s.devices)) bad.push('state.devices missing');
    if (bad.length) return bad;
    const p = s.profiles;
    if (!isObj(p.devices)) bad.push('profiles.devices missing');
    if (!('current' in p)) bad.push('profiles.current missing');
    if (bad.length) return bad;
    const cur = p.current;
    if (!isObj(cur) || cur.profileId == null) return bad;
    if (typeof cur.deviceId !== 'string' && typeof cur.deviceId !== 'number') bad.push('profiles.current.deviceId missing');
    if (!isObj(cur.profileId) || !('namespace' in cur.profileId) || !('index' in cur.profileId)) bad.push('profiles.current.profileId shape changed');
    if (bad.length) return bad;
    const e = p.devices[cur.deviceId]?.[cur.profileId.namespace]?.[cur.profileId.index];
    if (!isObj(e)) return ['current profile not found under profiles.devices'];
    if (!Array.isArray(e.past) || !Array.isArray(e.future) || !isObj(e.present)) bad.push('profile undo history (past/present/future) missing');
    const pr = isObj(e.present) ? e.present : e;
    const grid = pr.colors?.kbdArray;
    const c0 = Array.isArray(grid) && Array.isArray(grid[0]) ? grid[0][0] : null;
    if (!isObj(c0) || !['red', 'green', 'blue'].every(k => typeof c0[k] === 'number')) bad.push('colors.kbdArray grid shape changed');
    if (isObj(pr.colors) && 'layers' in pr.colors && !Array.isArray(pr.colors.layers)) bad.push('colors.layers is no longer a list');
    // Some profiles have no light bar settings at all (lightbar: null); that's fine.
    const lb = pr.lightbar;
    if (lb != null && (!isObj(lb) || !Array.isArray(lb.layers))) bad.push('lightbar.layers missing');
    else if (lb && lb.layers.some(l => !isObj(l) || l.uid == null || !isObj(l.effect) || typeof l.effect.oneofKind !== 'string'))
      bad.push('lightbar layer shape changed (uid / effect.oneofKind)');
    return bad;
  }
  const sameJson = (a, b) => JSON.stringify(a) === JSON.stringify(b);

  // The arrow on top of the stop's tag, as SVG paths in the tag's outer coordinates (x = 0 at its left
  // border, the top border's centre line at y = h + 0.5). The tip sits over the stop at `ax`. Near either
  // end the arrow's base runs into the tag's side, so the arrow turns into a right-angled tab flush with
  // that side, and the corner there squares off (radius shrinks to 0), so the outline stays continuous.
  function tagArrow(ax, tw, { half = 6, h = 7, radius = 8 } = {}) {
    const lo = 0.5, hi = tw - 0.5, base = h + 0.5, top = 0.5;
    const tip = Math.min(hi, Math.max(lo, ax));
    const x0 = Math.max(lo, tip - half), x1 = Math.min(hi, tip + half);
    const yl = x0 <= lo ? base + 1 : base, yr = x1 >= hi ? base + 1 : base;   // flush: carry the side down over the border
    const r = v => Math.round(v * 100) / 100;
    return {
      tip: r(tip),
      fill: `M${r(x0)},${base + 1} L${r(x0)},${base} L${r(tip)},${top} L${r(x1)},${base} L${r(x1)},${base + 1} Z`,
      stroke: `M${r(x0)},${yl} L${r(tip)},${top} L${r(x1)},${yr}`,
      radiusLeft: r(Math.min(radius, Math.max(0, x0 - lo))),
      radiusRight: r(Math.min(radius, Math.max(0, hi - x1))),
    };
  }

  return {
    hexToRgb, rgbToHex, toLin, fromLin, toOklab, fromOklab, mix, sampleGradient, rgbToHsv, hsvToRgb,
    bbox, keyParams, ledColours, wrapAngle, nextRotation, angleFromVector,
    nudgePos, reverseStops, spaceEvenly, gradientCss, STARTER_PRESETS, seedPresets, checkState, sameJson, tagArrow,
  };
})();
if (typeof module === 'object' && module.exports) module.exports = WootCore;

// =====================================================================
// The userscript (browser only)
// =====================================================================
if (typeof window !== 'undefined' && typeof document !== 'undefined') (() => {
  'use strict';

  const LOG = (...a) => console.log('[woot-mod]', ...a);

  // If another copy of this mod is already running, shut it down first.
  try { window.__wootModTeardown && window.__wootModTeardown(); } catch {}

  // =====================================================================
  // React / Redux access
  // =====================================================================


  function rootFiber() {
    const rootEl = document.querySelector('#root') || document.body.firstElementChild;
    if (!rootEl) return null;
    const ck = Object.keys(rootEl).find(k => k.startsWith('__reactContainer') || k.startsWith('__reactFiber'));
    if (!ck) return null;
    let f = rootEl[ck];
    if (f && f.stateNode && f.stateNode.current) f = f.stateNode.current;
    return f;
  }

  // Depth-first walk of the whole React tree; return false from visit() to stop.
  function walkFibers(visit, limit = 100000) {
    const start = rootFiber(); if (!start) return;
    const stack = [start]; let n = 0;
    while (stack.length && n < limit) {
      const f = stack.pop(); n++;
      if (!f) continue;
      if (visit(f) === false) return;
      if (f.child) stack.push(f.child);
      if (f.sibling) stack.push(f.sibling);
    }
  }

  // anyStore: the first Redux store found at all, so a renamed slice reads as "changed", not "loading".
  let store = null, anyStore = null;
  function getStore() {
    if (store) return store;
    walkFibers(f => {
      const p = f.memoizedProps;
      if (p && p.store && typeof p.store.getState === 'function' && typeof p.store.dispatch === 'function') {
        anyStore = anyStore || p.store;
        const s = p.store.getState();
        if (s && s.profiles && s.devices) { store = p.store; return false; }
      }
    });
    return store;
  }

  // Health check. null = Wootility hasn't mounted yet; [] = OK; otherwise a list of problems.
  function selfCheck() {
    const st = getStore() || anyStore;
    if (!st) return null;
    try { return WootCore.checkState(st.getState()); } catch (e) { return ['state check failed: ' + e.message]; }
  }
  const ignored = type => new Error(`Wootility ignored the change (${type}). It may have been updated; the mod needs a fix.`);

  function currentProfile() {
    const st = getStore(); if (!st) return null;
    const p = st.getState().profiles;
    if (!p || !p.current || !p.current.profileId) return null;
    const { deviceId, profileId } = p.current;
    const entry = p.devices?.[deviceId]?.[profileId.namespace]?.[profileId.index];
    return entry ? (entry.present || entry) : null;
  }

  // The keyboard view's context ({ activeLayer, selectedKeys, ... }).
  function keyboardContext() {
    let ctx = null;
    walkFibers(f => {
      const v = f.memoizedProps && f.memoizedProps.value;
      if (v && typeof v === 'object' && 'activeLayer' in v && 'selectedKeys' in v) { ctx = v; return false; }
    });
    return ctx;
  }

  // On-screen geometry of every key in the keyboard preview: [{ r, c, x, y, w, h }]
  function keyGeometry() {
    const map = new Map();
    walkFibers(f => {
      const p = f.memoizedProps;
      if (p && p.index && p.index.rowNr != null && 'showMissingBindWarning' in p) {
        let h = f.return;
        while (h && typeof h.type !== 'string') h = h.return;
        const el = h && h.stateNode;
        if (!el || !el.getBoundingClientRect) return;
        const b = el.getBoundingClientRect();
        if (!b.width || !b.height) return;
        const id = p.index.rowNr + ',' + p.index.colNr;
        const prev = map.get(id);
        if (!prev || b.width * b.height > prev.w * prev.h)
          map.set(id, { r: p.index.rowNr, c: p.index.colNr, x: b.x, y: b.y, w: b.width, h: b.height });
      }
    });
    return [...map.values()];
  }

  // The light bar strip drawn in the keyboard preview (10 elements with classes led-0 … led-9).
  // Returns { x, y, w, h, leds: [{ x, y, w, h, color }] } or null.
  function lightbarGeometry() {
    for (const first of document.querySelectorAll('[class*="led-0"]')) {
      let strip = first.parentElement;
      while (strip && strip !== document.body && !strip.querySelector('[class*="led-9"]')) strip = strip.parentElement;
      if (!strip || strip === document.body) continue;
      const leds = [];
      for (let i = 0; i < 10; i++) {
        const e = strip.querySelector(`[class*="led-${i}"]`);
        if (!e) break;
        const b = e.getBoundingClientRect();
        const m = getComputedStyle(e).backgroundColor.match(/\d+(\.\d+)?/g);
        const color = m && (m.length < 4 || +m[3] > 0) ? { red: +m[0], green: +m[1], blue: +m[2] } : null;
        leds.push({ x: b.x, y: b.y, w: b.width, h: b.height, color });
      }
      if (leds.length !== 10 || !leds[0].w) continue;
      const b = strip.getBoundingClientRect();
      return { x: b.x, y: b.y, w: b.width, h: b.height, leds };
    }
    return null;
  }

  // Pure colour / gradient logic lives in WootCore (top of file).
  const { hexToRgb, rgbToHex, toLin, fromLin, sampleGradient, rgbToHsv, hsvToRgb, bbox } = WootCore;

  // =====================================================================
  // Light bar data
  // =====================================================================

  const currentLbLayer = uid => currentProfile()?.lightbar?.layers?.find(l => l.uid === uid) || null;

  function lbSupported(layer) {
    if (!layer) return false;
    const k = layer.effect.oneofKind, e = layer.effect[k];
    return !!e && 'colour' in e && (k === 'solid' || Array.isArray(e.colour));
  }

  // Light bar effects that can hold per-LED colours, topmost first (the top one is what you see).
  function lightbarTargets() {
    const layers = currentProfile()?.lightbar?.layers || [];
    const out = [];
    for (let i = layers.length - 1; i >= 0; i--) {
      if (!lbSupported(layers[i])) continue;
      const pos = layers.length - i;
      out.push({ uid: layers[i].uid, label: `${layers[i].title || layers[i].effect.oneofKind} (#${pos} in list${pos === 1 ? ', top' : ''})` });
    }
    return out;
  }

  // Write per-LED colours into a light bar effect. ledColour(i) is called for each LED in its range.
  function writeLightbarLayer(layerUid, ledColour) {
    const st = getStore(); if (!st) throw new Error('Wootility store not found');
    const layer = currentLbLayer(layerUid);
    if (!layer) throw new Error('Light Indicator effect not found');
    if (!lbSupported(layer)) throw new Error('That effect does not support per-LED colours');
    const kind = layer.effect.oneofKind, eff = layer.effect[kind];
    const lb = eff.canvas?.lightbar || { start: 0, end: 9 };
    const colour = [...Array(10)].map((_, i) =>
      i >= lb.start && i <= lb.end ? ledColour(i, lb)
        : (Array.isArray(eff.colour) ? eff.colour[i] : eff.colour) || { red: 0, green: 0, blue: 0 });
    const before = currentProfile(), changes = !WootCore.sameJson(eff.colour, colour);
    st.dispatch({ type: 'CHANGE_LIGHTBAR_LAYER', layer: { ...layer, effect: { ...layer.effect, [kind]: { ...eff, colour } } } });
    if (changes && currentProfile() === before) throw ignored('CHANGE_LIGHTBAR_LAYER');
    return colour;
  }

  // =====================================================================
  // Shared UI bits (styled to match Wootility's dark theme)
  // =====================================================================

  const ACCENT = '#f2c94c';
  const FONT = '"Nunito Sans", sans-serif';

  function button(text, opts = {}) {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = text;
    Object.assign(b.style, {
      fontFamily: FONT, fontSize: '14px', fontWeight: '600', color: 'rgb(232,235,237)',
      background: 'rgba(182,196,210,0.16)', border: '1px solid rgba(255,255,255,0.16)',
      borderRadius: '6px', padding: opts.small ? '5px 10px' : '8px 12px', cursor: 'pointer',
      whiteSpace: 'nowrap',
    });
    b.onmouseenter = () => { if (!b.disabled && !b.dataset.active) b.style.background = 'rgba(182,196,210,0.28)'; };
    b.onmouseleave = () => { if (!b.dataset.active) b.style.background = 'rgba(182,196,210,0.16)'; };
    return b;
  }
  // Wootility's "Effect selection" look: dark rounded box, options that fade in a yellow outline on hover
  // and turn solid yellow when selected.
  const WOOT = {
    boxBg: 'rgb(17,18,19)', boxBorder: '1px solid rgba(182,196,210,0.16)',
    text: 'rgb(166,173,181)', textOn: 'rgb(24,26,27)', hoverBg: 'rgba(175,189,203,0.08)',
    hoverBorder: '#FFC82E', onBg: '#FFD45C', onBorder: '#FFBC00', label: 'rgb(204,209,214)',
    offBorder: 'rgba(255,255,255,0.16)',   // grey outline on unselected buttons
  };
  function wootGroup(labelText) {
    const wrap = el('div', { display: 'flex', flexDirection: 'column', gap: '8px' });
    const label = el('div', { fontFamily: FONT, fontSize: '14px', fontWeight: '700', textTransform: 'uppercase', color: WOOT.label, lineHeight: '1.2' }, labelText || '');
    if (!labelText) label.style.display = 'none';
    const box = el('div', { display: 'flex', alignItems: 'center', gap: '8px' });   // no dark box: just the controls
    wrap.append(label, box);
    return { wrap, label, box };
  }
  function wootOption(b) {
    b.dataset.woot = '1';
    Object.assign(b.style, {
      background: 'transparent', border: `1px solid ${WOOT.offBorder}`, borderRadius: '4px', color: WOOT.text,
      fontSize: '14px', fontWeight: '700', padding: '0 12px', height: '34px', boxSizing: 'border-box',
      display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: '8px', transition: 'all 0.3s ease-out',
    });
    b.onmouseenter = () => { if (!b.disabled && !b.dataset.active) { b.style.background = WOOT.hoverBg; b.style.borderColor = WOOT.hoverBorder; } };
    b.onmouseleave = () => { if (!b.dataset.active) { b.style.background = 'transparent'; b.style.borderColor = WOOT.offBorder; } };
    return b;
  }
  function setActive(b, on) {
    if (b.dataset.woot) {
      if (on) { b.dataset.active = '1'; Object.assign(b.style, { background: WOOT.onBg, borderColor: WOOT.onBorder, color: WOOT.textOn }); }
      else { delete b.dataset.active; Object.assign(b.style, { background: 'transparent', borderColor: WOOT.offBorder, color: WOOT.text }); }
      return;
    }
    if (on) { b.dataset.active = '1'; b.style.borderColor = ACCENT; b.style.background = 'rgba(242,201,76,0.12)'; }
    else { delete b.dataset.active; b.style.borderColor = 'rgba(255,255,255,0.16)'; b.style.background = 'rgba(182,196,210,0.16)'; }
    b.style.zIndex = on ? '1' : '';   // in a joined group, the active button's border sits on top of the shared edge
  }
  function setDisabled(b, off) {
    b.disabled = off; b.style.opacity = off ? '0.45' : '1'; b.style.cursor = off ? 'not-allowed' : 'pointer';
  }
  function el(tag, style = {}, text) {
    const e = document.createElement(tag);
    if (tag === 'input') e.classList.add('woot-mod-field');
    Object.assign(e.style, style);
    if (text != null) e.textContent = text;
    return e;
  }
  // Show/hide while keeping the element's own display (e.g. flex rows stay flex).
  const show = (e, on) => {
    if (e.dataset.disp === undefined) e.dataset.disp = e.style.display === 'none' ? '' : e.style.display;
    e.style.display = on ? e.dataset.disp : 'none';
  };
  // Small caps labels: line-height 1 plus a 1px nudge so the capitals sit on the optical centre of the row
  const labelStyle = { fontFamily: FONT, fontSize: '11px', fontWeight: '700', letterSpacing: '0.06em', textTransform: 'uppercase', color: 'rgba(232,235,237,0.6)', lineHeight: '1', transform: 'translateY(1px)' };
  // Text fields match Wootility's colour-picker inputs (hover / focus styles live in the woot-mod-style sheet)
  // Every text / number field gets the shared .woot-mod-field class (see FIELD_CSS); inline styles only set sizes.
  const fieldStyle = {};
  const FIELD_CSS =
    '.woot-mod-field:not([type=range]){font-family:inherit;font-size:13px;color:rgb(232,235,237);background:rgb(17,18,19);'
    + 'border:1px solid rgba(255,255,255,0.16);border-radius:6px;padding:6px 8px;height:34px;box-sizing:border-box;outline:none;'
    + 'transition:background-color .2s,border-color .2s}'
    + '.woot-mod-field:not([type=range]):hover{background:#181a1b;border-color:rgba(255,255,255,0.28)}'
    + '.woot-mod-field:not([type=range]):focus{border-color:#ffd45c}';

  // =====================================================================
  // Gradient editor for keys and light bar (RGB Settings page)
  //
  // Edits show live in Wootility's own keyboard preview. Clicks write straight away; continuous
  // gestures (dragging stops, the angle slider, the colour picker, setting the direction on the
  // keyboard) only repaint the preview while you drag and write once when you let go, so each
  // gesture is a single step in Wootility's undo history.
  // =====================================================================

  const CARD_ID = 'woot-mod-gradient-card';
  const OVERLAY_ID = 'woot-mod-direction-overlay';
  const STORE_KEY = 'wootMod.gradient';

  const defaults = {
    // Keys
    stops: [{ pos: 0, color: '#ffe300' }, { pos: 0.5, color: '#ff8f57' }, { pos: 1, color: '#8707f7' }],
    mode: 'linear', angle: 0, cx: 0.5, cy: 0.5, blend: 'oklab',
    // Light bar (runs left → right across its 10 LEDs)
    lb: { stops: [{ pos: 0, color: '#ffe300' }, { pos: 0.5, color: '#ff8f57' }, { pos: 1, color: '#8707f7' }], blend: 'oklab' },
    // Light bar locked to the key gradient
    lock: false,
  };
  function loadState() {
    try {
      const saved = JSON.parse(localStorage.getItem(STORE_KEY) || '{}');
      return { ...structuredClone(defaults), ...saved, lb: { ...structuredClone(defaults.lb), ...(saved.lb || {}) } };
    } catch { return structuredClone(defaults); }
  }
  try { localStorage.removeItem('wootMod.keyLayout'); } catch {}   // cache used only by the old Match gradient button
  let G = loadState();
  G.blend = 'oklab'; G.lb.blend = 'oklab';   // always Smooth (OKLab); older versions also offered plain RGB
  let target = 'keys';            // 'keys' | 'lb' (which part the editor is working on)
  let lbTargetUid = null;         // light bar effect to write to
  let selected = 0;               // selected stop index in the current target
  const persist = () => { try { localStorage.setItem(STORE_KEY, JSON.stringify(G)); } catch {} };

  // The gradient being edited: keys use G itself, the light bar uses G.lb.
  const E = () => (target === 'lb' ? G.lb : G);

  // ---- Live sync ----
  // Only an actual edit writes anything: opening the page or switching Keys/Light bar never does.
  const keysSig = () => JSON.stringify([G.stops, G.mode, G.angle, G.cx, G.cy, G.blend]);
  const lbSig = () => JSON.stringify(G.lb);
  // If the light bar is synced, mirror it now so opening the page never writes anything.
  if (G.lock) G.lb = { stops: G.stops.map(x => ({ ...x })), blend: G.blend };
  const live = { keys: keysSig(), lb: lbSig(), painted: false };

  // ---- Gestures ----
  // A drag (stop, slider, picker, direction) only repaints the preview while it's in progress and
  // writes once at the end, so it becomes a single step in Wootility's undo history.
  const gest = { id: null, nextId: 0 };
  const startGesture = () => { if (gest.id == null) gest.id = ++gest.nextId; };
  // Card hooks: coalesce redraws to one per screen frame during drags, and flush the last one when a drag ends.
  let requestUpdate = () => {}, flushUpdate = () => {};
  const endGesture = () => {
    if (gest.id == null) return;
    flushUpdate();
    gest.id = null; gest.paint = null;
    syncLive();
    persist();
  };

  // ---- Undo/redo: Wootility's own ----
  // Every write records the editor settings that produced it, keyed by the profile state it
  // created. When Wootility's undo/redo brings back one of those states, the editor follows.
  const snaps = new WeakMap();
  // When the light bar is locked, one edit writes the keys and then the light bar (two undo steps
  // in Wootility). The in-between state is remembered so undo/redo can step over it.
  const pairs = new WeakMap();
  const rememberSnapshot = () => { const p = currentProfile(); if (p) snaps.set(p, { g: JSON.stringify(G), t: target }); };

  // ---- Gradient maths ----

  const keyParams = keys => WootCore.keyParams(keys, G);

  const computeKeyColors = keys => keyParams(keys).map(({ k, t }) => ({ k, color: sampleGradient(G.stops, t, G.blend) }));
  const computeLedColors = () => WootCore.ledColours(G.lb.stops, G.lb.blend, 10);
  const activeLayer = () => keyboardContext()?.activeLayer ?? 0;

  function applyToKeys() {
    const st = getStore(), prof = currentProfile();
    if (!st || !prof) throw new Error('Wootility store not ready');
    const keys = keyGeometry();
    if (!keys.length) throw new Error('Keyboard preview not found');
    const layer = activeLayer();
    const base = layer === 0 ? prof.colors.kbdArray : prof.colors.layers?.[layer - 1];
    if (!base) throw new Error('No colour grid for layer ' + layer);
    const grid = base.map(row => row.map(c => ({ ...c })));
    for (const { k, color } of computeKeyColors(keys)) if (grid[k.r] && grid[k.r][k.c]) grid[k.r][k.c] = color;
    const changes = !WootCore.sameJson(base, grid);
    st.dispatch({ type: 'CHANGE_COLORS', colors: { kind: 'static', inner: grid }, layer });
    if (changes && currentProfile() === prof) throw ignored('CHANGE_COLORS');
    return { layer, keys: keys.length };
  }

  function resolveLbTarget() {
    const targets = lightbarTargets();
    if (!targets.some(t => t.uid === lbTargetUid)) lbTargetUid = targets[0]?.uid ?? null;
    return targets;
  }

  function applyToLightbar() {
    resolveLbTarget();
    if (!lbTargetUid) throw new Error('No Solid effect on the Light Indicator to write to. Add one on the Light Indicator page.');
    const leds = computeLedColors();
    writeLightbarLayer(lbTargetUid, i => leds[i]);
  }

  // Paint Wootility's own preview directly (no store write) while a gesture is in progress.
  // The keys, their elements and the light bar LEDs are measured once per drag, not on every move.
  function paintTargets() {
    if (gest.paint) return gest.paint;
    const layer = activeLayer(), keys = keyGeometry(), strip = lightbarStrip();
    const t = {
      keys,
      keyEls: keys.map(k => document.querySelector(`.key-${k.r}-${k.c}-${layer} .keyRender`)),
      leds: strip ? [...Array(10)].map((_, i) => strip.querySelector(`[class*="led-${i}"]`)) : [],
    };
    if (gest.id != null) gest.paint = t;
    return t;
  }
  function paintPreview() {
    const t = paintTargets();
    if (target === 'keys') computeKeyColors(t.keys).forEach(({ color }, i) => { const e = t.keyEls[i]; if (e) e.style.backgroundColor = rgbToHex(color); });
    if (target === 'lb' || G.lock) computeLedColors().forEach((c, i) => { const e = t.leds[i]; if (e) e.style.backgroundColor = rgbToHex(c); });
    live.painted = true;
  }
  function clearPaint() {
    if (!live.painted) return;
    document.querySelectorAll('.keyRender, [class*="led-"]').forEach(e => { if (e.style.backgroundColor) e.style.backgroundColor = ''; });
    live.painted = false;
  }

  let onLiveStatus = () => {};
  // Push the current edit to Wootility if anything changed for the current target.
  const mirrorKeysToLightbar = () => { G.lb = { stops: G.stops.map(s => ({ ...s })), blend: G.blend }; };
  function syncLive() {
    if (G.lock && target === 'keys') mirrorKeysToLightbar();
    const sig = target === 'keys' ? keysSig() : lbSig();
    const lbDue = G.lock && target === 'keys' && lbSig() !== live.lb;
    if (sig === live[target] && !lbDue) {          // back where we started: drop any preview paint
      clearPaint();
      return;
    }
    if (gest.id != null) { paintPreview(); return; }     // preview only until the gesture ends
    try {
      if (target === 'keys') {
        const before = currentProfile();
        if (sig !== live.keys) { applyToKeys(); live.keys = sig; }
        if (lbDue) {
          const mid = currentProfile();
          applyToLightbar();
          live.lb = lbSig();
          if (mid !== before) pairs.set(mid, { before, after: currentProfile() });
        }
      } else {
        applyToLightbar();
        live.lb = sig;
      }
      rememberSnapshot();
      onLiveStatus(null);
    } catch (e) { console.error('[woot-mod]', e); onLiveStatus(e.message); }
    // Let Wootility re-render from the store, then drop our temporary paint.
    requestAnimationFrame(clearPaint);
  }

  // ---- Light bar strip in Wootility's preview ----
  function lightbarStrip() {
    for (const first of document.querySelectorAll('[class*="led-0"]')) {
      let strip = first.parentElement;
      while (strip && strip !== document.body && !strip.querySelector('[class*="led-9"]')) strip = strip.parentElement;
      if (strip && strip !== document.body && strip.getBoundingClientRect().width) return strip;
    }
    return null;
  }

  // ---- Direction hint: briefly show the gradient's direction arrow over the keys when the angle changes ----
  const FLASH_ID = 'woot-mod-direction-flash';
  const flash = { el: null, lines: null, box: null, timer: null, fade: null };
  function hideDirectionFlash() {
    clearTimeout(flash.timer); clearTimeout(flash.fade);
    flash.el && flash.el.remove();
    Object.assign(flash, { el: null, lines: null, box: null, timer: null, fade: null });
  }
  function flashDirection() {
    if (overlay.el) return;                       // the draw overlay already shows the arrow
    if (!flash.el) {
      const k = keyGeometry(); if (!k.length) return;
      const b = bbox(k);
      flash.box = { x: b.minX, y: b.minY, w: b.maxX - b.minX, h: b.maxY - b.minY };
      const o = el('div', {
        position: 'fixed', zIndex: '9998', pointerEvents: 'none', boxSizing: 'border-box',
        left: flash.box.x - 8 + 'px', top: flash.box.y - 8 + 'px', width: flash.box.w + 16 + 'px', height: flash.box.h + 16 + 'px',
        background: 'rgba(0,0,0,0.12)', border: `2px dashed ${ACCENT}`, borderRadius: '10px',
        opacity: '1', transition: 'opacity 0.35s ease',
      });
      o.id = FLASH_ID;
      const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
      Object.assign(svg.style, { position: 'absolute', inset: '0', width: '100%', height: '100%', overflow: 'visible' });
      svg.innerHTML = `<defs><marker id="woot-mod-flash-arrow" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0,0 L10,5 L0,10 z" fill="${ACCENT}"/></marker></defs>
        <line stroke="rgba(0,0,0,0.55)" stroke-width="6" stroke-linecap="round"/>
        <line stroke="${ACCENT}" stroke-width="3" stroke-linecap="round" marker-end="url(#woot-mod-flash-arrow)"/>`;
      o.append(svg);
      document.body.append(o);
      flash.el = o; flash.lines = svg.querySelectorAll('line');
    }
    const { w, h } = flash.box, cx = 8 + w / 2, cy = 8 + h / 2, len = Math.min(w, h) * 0.42, a = G.angle * Math.PI / 180;
    const pts = [cx - Math.cos(a) * len, cy - Math.sin(a) * len, cx + Math.cos(a) * len, cy + Math.sin(a) * len];
    flash.lines.forEach(l => ['x1', 'y1', 'x2', 'y2'].forEach((k, i) => l.setAttribute(k, pts[i])));
    flash.el.style.opacity = '1';
    clearTimeout(flash.timer); clearTimeout(flash.fade);
    flash.timer = setTimeout(() => {
      if (flash.el) flash.el.style.opacity = '0';
      flash.fade = setTimeout(hideDirectionFlash, 400);
    }, 1200);
  }

  // ---- Direction overlay: drag on the keyboard to set the angle, or click to set the radial centre ----
  const overlay = { el: null, stop: null, onClose: null };
  function closeOverlay() {
    if (!overlay.el) return;
    overlay.stop && overlay.stop(); overlay.stop = null;
    overlay.el.remove(); overlay.el = null;
    window.removeEventListener('keydown', overlayKey, true);
    endGesture();
    overlay.onClose && overlay.onClose();
  }
  const overlayKey = e => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closeOverlay(); } };

  function openOverlay(onChange, onClose) {
    closeOverlay();
    hideDirectionFlash();
    const keys = keyGeometry();
    if (!keys.length) return false;
    const o = el('div', {
      position: 'fixed', zIndex: '9999', cursor: 'crosshair', touchAction: 'none',
      background: 'rgba(0,0,0,0.18)', border: `2px dashed ${ACCENT}`, borderRadius: '10px', boxSizing: 'border-box',
    });
    o.id = OVERLAY_ID;
    const label = el('div', {
      position: 'absolute', left: '10px', top: '-30px', padding: '3px 10px', borderRadius: '6px',
      background: '#1b1b1b', border: `1px solid ${ACCENT}`, color: '#eee', font: `600 13px ${FONT}`, whiteSpace: 'nowrap',
    });
    const svgNS = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(svgNS, 'svg');
    Object.assign(svg.style, { position: 'absolute', inset: '0', width: '100%', height: '100%', pointerEvents: 'none', overflow: 'visible' });
    svg.innerHTML = `<defs><marker id="woot-mod-arrow" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0,0 L10,5 L0,10 z" fill="${ACCENT}"/></marker></defs>
      <line stroke="${ACCENT}" stroke-width="3" stroke-linecap="round" marker-end="url(#woot-mod-arrow)"/>
      <circle r="9" fill="none" stroke="#fff" stroke-width="2.5"/><circle r="12" fill="none" stroke="#000" stroke-width="1.2"/>`;
    const line = svg.querySelector('line'), rings = svg.querySelectorAll('circle');
    o.append(svg, label);
    document.body.append(o);
    overlay.el = o; overlay.onClose = onClose;

    let box = null, drag = null;
    function place() {
      const k = keyGeometry(); if (!k.length) return;
      const b = bbox(k);
      box = { x: b.minX, y: b.minY, w: b.maxX - b.minX, h: b.maxY - b.minY };
      Object.assign(o.style, { left: box.x - 8 + 'px', top: box.y - 8 + 'px', width: box.w + 16 + 'px', height: box.h + 16 + 'px' });
      draw();
    }
    function draw() {
      if (!box) return;
      const radial = G.mode === 'radial';
      label.textContent = radial ? 'Click or drag to place the centre • Esc to finish' : 'Drag across the keys to set the direction • Esc to finish';
      line.style.display = radial ? 'none' : '';
      rings.forEach(r => (r.style.display = radial ? '' : 'none'));
      if (radial) {
        rings.forEach(r => { r.setAttribute('cx', 8 + G.cx * box.w); r.setAttribute('cy', 8 + G.cy * box.h); });
      } else {
        const cx = 8 + box.w / 2, cy = 8 + box.h / 2, len = Math.min(box.w, box.h) * 0.42, a = G.angle * Math.PI / 180;
        const [x1, y1, x2, y2] = drag && drag.moved
          ? [drag.x0 - box.x + 8, drag.y0 - box.y + 8, drag.x - box.x + 8, drag.y - box.y + 8]
          : [cx - Math.cos(a) * len, cy - Math.sin(a) * len, cx + Math.cos(a) * len, cy + Math.sin(a) * len];
        line.setAttribute('x1', x1); line.setAttribute('y1', y1); line.setAttribute('x2', x2); line.setAttribute('y2', y2);
      }
    }
    // Follow scrolling/resizing without re-measuring every frame (measuring walks the React tree).
    let queued = false;
    const replace = () => { if (queued) return; queued = true; requestAnimationFrame(() => { queued = false; if (overlay.el === o) place(); }); };
    window.addEventListener('scroll', replace, true);
    window.addEventListener('resize', replace);
    const timer = setInterval(replace, 500);
    overlay.stop = () => { window.removeEventListener('scroll', replace, true); window.removeEventListener('resize', replace); clearInterval(timer); };
    place();

    function setCentre(e) {
      G.cx = Math.min(1, Math.max(0, (e.clientX - box.x) / box.w));
      G.cy = Math.min(1, Math.max(0, (e.clientY - box.y) / box.h));
      draw();
      onChange();
    }
    o.addEventListener('pointerdown', e => {
      e.preventDefault(); e.stopPropagation();
      o.setPointerCapture(e.pointerId);
      startGesture();
      drag = { x0: e.clientX, y0: e.clientY, x: e.clientX, y: e.clientY, moved: false };
      if (G.mode === 'radial') setCentre(e);
    });
    o.addEventListener('pointermove', e => {
      if (!drag) return;
      if (G.mode === 'radial') return setCentre(e);
      drag.x = e.clientX; drag.y = e.clientY;
      const dx = drag.x - drag.x0, dy = drag.y - drag.y0;
      if (Math.hypot(dx, dy) < 8) return;
      drag.moved = true;
      G.angle = WootCore.angleFromVector(dx, dy);
      draw();                                       // the arrow follows the pointer straight away
      onChange();
    });
    const up = () => { drag = null; endGesture(); draw(); };
    o.addEventListener('pointerup', up);
    o.addEventListener('pointercancel', up);
    window.addEventListener('keydown', overlayKey, true);
    return true;
  }

  // ---- Stop colour picker: a copy of Wootility's own Colours picker ----
  // We clone the markup of Wootility's picker (so it picks up Wootility's own styling) and drive
  // the copy ourselves. Only the parts that move with the colour are set inline.
  const isPickerFiber = f => { const p = f.memoizedProps; return !!(p && p.rgbColor && 'swatches' in p && typeof p.onChange === 'function'); };
  function wootilityPicker() {
    // Markup: the picker inside the "Colours" card. Recently used colours: from the picker's props.
    const heading = [...document.querySelectorAll('div,p,span,h2,h3')]
      .find(e => e.childElementCount === 0 && /^colou?rs$/i.test(e.textContent.trim()));
    const cardEl = heading && heading.closest('.chakra-card');
    const pickerEl = cardEl && cardEl.querySelector('.chakra-card__body > .chakra-stack');
    let f = null;
    walkFibers(n => { if (isPickerFiber(n)) { f = n; return false; } });   // current tree only
    const swatches = f && Array.isArray(f.memoizedProps.swatches) ? f.memoizedProps.swatches : [];
    const ok = pickerEl && pickerEl.children.length >= 3 && pickerEl.querySelector('input');
    return ok ? { swatches, el: pickerEl } : null;
  }

  // Builds the picker. onPick(hex, phase): phase is 'start' | 'move' | 'end' for drags, 'set' for one-off changes.
  // RGB or HEX colour entry, shared by the stop's tag and its colour picker. Until the user picks one,
  // it follows Wootility's own setting.
  const MODE_KEY = 'wootMod.colourMode';
  const colourMode = {
    get() {
      try { const m = localStorage.getItem(MODE_KEY); if (m === 'RGB' || m === 'HEX') return m; } catch {}
      try { if (/hex/i.test(getStore().getState().wootilityConfig.colourPickerInputType)) return 'HEX'; } catch {}
      return 'RGB';
    },
    set(m) { try { localStorage.setItem(MODE_KEY, m); } catch {} colourMode.onChange(); },
    onChange: () => {},
  };

  function createStopPicker(onPick) {
    const src = wootilityPicker();
    if (!src || !src.el) return null;
    const tpl = src.el.cloneNode(true);
    const shellCard = src.el.closest('.chakra-card');
    const shellBody = src.el.closest('.chakra-card__body');
    const pop = shellCard ? shellCard.cloneNode(false) : el('div', { background: '#222', borderRadius: '12px', padding: '16px' });
    const body = shellBody ? shellBody.cloneNode(false) : el('div');
    body.append(tpl); pop.append(body);
    pop.removeAttribute('id');
    Object.assign(pop.style, {
      position: 'fixed', zIndex: '10000', width: '300px', minHeight: '0', maxWidth: 'none', height: 'auto', margin: '0',
      boxShadow: '0 12px 32px rgba(0,0,0,0.55), 0 0 0 1px rgba(255,255,255,0.08)', display: 'none',
    });

    const [sat, hueRow, inputsBox] = tpl.children;
    const satThumb = sat.firstElementChild;
    const [eyeBtn, hueBar] = hueRow.children;
    const hueThumb = hueBar.firstElementChild;
    const inRow = inputsBox.children[0], recent = inputsBox.children[1];
    const modeBtn = inRow.children[0];
    inRow.children[1].remove();                                  // Wootility's (hidden) menu: we toggle instead
    const fields = inRow.children[1];
    const modeLabel = [...modeBtn.querySelectorAll('div,span')].find(e => e.childElementCount === 0 && /^(RGB|HEX)$/.test(e.textContent.trim())) || modeBtn;
    // Wootility's inputs row holds either three R / G / B boxes (each an input with a label under it) or,
    // in its HEX mode, one hex input and a copy button. Build both of ours from whichever is there.
    const labelled = [...fields.children].filter(w => w.tagName !== 'INPUT' && w.querySelector('input'));
    let rgbWraps;
    if (labelled.length >= 3) {
      rgbWraps = labelled.slice(0, 3);
    } else {
      const tplInput = fields.querySelector('input');
      if (!tplInput) return null;
      fields.textContent = '';
      Object.assign(fields.style, { display: 'flex', flexDirection: 'row', alignItems: 'flex-start', gap: '8px', width: '100%' });
      rgbWraps = ['R', 'G', 'B'].map(l => {
        const w = el('div', { display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '4px', flex: '1', minWidth: '0' });
        const inp = tplInput.cloneNode(false);
        inp.type = 'number'; inp.min = 0; inp.max = 255; inp.removeAttribute('maxlength');
        inp.style.width = '100%';
        w.append(inp, el('div', { fontSize: '12px', opacity: '0.6' }, l));
        fields.append(w);
        return w;
      });
    }
    const rgbInputs = rgbWraps.map(w => w.querySelector('input'));
    const hexWrap = rgbWraps[0].cloneNode(true);
    const hexInput = hexWrap.querySelector('input');
    hexInput.type = 'text'; hexInput.maxLength = 7;
    hexInput.removeAttribute('min'); hexInput.removeAttribute('max');
    const hexLabel = hexWrap.children[1]; if (hexLabel) hexLabel.textContent = 'hex';
    Object.assign(hexWrap.style, { width: '100%', flex: '1' });
    fields.append(hexWrap);
    const grid = recent.children[1];
    const swatchTpl = grid.firstElementChild ? grid.firstElementChild.cloneNode(false) : el('div', { width: '32px', height: '32px', borderRadius: '50%' });
    modeBtn.title = 'Switch between RGB and HEX';
    eyeBtn.title = 'Eye Dropper';
    [sat, hueBar].forEach(e => { e.style.touchAction = 'none'; });

    let hsv = { h: 0, s: 1, v: 1 };
    const hex = () => rgbToHex(hsvToRgb(hsv));

    function render() {
      const mode = colourMode.get();
      const rgb = hsvToRgb(hsv);
      const hueRgb = hsvToRgb({ h: hsv.h, s: 1, v: 1 });
      sat.style.backgroundImage = `linear-gradient(0deg, rgb(0, 0, 0), rgba(0, 0, 0, 0)), linear-gradient(90deg, rgb(255, 255, 255), rgb(${hueRgb.red}, ${hueRgb.green}, ${hueRgb.blue}))`;
      satThumb.style.left = `${hsv.s * 100}%`;
      satThumb.style.top = `${(1 - hsv.v) * 100}%`;
      satThumb.style.backgroundColor = rgbToHex(rgb);
      hueThumb.style.left = `${hsv.h / 360 * 100}%`;
      modeLabel.textContent = mode;
      rgbWraps.forEach(w => (w.style.display = mode === 'RGB' ? '' : 'none'));
      hexWrap.style.display = mode === 'HEX' ? '' : 'none';
      [rgb.red, rgb.green, rgb.blue].forEach((v, i) => { if (document.activeElement !== rgbInputs[i]) rgbInputs[i].value = v; });
      if (document.activeElement !== hexInput) hexInput.value = rgbToHex(rgb);
      markSwatch();
    }

    function drag(target, onPos) {
      target.addEventListener('pointerdown', e => {
        e.preventDefault();
        target.setPointerCapture(e.pointerId);
        const at = ev => { const r = target.getBoundingClientRect(); onPos(Math.min(1, Math.max(0, (ev.clientX - r.left) / r.width)), Math.min(1, Math.max(0, (ev.clientY - r.top) / r.height))); render(); };
        at(e); onPick(hex(), 'start');
        const move = ev => { at(ev); onPick(hex(), 'move'); };
        const up = () => { target.removeEventListener('pointermove', move); target.removeEventListener('pointerup', up); target.removeEventListener('pointercancel', up); onPick(hex(), 'end'); };
        target.addEventListener('pointermove', move);
        target.addEventListener('pointerup', up);
        target.addEventListener('pointercancel', up);
      });
    }
    drag(sat, (x, y) => { hsv = { ...hsv, s: x, v: 1 - y }; });
    drag(hueBar, x => { hsv = { ...hsv, h: Math.min(359.9, x * 360) }; });

    const setHex = h => { hsv = rgbToHsv(hexToRgb(h)); render(); onPick(hex(), 'set'); };
    rgbInputs.forEach(inp => inp.addEventListener('change', () => {
      const v = rgbInputs.map(i => Math.max(0, Math.min(255, Math.round(+i.value || 0))));
      setHex(rgbToHex({ red: v[0], green: v[1], blue: v[2] }));
    }));
    hexInput.addEventListener('change', () => {
      const v = hexInput.value.trim().replace(/^#?/, '#');
      if (/^#[0-9a-f]{6}$/i.test(v)) setHex(v.toLowerCase()); else render();
    });
    [...rgbInputs, hexInput].forEach(inp => inp.addEventListener('keydown', e => { if (e.key === 'Enter') inp.blur(); }));
    modeBtn.addEventListener('click', () => { colourMode.set(colourMode.get() === 'RGB' ? 'HEX' : 'RGB'); render(); });
    if (window.EyeDropper) {
      eyeBtn.addEventListener('click', async () => {
        try { const r = await new window.EyeDropper().open(); setHex(r.sRGBHex.toLowerCase()); } catch {}
      });
    } else eyeBtn.style.display = 'none';

    function renderSwatches() {
      const list = (wootilityPicker()?.swatches || src.swatches || []).filter(c => /^#?[0-9a-f]{6}$/i.test(c));
      grid.textContent = '';
      list.forEach(c => {
        const sw = swatchTpl.cloneNode(false);
        const col = c.startsWith('#') ? c : '#' + c;
        Object.assign(sw.style, { backgroundColor: col, cursor: 'pointer', outlineOffset: '2px' });
        sw.title = col;
        sw.dataset.hex = col.toLowerCase();
        sw.addEventListener('click', () => setHex(col.toLowerCase()));
        grid.append(sw);
      });
      recent.style.display = list.length ? '' : 'none';
      markSwatch();
    }
    // Only the swatch matching the current colour gets an outline (Wootility's yellow selection ring).
    function markSwatch() {
      const cur = hex();
      [...grid.children].forEach(sw => { sw.style.outline = sw.dataset.hex === cur ? '1px solid rgb(255, 212, 92)' : 'none'; });
    }

    return {
      el: pop,
      get open() { return pop.style.display !== 'none'; },
      show(color, left, top) {
        hsv = rgbToHsv(hexToRgb(color));
        renderSwatches(); render();
        Object.assign(pop.style, { display: '', left: left + 'px', top: top + 'px' });
      },
      hide() { pop.style.display = 'none'; },
      // Follow outside changes (undo, typing in the stop's hex field) without moving the hue needlessly.
      sync(color) { if (color.toLowerCase() !== hex()) { hsv = rgbToHsv(hexToRgb(color)); render(); } },
    };
  }

  // ---- Saved gradient presets ----
  const PRESETS_KEY = 'wootMod.gradientPresets';
  const loadPresets = () => { try { const v = JSON.parse(localStorage.getItem(PRESETS_KEY) || '[]'); return Array.isArray(v) ? v : []; } catch { return []; } };
  const savePresets = list => { try { localStorage.setItem(PRESETS_KEY, JSON.stringify(list)); } catch {} };
  // Starter presets, added once (so renaming or deleting them sticks). Existing presets are kept, and a
  // starter whose name is already taken is skipped.
  const SEEDED_KEY = 'wootMod.presetsSeeded';
  try {
    if (!localStorage.getItem(SEEDED_KEY)) {
      const mine = loadPresets();
      savePresets(WootCore.seedPresets(mine));
      localStorage.setItem(SEEDED_KEY, '1');
    }
  } catch {}
  const gradientCss = (stops, blend) => WootCore.gradientCss(stops, blend, CSS.supports('background', 'linear-gradient(in oklab, red, blue)'));
  // Wootility's own Presets dropdown (Effects card), to copy its look.
  function wootilityPresetsMenu() {
    const label = [...document.querySelectorAll('div,p,span')].find(e => e.childElementCount === 0 && /^presets$/i.test(e.textContent.trim()) && !e.closest('#' + CARD_ID));
    const btn = label && label.parentElement.querySelector('button.chakra-menu__menu-button');
    const listId = btn && btn.getAttribute('aria-controls');
    const list = (listId && document.getElementById(listId)) || document.querySelector('.chakra-menu__menu-list');
    const item = list && list.querySelector('.chakra-menu__menuitem');
    return { label, btn, listClass: list ? list.className : '', itemClass: item ? item.className : '' };
  }

  // ---- UI ----
  let ui = null;
  const cleanups = [];                             // run on teardown (window listeners added by the card)

  function buildCard(templateCard, templateHeading) {
    const card = document.createElement('div');
    card.id = CARD_ID;
    if (templateCard) card.className = templateCard.className;
    Object.assign(card.style, {
      marginTop: '16px', fontFamily: FONT, color: 'rgb(232,235,237)',
      width: '100%', maxWidth: 'none', minWidth: '0', height: 'auto', minHeight: '0', maxHeight: 'none', boxSizing: 'border-box', flex: 'none',
    });
    if (!templateCard) Object.assign(card.style, { background: 'rgba(255,255,255,0.04)', borderRadius: '8px', padding: '16px' });

    // Header: title, undo/redo, type, blend
    // Heading on its own line (like Colours and Effects), then Type / Blend / Angle together on one row
    const header = el('div', {});                    // sits above the Keys buttons, level with the Presets label
    const title = el(templateHeading ? templateHeading.tagName : 'div', { margin: '0' }, 'Gradient');
    const controlsRow = el('div', { display: 'flex', alignItems: 'flex-end', justifyContent: 'flex-end', gap: '16px', flexWrap: 'wrap', marginTop: '-60px' });   // right-aligned, just under the stops (the stop's tag may overlap it)
    const angleGroup = wootGroup('Angle'), typeGroup = wootGroup('Type');
    if (templateHeading) title.className = templateHeading.className; else Object.assign(title.style, { fontSize: '16px', fontWeight: '700' });
    const typeLabel = el('span', { ...labelStyle, marginLeft: '8px' }, 'Type');
    const linearBtn = button('Linear', { small: true }), radialBtn = button('Radial', { small: true });
    // Icons: a box filled with a left-to-right fade (Linear) and a circle fading from the centre (Radial)
    const typeIcon = fill => `<svg width="16" height="16" viewBox="0 0 24 24" style="display:block;flex:none">${fill}</svg>`;
    const LINEAR_ICON = typeIcon('<defs><linearGradient id="woot-mod-ico-lin"><stop offset="0" stop-color="currentColor" stop-opacity="0.08"/><stop offset="1" stop-color="currentColor"/></linearGradient></defs>'
      + '<rect x="3" y="5" width="18" height="14" rx="2.5" fill="url(#woot-mod-ico-lin)" stroke="currentColor" stroke-width="1.8"/>');
    const RADIAL_ICON = typeIcon('<defs><radialGradient id="woot-mod-ico-rad"><stop offset="0" stop-color="currentColor"/><stop offset="1" stop-color="currentColor" stop-opacity="0.08"/></radialGradient></defs>'
      + '<circle cx="12" cy="12" r="8.5" fill="url(#woot-mod-ico-rad)" stroke="currentColor" stroke-width="1.8"/>');
    linearBtn.innerHTML = LINEAR_ICON + '<span>Linear</span>';
    radialBtn.innerHTML = RADIAL_ICON + '<span>Radial</span>';
    [linearBtn, radialBtn].forEach(b => Object.assign(b.style, { display: 'inline-flex', alignItems: 'center', gap: '6px' }));
    header.append(title);
    [linearBtn, radialBtn].forEach(wootOption);
    typeGroup.box.append(linearBtn, radialBtn);
    controlsRow.append(typeGroup.wrap);

    // Target row: keys or light bar
    // One row: Keys / Light Indicator on the left, Presets on the right
    const targetRow = el('div', { display: 'flex', alignItems: 'flex-end', justifyContent: 'space-between', gap: '16px', flexWrap: 'wrap', marginBottom: '16px' });
    const targetBox = wootGroup(null);
    const targetGroup = targetBox.box;
    const keysBtn = button('Keys', { small: true }), lbBtn = button('Light Indicator', { small: true });
    // Wootility's own sidebar icons (Material Symbols): Keyboard for the keys, Light Indicator for the light bar
    const wootIcon = d => `<svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 -960 960 960" fill="currentColor" style="display:block;flex:none"><path d="${d}"/></svg>`;
    const KEYBOARD_ICON = wootIcon('M168-240q-29.7 0-50.85-21.15Q96-282.3 96-312v-336q0-29.7 21.15-50.85Q138.3-720 168-720h624q29.7 0 50.85 21.15Q864-677.7 864-648v336q0 29.7-21.15 50.85Q821.7-240 792-240H168Zm0-72h624v-336H168v336Zm168-24h288v-72H336v72Zm-96-120h72v-72h-72v72Zm102 0h72v-72h-72v72Zm102 0h72v-72h-72v72Zm102 0h72v-72h-72v72Zm102 0h72v-72h-72v72Zm-408-96h72v-72h-72v72Zm102 0h72v-72h-72v72Zm102 0h72v-72h-72v72Zm102 0h72v-72h-72v72Zm102 0h72v-72h-72v72ZM168-312v-336 336Z');
    const LIGHT_ICON = wootIcon('M192-360v-240h576v240H192Zm252-384v-120h72v120h-72Zm280 98-51-51 68-68 51 51-68 68ZM444-96v-120h72v120h-72Zm297-99-68-68 51-51 68 68-51 51ZM236-646l-68-68 51-51 68 68-51 51Zm-17 451-51-51 68-68 51 51-68 68Zm45-237h432v-96H264v96Zm0 0v-96 96Z');
    keysBtn.innerHTML = KEYBOARD_ICON + '<span>Keys</span>';
    lbBtn.innerHTML = LIGHT_ICON + '<span>Light Indicator</span>';
    [keysBtn, lbBtn].forEach(b => Object.assign(b.style, { display: 'inline-flex', alignItems: 'center', gap: '6px' }));
    keysBtn.title = 'Edit the gradient on the keys';
    lbBtn.title = 'Edit the Light Indicator gradient (you can also click the light bar on the keyboard above)';
    // Sync: an icon-only button joined to "Light Indicator" as one split button, with a line between them.
    // Uses Wootility's own link icon (from "Link with Global Brightness"), yellow while synced like theirs.
    const lockBtn = button('', { small: true });
    const LINK_D = 'M432-288H288q-79.68 0-135.84-56.23Q96-400.45 96-480.23 96-560 152.16-616q56.16-56 135.84-56h144v72H288q-50 0-85 35t-35 85q0 50 35 85t85 35h144v72Zm-96-156v-72h288v72H336Zm192 156v-72h144q50 0 85-35t35-85q0-50-35-85t-85-35H528v-72h144q79.68 0 135.84 56.23 56.16 56.22 56.16 136Q864-400 807.84-344 751.68-288 672-288H528Z';
    const lockIcon = () => `<svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 -960 960 960" fill="currentColor" style="display:block"><path d="${LINK_D}"/></svg>`;
    [keysBtn, lbBtn, lockBtn].forEach(wootOption);
    lockBtn.style.padding = '0 8px';
    targetGroup.append(keysBtn, lbBtn, lockBtn);   // the light bar writes into its topmost Solid effect
    const status = el('div', { fontSize: '12px', margin: '0 0 14px', color: '#f2c94c' });

    // Gradient bar + stop handles, with whole-gradient tools (Space evenly, Reverse) at the bar's right end
    // and the selected stop's controls in a small tag attached under that stop.
    const barWrap = el('div', { display: 'flex', alignItems: 'flex-start', gap: '8px', marginBottom: '8px', userSelect: 'none' });
    const barArea = el('div', { position: 'relative', flex: '1', minWidth: '0', height: '108px' });
    const bar = el('div', { position: 'absolute', left: '0', right: '0', top: '0', height: '28px', borderRadius: '6px', cursor: 'copy', border: '1px solid rgba(255,255,255,0.16)' });
    bar.title = 'Click to add a stop';
    const handles = el('div', { position: 'absolute', left: '0', right: '0', top: '30px', height: '20px', outline: 'none' });
    handles.tabIndex = -1;                           // focused when a stop is clicked, so Delete / Backspace can remove it
    const SVG = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" style="display:block">';
    const iconBtn = (svg, title) => {
      const b = button('', { small: true });
      b.innerHTML = svg;
      Object.assign(b.style, { padding: '5px 8px', display: 'flex', alignItems: 'center' });
      b.title = title; b.setAttribute('aria-label', title);
      return b;
    };
    const evenBtn = iconBtn(SVG + '<path d="M4 4v16"/><path d="M20 4v16"/><rect x="9" y="7" width="6" height="10" rx="1.5"/></svg>', 'Space stops evenly');
    const revBtn = iconBtn(SVG + '<path d="M8 3 4 7l4 4"/><path d="M4 7h16"/><path d="m16 21 4-4-4-4"/><path d="M20 17H4"/></svg>', 'Reverse direction');
    const barTools = el('div', { display: 'flex', gap: '8px', flex: 'none', alignItems: 'center' });
    [evenBtn, revBtn].forEach(b => { wootOption(b); Object.assign(b.style, { height: '28px', width: '34px', padding: '0' }); });   // same height as the bar
    barTools.append(evenBtn, revBtn);

    // Stop tag: swatch, hex, position and delete for the selected stop; follows the stop along the bar
    const tag = el('div', {
      position: 'absolute', top: '58px', left: '0', display: 'flex', alignItems: 'center', gap: '6px', padding: '5px 6px',
      background: 'rgb(43,46,49)', border: '1px solid rgba(182,196,210,0.16)', borderRadius: '8px', whiteSpace: 'nowrap', zIndex: '2',
      filter: 'drop-shadow(0 4px 8px rgba(0,0,0,0.35))',   // a filter, not box-shadow, so the arrow gets the shadow too
    });
    // The arrow pointing up at the stop (drawn by WootCore.tagArrow; flush with the tag's side at 0% / 100%).
    const caret = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    Object.assign(caret.style, { position: 'absolute', left: '-1px', top: '-8px', height: '9px', overflow: 'visible', pointerEvents: 'none' });
    caret.innerHTML = '<path fill="rgb(43,46,49)"/><path fill="none" stroke="rgba(182,196,210,0.16)" stroke-width="1"/>';
    const [caretFill, caretLine] = caret.querySelectorAll('path');
    const swatch = el('button', {
      width: '34px', height: '34px', padding: '0', borderRadius: '6px', cursor: 'pointer', boxSizing: 'border-box', flex: 'none',
      border: '2px solid rgba(255,255,255,0.85)',
    });
    swatch.type = 'button';
    swatch.title = "Change this stop's colour (or double-click the stop)";
    const tagField = { ...fieldStyle, height: '34px', boxSizing: 'border-box' };   // same as the angle box
    const hexInput = el('input', { ...tagField, width: '86px', fontFamily: 'monospace' });
    hexInput.title = 'Stop colour (hex)';
    // R, G and B boxes, shown instead of the hex box in RGB mode.
    const rgbBox = el('span', { display: 'inline-flex', alignItems: 'center', gap: '4px', flex: 'none' });
    const rgbTagInputs = ['R', 'G', 'B'].map(l => {
      const box = el('span', { position: 'relative', display: 'inline-flex', alignItems: 'center' });
      const inp = el('input', { ...tagField, width: '58px', paddingLeft: '20px', textAlign: 'right', MozAppearance: 'textfield' });
      inp.type = 'number'; inp.min = 0; inp.max = 255; inp.step = 1;
      inp.classList.add('woot-mod-nospin');
      inp.title = { R: 'Red', G: 'Green', B: 'Blue' }[l] + ' (0 to 255)';
      box.append(inp, el('span', { position: 'absolute', left: '8px', fontSize: '12px', opacity: '0.6', pointerEvents: 'none' }, l));
      rgbBox.append(box);
      return inp;
    });
    const posBox = el('span', { position: 'relative', display: 'inline-flex', alignItems: 'center', flex: 'none' });
    const posInput = el('input', { ...tagField, width: '58px', paddingRight: '20px', textAlign: 'right', MozAppearance: 'textfield' });
    posInput.type = 'number'; posInput.min = 0; posInput.max = 100;
    posInput.classList.add('woot-mod-nospin');
    posInput.title = 'Position along the gradient';
    posBox.append(posInput, el('span', { position: 'absolute', right: '7px', fontSize: '13px', opacity: '0.6', pointerEvents: 'none' }, '%'));
    const delBtn = iconBtn(SVG + '<path d="M4 7h16"/><path d="M10 11v6"/><path d="M14 11v6"/><path d="M6 7l1 12a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2l1-12"/><path d="M9 7V4h6v3"/></svg>', 'Delete stop (Delete)');
    wootOption(delBtn);
    Object.assign(delBtn.style, { height: '34px', padding: '0 8px' });
    tag.append(caret, swatch, hexInput, rgbBox, posBox, delBtn);
    barArea.append(bar, handles, tag);
    barWrap.append(barArea, barTools);
    if (window.ResizeObserver) new ResizeObserver(() => placeTag()).observe(barArea);
    function placeTag() {
      const cur = E().stops[selected];
      if (!cur) return;
      const x = cur.pos * handles.clientWidth;
      const tw = tag.offsetWidth, aw = barArea.clientWidth;
      const left = Math.max(0, Math.min(aw - tw, x - tw / 2));
      tag.style.left = left + 'px';
      const a = WootCore.tagArrow(x - left, tw);
      caret.setAttribute('width', tw);
      caretFill.setAttribute('d', a.fill); caretLine.setAttribute('d', a.stroke);
      tag.style.borderTopLeftRadius = a.radiusLeft + 'px'; tag.style.borderTopRightRadius = a.radiusRight + 'px';
    }

    // Direction controls (keys only)
    const dirRow = el('div', { display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap', minHeight: '30px' });
    const angleLabel = el('span', labelStyle, 'Angle');
    const angle = el('input', { flex: 'none', width: '140px', accentColor: ACCENT });
    // Dial: shows the direction; drag it to set the angle
    const dial = el('div', { position: 'relative', width: '28px', height: '28px', borderRadius: '50%', border: '1px solid rgba(255,255,255,0.3)', boxSizing: 'border-box', cursor: 'grab', flex: 'none', touchAction: 'none' });
    const needle = el('div', { position: 'absolute', left: '50%', top: '50%', width: '11px', height: '2px', marginTop: '-1px', background: ACCENT, borderRadius: '1px', transformOrigin: '0 50%' });
    dial.append(needle, el('div', { position: 'absolute', left: '50%', top: '50%', width: '4px', height: '4px', margin: '-2px 0 0 -2px', borderRadius: '50%', background: ACCENT }));
    dial.title = 'Drag to set the angle';
    angle.type = 'range'; angle.min = 0; angle.max = 359;
    // Angle box: a compact number field with the ° sign drawn inside it (spinners hidden; arrow keys still step)
    const angleBox = el('span', { position: 'relative', display: 'inline-flex', alignItems: 'center', flex: 'none' });
    const angleNum = el('input', { ...fieldStyle, width: '54px', boxSizing: 'border-box', paddingRight: '18px', textAlign: 'right', MozAppearance: 'textfield' });
    angleNum.type = 'number'; angleNum.min = 0; angleNum.max = 359; angleNum.step = 1;
    angleNum.classList.add('woot-mod-nospin');
    angleNum.title = 'Angle in degrees (0° runs left to right, 90° top to bottom)';
    const angleDeg = el('span', { position: 'absolute', right: '7px', fontSize: '13px', opacity: '0.6', pointerEvents: 'none' }, '°');
    angleBox.append(angleNum, angleDeg);
    if (!document.getElementById('woot-mod-style')) {
      const css = el('style');
      css.id = 'woot-mod-style';
      css.textContent = '.woot-mod-nospin::-webkit-inner-spin-button,.woot-mod-nospin::-webkit-outer-spin-button{-webkit-appearance:none;margin:0}' + FIELD_CSS;
      document.head.append(css);
    }
    // Rotate: steps the angle clockwise to the next multiple of 45° (0 → 45 → 90 … → 315 → 0)
    const rotateBtn = button('', { small: true });
    rotateBtn.innerHTML = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" style="display:block"><path d="M21 12a9 9 0 1 1-9-9c2.52 0 4.93 1 6.74 2.74L21 8"/><path d="M21 3v5h-5"/></svg>';
    Object.assign(rotateBtn.style, { padding: '5px 8px', display: 'flex', alignItems: 'center' });
    rotateBtn.title = 'Rotate 45° clockwise';
    rotateBtn.setAttribute('aria-label', rotateBtn.title);
    const centreLabel = el('span', labelStyle, 'Centre');
    // Centre: two % boxes, each with an icon for its axis (↔ across, ↕ down)
    const centreVal = el('span', { display: 'inline-flex', alignItems: 'center', gap: '8px' });
    const axisIcon = vertical => `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" style="display:block;opacity:0.7${vertical ? ';transform:rotate(90deg)' : ''}"><path d="M4 12h16"/><path d="m8 8-4 4 4 4"/><path d="m16 8 4 4-4 4"/></svg>`;
    const centreField = (vertical, title) => {
      const wrap = el('span', { display: 'inline-flex', alignItems: 'center', gap: '4px' });
      wrap.title = title;
      const icon = el('span', { display: 'flex' }); icon.innerHTML = axisIcon(vertical);
      const box = el('span', { position: 'relative', display: 'inline-flex', alignItems: 'center' });
      const inp = el('input', { ...fieldStyle, width: '58px', boxSizing: 'border-box', paddingRight: '20px', textAlign: 'right', MozAppearance: 'textfield' });
      inp.type = 'number'; inp.min = 0; inp.max = 100; inp.step = 1;
      inp.classList.add('woot-mod-nospin');
      inp.setAttribute('aria-label', title);
      box.append(inp, el('span', { position: 'absolute', right: '7px', fontSize: '13px', opacity: '0.6', pointerEvents: 'none' }, '%'));
      wrap.append(icon, box);
      centreVal.append(wrap);
      return inp;
    };
    const cxInput = centreField(false, 'Centre across (0% = left, 100% = right)');
    const cyInput = centreField(true, 'Centre down (0% = top, 100% = bottom)');
    [[cxInput, 'cx'], [cyInput, 'cy']].forEach(([inp, key]) => {
      inp.addEventListener('change', () => {
        const v = +inp.value;
        if (inp.value !== '' && Number.isFinite(v)) G[key] = Math.min(1, Math.max(0, v / 100));
        update();
      });
      inp.addEventListener('keydown', e => { if (e.key === 'Enter') inp.blur(); });
    });
    // Draw on keyboard: icon button beside Reverse (a pen for direction, a crosshair for the radial centre)
    const onKbBtn = button('', { small: true });
    Object.assign(onKbBtn.style, { padding: '5px 8px', display: 'flex', alignItems: 'center' });
    const ICON = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" style="display:block">';
    const penIcon = ICON + '<path d="M12 20h9"/><path d="M16.38 3.62a1 1 0 0 1 3 3L7.37 18.64a2 2 0 0 1-.86.5l-2.87.84a.5.5 0 0 1-.62-.62l.84-2.87a2 2 0 0 1 .5-.85z"/></svg>';
    const crossIcon = ICON + '<circle cx="12" cy="12" r="9"/><path d="M12 3v4M12 17v4M3 12h4M17 12h4"/></svg>';
    dirRow.append(angleLabel, dial, angle, angleBox, rotateBtn, centreLabel, centreVal, onKbBtn);
    // Same height for the row's number boxes and icon buttons
    const ROW_H = '34px';
    [angleNum, cxInput, cyInput].forEach(i => Object.assign(i.style, { height: ROW_H, boxSizing: 'border-box' }));
    [rotateBtn, onKbBtn].forEach(b => { wootOption(b); Object.assign(b.style, { padding: '0 8px' }); });
    [angleLabel, centreLabel].forEach(l => (l.style.display = 'none'));   // the group's own heading says Angle / Centre
    Object.assign(dirRow.style, { flexWrap: 'nowrap', gap: '8px', minHeight: '0' });
    angleGroup.box.append(dirRow);

    // Presets row: [Pick a preset ▾] [Save]  — styled like Wootility's Effects presets
    const W = wootilityPresetsMenu();
    const presetsGroup = wootGroup('Presets');
    const presetsRow = presetsGroup.box;
    let presetBtn, presetText;
    if (W.btn) {
      presetBtn = W.btn.cloneNode(true);
      ['id', 'aria-controls', 'aria-expanded', 'data-active'].forEach(a => presetBtn.removeAttribute(a));
      presetText = presetBtn.querySelector('p') || presetBtn;
    } else {
      presetBtn = button('Pick a preset ▾', { small: true });
      presetText = presetBtn;
    }
    // Grows to fit the preset name (280–520px); anything longer is cut with an ellipsis
    Object.assign(presetBtn.style, { flex: 'none', width: 'auto', minWidth: '280px', maxWidth: '520px' });
    Object.assign(presetText.style, { whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', minWidth: '0' });
    if (presetText.parentElement && presetText.parentElement !== presetBtn) presetText.parentElement.style.minWidth = '0';
    presetBtn.title = '';
    presetBtn.type = 'button';
    const savePresetBtn = button('Save', { small: true });
    savePresetBtn.title = 'Save the current gradient as a preset';
    const saveForm = el('div', { display: 'flex', alignItems: 'center', gap: '8px' });
    const nameInput = el('input', { ...fieldStyle, width: '180px', boxSizing: 'border-box' });
    nameInput.placeholder = 'Preset name';
    const saveOk = button('Save', { small: true }), saveCancel = button('Cancel', { small: true });
    [savePresetBtn, saveOk, saveCancel].forEach(wootOption);
    setActive(saveOk, true);                         // the confirming button is the selected (yellow) one
    saveForm.append(nameInput, saveOk, saveCancel);
    presetsRow.append(presetBtn, savePresetBtn, saveForm);

    targetRow.append(targetBox.wrap, presetsGroup.wrap);
    controlsRow.prepend(angleGroup.wrap);            // right-aligned: Angle, then Type
    targetBox.label.replaceWith(header);
    card.append(targetRow, status, barWrap, controlsRow);

    // ---- behaviour ----
    const posFromEvent = (e, ref) => { const r = ref.getBoundingClientRect(); return Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)); };

    let errorMsg = null;
    onLiveStatus = msg => { errorMsg = msg; renderStatus(); };
    // Only used to report problems (e.g. no light bar effect to write to).
    function renderStatus() {
      status.textContent = errorMsg ? '⚠ ' + errorMsg : '';
      show(status, !!errorMsg);
    }

    function setTarget(t) {
      if (t === target) return;
      if (t === 'lb' && G.lock) return;              // the light bar follows the keys while synced
      if (t === 'lb') closeOverlay();
      closePicker();
      target = t; selected = 0; errorMsg = null;
      update();
    }
    keysBtn.onclick = () => setTarget('keys');
    lockBtn.onclick = () => {
      closePicker();
      G.lock = !G.lock;
      if (G.lock) { target = 'keys'; selected = 0; closeOverlay(); }   // the next sync copies the keys gradient to the light bar
      update();
      if (!G.lock) rememberSnapshot();
    };
    lbBtn.onclick = () => setTarget('lb');

    // ---- Presets behaviour ----
    let presets = loadPresets();
    let saving = false;
    const presetSig = p => target === 'keys'
      ? JSON.stringify([p.stops, p.mode, p.angle, p.cx, p.cy])
      : JSON.stringify([p.stops]);
    const currentSig = () => presetSig(target === 'keys' ? G : { stops: G.lb.stops });
    function renderPresetLabel() {
      const match = presets.find(p => presetSig(p) === currentSig());
      presetText.textContent = match ? match.name : 'Pick a preset';
      presetBtn.title = match ? match.name : '';
      presetText.style.opacity = match ? '1' : '';
      show(presetBtn, !saving); show(savePresetBtn, !saving); show(saveForm, saving);
    }
    function applyPreset(p) {
      closePicker();
      const cfg = E();
      cfg.stops = p.stops.map(x => ({ ...x }));
      cfg.blend = 'oklab';
      if (target === 'keys') Object.assign(G, { mode: p.mode || 'linear', angle: p.angle ?? 0, cx: p.cx ?? 0.5, cy: p.cy ?? 0.5 });
      selected = 0;
      update();
    }
    function startSave() {
      saving = true;
      let n = presets.length + 1; while (presets.some(p => p.name === `Gradient ${n}`)) n++;
      nameInput.value = `Gradient ${n}`;
      renderPresetLabel();
      nameInput.focus(); nameInput.select();
    }
    function finishSave(ok) {
      const name = nameInput.value.trim();
      if (ok && name) {
        const cfg = E();
        const entry = { name, stops: cfg.stops.map(x => ({ ...x })), blend: cfg.blend,
          mode: target === 'keys' ? G.mode : 'linear', angle: target === 'keys' ? G.angle : 0,
          cx: target === 'keys' ? G.cx : 0.5, cy: target === 'keys' ? G.cy : 0.5 };
        const i = presets.findIndex(p => p.name === name);
        if (i >= 0) presets[i] = entry; else presets.push(entry);
        savePresets(presets);
      }
      saving = false;
      renderPresetLabel();
    }
    savePresetBtn.onclick = startSave;
    saveOk.onclick = () => finishSave(true);
    saveCancel.onclick = () => finishSave(false);
    nameInput.addEventListener('keydown', e => { if (e.key === 'Enter') finishSave(true); else if (e.key === 'Escape') { e.stopPropagation(); finishSave(false); } });

    // The dropdown list (floats over the page, like Wootility's menus)
    let menu = null;
    let renaming = null;                             // { cancel } while a preset name is being edited
    function closeMenu() {
      renaming = null;
      if (!menu) return;
      menu.remove(); menu = null;
      window.removeEventListener('pointerdown', outsideMenu, true);
      window.removeEventListener('keydown', menuKey, true);
      window.removeEventListener('scroll', scrollMenu, true);
    }
    const scrollMenu = e => { if (menu && !menu.contains(e.target)) closeMenu(); };   // scrolling the list itself is fine
    const outsideMenu = e => {
      if (!menu || menu.contains(e.target) || presetBtn.contains(e.target)) return;
      if (renaming) renaming.commit();               // clicking away keeps a rename
      closeMenu();
    };
    const menuKey = e => {
      if (e.key !== 'Escape') return;
      e.preventDefault(); e.stopPropagation();
      if (renaming) renaming.cancel(); else closeMenu();   // Esc first cancels a rename, then closes the menu
    };
    function openMenu() {
      closeMenu();
      presets = loadPresets();
      const r = presetBtn.getBoundingClientRect();
      menu = el('div', {
        position: 'fixed', zIndex: '10001', left: r.left + 'px', top: r.bottom + 6 + 'px', minWidth: r.width + 'px', width: 'max-content', maxWidth: '560px',
        maxHeight: Math.max(160, window.innerHeight - r.bottom - 20) + 'px', overflowY: 'auto', boxSizing: 'border-box',
      });
      menu.id = 'woot-mod-presets-menu';
      if (W.listClass) menu.className = W.listClass;
      else Object.assign(menu.style, { background: 'rgb(43,46,49)', borderRadius: '8px', padding: '8px 0', border: '1px solid rgba(182,196,210,0.16)', boxShadow: 'rgba(24,26,27,0.24) 0 8px 12px -2px' });
      Object.assign(menu.style, { visibility: 'visible', opacity: '1', transform: 'none' });
      if (!presets.length) {
        const empty = el('div', { padding: '12px 16px', fontSize: '13px', opacity: '0.6' }, 'No saved presets yet. Use Save to keep the current gradient.');
        menu.append(empty);
      }
      presets.forEach((p, idx) => {
        const item = el('div', { display: 'flex', alignItems: 'center', gap: '12px', cursor: 'pointer', width: '100%', boxSizing: 'border-box', textAlign: 'left' });
        if (W.itemClass) item.className = W.itemClass; else Object.assign(item.style, { padding: '12px 16px', color: 'rgb(232,235,237)' });
        item.setAttribute('role', 'menuitem');
        const sw = el('span', { width: '56px', height: '14px', borderRadius: '4px', flex: 'none', background: gradientCss(p.stops, 'oklab'), backgroundOrigin: 'border-box', border: '1px solid rgba(255,255,255,0.16)' });
        const name = el('span', { flex: '1', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }, p.name);
        const del = el('span', { flex: 'none', padding: '3px 6px', borderRadius: '6px', fontSize: '13px', lineHeight: '1', opacity: '0', transition: 'opacity .1s' }, '✕');
        del.title = 'Delete preset';
        // Rename: a pencil beside ✕ turns the name into a text field (Enter or click away saves, Esc cancels)
        const edit = el('span', { flex: 'none', display: 'flex', alignItems: 'center', padding: '3px 5px', borderRadius: '6px', opacity: '0', transition: 'opacity .1s' });
        edit.innerHTML = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" style="display:block"><path d="M16.38 3.62a1 1 0 0 1 3 3L7.37 18.64a2 2 0 0 1-.86.5l-2.87.84a.5.5 0 0 1-.62-.62l.84-2.87a2 2 0 0 1 .5-.85z"/></svg>';
        edit.title = 'Rename preset';
        // rename and delete sit together, tucked toward the right edge of the list
        const actions = el('span', { flex: 'none', display: 'flex', alignItems: 'center', gap: '0', marginLeft: 'auto', marginRight: '-10px' });
        actions.append(edit, del);
        item.append(sw, name, actions);
        item.onmouseenter = () => { item.style.background = 'rgba(182,196,210,0.12)'; edit.style.opacity = '0.7'; del.style.opacity = '0.7'; };
        item.onmouseleave = () => { item.style.background = ''; edit.style.opacity = '0'; if (!del.dataset.confirm) del.style.opacity = '0'; };
        edit.onmouseenter = () => { edit.style.opacity = '1'; };
        edit.onclick = e => {
          e.stopPropagation();
          if (renaming) renaming.cancel();
          const inp = el('input', { ...fieldStyle, flex: '1', minWidth: '0' });
          inp.value = p.name;
          inp.setAttribute('aria-label', 'Preset name');
          name.replaceWith(inp);
          edit.style.display = 'none'; del.style.display = 'none';
          const done = () => { renaming = null; openMenu(); renderPresetLabel(); };
          const commit = () => {
            if (!renaming || renaming.inp !== inp) return;
            const v = inp.value.trim();
            if (!v || v === p.name) return done();
            if (presets.some(q => q !== p && q.name === v)) {
              inp.style.borderColor = '#e53e3e';
              inp.title = 'Another preset already has this name';
              inp.focus();
              return;
            }
            p.name = v;
            savePresets(presets);
            done();
          };
          renaming = { inp, cancel: done, commit };
          inp.addEventListener('keydown', ev => { if (ev.key === 'Enter') { ev.preventDefault(); commit(); } });
          inp.addEventListener('input', () => { inp.style.borderColor = ''; inp.title = ''; });
          inp.addEventListener('blur', () => setTimeout(commit, 0));
          ['pointerdown', 'click'].forEach(t => inp.addEventListener(t, ev => ev.stopPropagation()));
          inp.focus(); inp.select();
        };
        del.onclick = e => {
          e.stopPropagation();
          if (!del.dataset.confirm) {                  // first click asks, second click deletes
            del.dataset.confirm = '1';
            del.textContent = 'Delete?';
            Object.assign(del.style, { opacity: '1', background: 'rgba(229,62,62,0.85)', color: '#fff' });
            return;
          }
          presets.splice(idx, 1); savePresets(presets);
          openMenu(); renderPresetLabel();
        };
        item.onclick = () => { if (renaming) return; closeMenu(); applyPreset(p); };
        menu.append(item);
      });
      document.body.append(menu);
      window.addEventListener('pointerdown', outsideMenu, true);
      window.addEventListener('keydown', menuKey, true);
      window.addEventListener('scroll', scrollMenu, true);
    }
    presetBtn.addEventListener('click', e => { e.preventDefault(); menu ? closeMenu() : openMenu(); });

    bar.addEventListener('pointerdown', e => {
      const pos = posFromEvent(e, bar);
      E().stops.push({ pos, color: rgbToHex(sampleGradient(E().stops, pos, E().blend)) });
      selected = E().stops.length - 1;
      update();
      handles.focus({ preventScroll: true });
    });

    // ---- Stop colour picker (a copy of Wootility's) ----
    // Opens below the stop on double-click, or from the swatch in the stop row.
    card.style.position = 'relative';
    let picker = null, pickerStop = -1;
    function onPick(hex, phase) {
      if (pickerStop < 0 || !E().stops[pickerStop]) return;
      if (phase === 'start') startGesture();
      E().stops[pickerStop].color = hex;
      selected = pickerStop;
      if (phase === 'move') requestUpdate(); else update();
      if (phase === 'end') endGesture();
    }
    function openPicker(i) {
      if (!picker) {
        try { picker = createStopPicker(onPick); } catch (e) { console.error('[woot-mod] colour picker', e); picker = null; }
        if (!picker) { onLiveStatus('Couldn\'t open the colour picker: Wootility\'s own picker looks different than expected.'); return; }
        picker.el.id = 'woot-mod-stop-picker';
        document.body.append(picker.el);          // float over the page so scroll areas can't clip it
      }
      pickerStop = i; selected = i;
      update();
      picker.show(E().stops[i].color, 0, 0);
      placePicker(i);
      window.addEventListener('pointerdown', outsidePicker, true);
      window.addEventListener('keydown', pickerKey, true);
      window.addEventListener('scroll', followStop, true);
      window.addEventListener('resize', followStop);
    }
    // Next to the stop (in window coordinates): below it, or above it if there's more room there.
    function placePicker(i) {
      if (!picker || !picker.open) return;
      // Below the stop's tag, or above the stop itself if there's more room there.
      const hb = tag.getBoundingClientRect();
      const h = handles.children[i], sb = h ? h.getBoundingClientRect() : bar.getBoundingClientRect();
      const top0 = Math.min(sb.top, bar.getBoundingClientRect().top);
      const w = picker.el.offsetWidth || 300, ph = picker.el.offsetHeight || 450;
      const roomBelow = window.innerHeight - hb.bottom, roomAbove = top0;
      let top = roomBelow >= ph + 16 || roomBelow >= roomAbove ? hb.bottom + 10 : top0 - ph - 10;
      top = Math.max(8, Math.min(window.innerHeight - ph - 8, top));
      const left = Math.max(8, Math.min(window.innerWidth - w - 8, hb.left + hb.width / 2 - w / 2));
      picker.el.style.left = left + 'px';
      picker.el.style.top = top + 'px';
    }
    const followStop = () => placePicker(pickerStop);
    function closePicker() {
      if (!picker || !picker.open) return;
      picker.hide(); pickerStop = -1;
      window.removeEventListener('pointerdown', outsidePicker, true);
      window.removeEventListener('keydown', pickerKey, true);
      window.removeEventListener('scroll', followStop, true);
      window.removeEventListener('resize', followStop);
      endGesture();
    }
    const outsidePicker = e => {
      if (picker && (picker.el.contains(e.target) || tag.contains(e.target) || handles.contains(e.target))) return;
      closePicker();
    };
    const pickerKey = e => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closePicker(); } };
    swatch.onclick = () => (picker && picker.open ? closePicker() : selected >= 0 && openPicker(selected));
    hexInput.addEventListener('change', () => {
      const v = hexInput.value.trim().replace(/^#?/, '#');
      if (selected >= 0 && /^#[0-9a-f]{6}$/i.test(v)) E().stops[selected].color = v.toLowerCase();
      update();
    });
    rgbTagInputs.forEach(inp => {
      inp.addEventListener('change', () => {
        if (selected < 0) return;
        const v = rgbTagInputs.map(i => Math.max(0, Math.min(255, Math.round(+i.value || 0))));
        E().stops[selected].color = rgbToHex({ red: v[0], green: v[1], blue: v[2] });
        update();
      });
      inp.addEventListener('keydown', e => { if (e.key === 'Enter') inp.blur(); });
    });
    posInput.addEventListener('change', () => { if (selected >= 0) E().stops[selected].pos = Math.min(1, Math.max(0, (+posInput.value || 0) / 100)); update(); });
    delBtn.onclick = () => { if (selected < 0 || E().stops.length <= 2) return; closePicker(); E().stops.splice(selected, 1); selected = Math.max(0, selected - 1); update(); };
    handles.addEventListener('keydown', e => {
      if (e.key !== 'Delete' && e.key !== 'Backspace') return;
      e.preventDefault(); e.stopPropagation();
      if (gest.id == null) delBtn.onclick();       // not mid-drag; at least two stops always remain
    });
    // ← / → nudge the selected stop by 1% (Shift: 10%). Holding a key is one undo step, written on key-up.
    const NUDGE_KEYS = { ArrowLeft: -1, ArrowRight: 1 };
    let nudging = false;
    handles.addEventListener('keydown', e => {
      const dir = NUDGE_KEYS[e.key];
      if (!dir || selected < 0) return;
      e.preventDefault(); e.stopPropagation();
      if (!nudging) { nudging = true; startGesture(); }
      const st = E().stops[selected];
      st.pos = WootCore.nudgePos(st.pos, dir, e.shiftKey);
      requestUpdate();
    });
    const endNudge = () => { if (nudging) { nudging = false; endGesture(); } };
    handles.addEventListener('keyup', e => { if (NUDGE_KEYS[e.key]) endNudge(); });
    handles.addEventListener('blur', endNudge);
    // Esc deselects the stop (hides its tag). If the colour picker is open, the first Esc closes that instead.
    const deselect = () => { if (gest.id != null) return; selected = -1; update(); handles.blur(); };
    [handles, tag].forEach(t => t.addEventListener('keydown', e => {
      if (e.key !== 'Escape' || selected < 0) return;
      e.preventDefault(); e.stopPropagation();
      if (document.activeElement && tag.contains(document.activeElement)) document.activeElement.blur();
      deselect();
    }));
    // Clicking anywhere outside the bar (or the stop's colour picker), or pressing Esc, dismisses the selected stop.
    const outsideStop = e => {
      if (selected < 0 || gest.id != null || !card.isConnected) return;
      if (barWrap.contains(e.target) || (e.target.closest && e.target.closest('#woot-mod-stop-picker'))) return;
      deselect();
    };
    const escStop = e => { if (e.key === 'Escape' && selected >= 0 && card.isConnected) deselect(); };
    window.addEventListener('pointerdown', outsideStop, true);
    window.addEventListener('keydown', escStop);
    cleanups.push(() => { window.removeEventListener('pointerdown', outsideStop, true); window.removeEventListener('keydown', escStop); });
    revBtn.onclick = () => { E().stops = WootCore.reverseStops(E().stops); update(); };
    evenBtn.onclick = () => { E().stops = WootCore.spaceEvenly(E().stops); update(); };
    linearBtn.onclick = () => { G.mode = 'linear'; update(); };
    radialBtn.onclick = () => { G.mode = 'radial'; update(); };
    angle.addEventListener('pointerdown', startGesture);
    angle.addEventListener('input', () => { G.angle = +angle.value; requestUpdate(); flashDirection(); });
    angleNum.addEventListener('change', () => {
      const v = Math.round(+angleNum.value);
      if (Number.isFinite(v)) { G.angle = WootCore.wrapAngle(v); flashDirection(); }   // 360 → 0, -10 → 350
      angleNum.value = G.angle;
      update();
    });
    angleNum.addEventListener('keydown', e => { if (e.key === 'Enter') angleNum.blur(); });
    rotateBtn.onclick = () => { G.angle = WootCore.nextRotation(G.angle); update(); flashDirection(); };
    angle.addEventListener('change', endGesture);
    const dialSet = e => {
      const r = dial.getBoundingClientRect();
      G.angle = WootCore.angleFromVector(e.clientX - (r.left + r.width / 2), e.clientY - (r.top + r.height / 2));
      needle.style.transform = `rotate(${G.angle}deg)`;
      requestUpdate(); flashDirection();
    };
    dial.addEventListener('pointerdown', e => {
      e.preventDefault();
      dial.setPointerCapture(e.pointerId);
      dial.style.cursor = 'grabbing';
      startGesture(); dialSet(e);
      const move = ev => dialSet(ev);
      const up = () => {
        dial.removeEventListener('pointermove', move); dial.removeEventListener('pointerup', up); dial.removeEventListener('pointercancel', up);
        dial.style.cursor = 'grab';
        endGesture();
      };
      dial.addEventListener('pointermove', move); dial.addEventListener('pointerup', up); dial.addEventListener('pointercancel', up);
    });
    onKbBtn.onclick = () => {
      if (overlay.el) return closeOverlay();
      if (openOverlay(requestUpdate, () => { setActive(onKbBtn, false); requestUpdate(); })) { setActive(onKbBtn, true); update(); }
    };

    // Called when Wootility's undo/redo brings back a state this editor wrote.
    function restoreSnapshot(snap) {
      gest.id = null;
      G = JSON.parse(snap.g);
      live.keys = keysSig(); live.lb = lbSig();      // already on the keyboard: nothing to write
      if (snap.t !== target) { target = snap.t; selected = 0; closePicker(); if (target === 'lb') closeOverlay(); }
      update();
    }

    // Stop handles
    let lastPress = { i: -1, t: 0, moved: false };
    function renderHandles() {
      handles.textContent = '';
      E().stops.forEach((s, i) => {
        const h = el('div', {
          position: 'absolute', left: `calc(${s.pos * 100}% - 8px)`, top: '0', width: '16px', height: '16px',
          borderRadius: '50%', background: s.color, cursor: 'grab', boxSizing: 'border-box',
          border: i === selected ? `3px solid ${ACCENT}` : '2px solid rgba(255,255,255,0.85)',
          boxShadow: '0 1px 3px rgba(0,0,0,0.6)',
        });
        h.title = 'Drag or use ← → to move • double-click to change its colour • Delete to remove';
        h.addEventListener('pointerdown', e => {
          e.stopPropagation();
          e.preventDefault();
          handles.focus({ preventScroll: true });
          // Double-click (two presses on the same stop, no drag in between) opens the colour picker.
          const now = Date.now();
          if (lastPress.i === i && now - lastPress.t < 350 && !lastPress.moved) {
            lastPress = { i: -1, t: 0, moved: false };
            openPicker(i);
            return;
          }
          lastPress = { i, t: now, moved: false };
          if (picker && picker.open && pickerStop !== i) closePicker();
          selected = i;
          startGesture();
          const x0 = e.clientX;
          // Track on window: update() re-renders the handles, so this element won't survive the drag.
          const move = ev => {
            if (Math.abs(ev.clientX - x0) < 3 && !lastPress.moved) return;   // ignore jitter so double-clicks still register
            lastPress.moved = true;
            E().stops[i].pos = posFromEvent(ev, handles);
            requestUpdate();
            if (picker && picker.open && pickerStop === i) placePicker(i);
          };
          const up = () => {
            window.removeEventListener('pointermove', move);
            window.removeEventListener('pointerup', up);
            window.removeEventListener('pointercancel', up);
            endGesture();
          };
          window.addEventListener('pointermove', move);
          window.addEventListener('pointerup', up);
          window.addEventListener('pointercancel', up);
          update();
        });
        handles.append(h);
      });
    }


    // Outline the light bar in Wootility's preview while it's being edited. Wootility draws an
    // image over the LED strip, so the outline goes on the positioned frame holding both,
    // raised above the neighbouring keys.
    function stripFrame(strip) {
      let h = strip;
      while (h && h !== document.body && !h.querySelector('img')) h = h.parentElement;
      if (!h || h === document.body) h = strip;
      let f = h;
      while (f && f !== document.body && getComputedStyle(f).position === 'static') f = f.parentElement;
      return f && f !== document.body ? f : h;
    }
    function renderStripHighlight() {
      const strip = lightbarStrip();
      const frame = strip && stripFrame(strip);
      document.querySelectorAll('[data-woot-mod-strip]').forEach(s => {
        if (s !== frame || target !== 'lb') { s.style.outline = ''; s.style.outlineOffset = ''; s.style.zIndex = ''; }
      });
      if (!frame) return;
      if (!frame.dataset.wootModStrip) {
        frame.dataset.wootModStrip = '1';
        frame.style.cursor = 'pointer';
        frame.title = 'Edit the Light Indicator gradient';
        frame.addEventListener('click', () => { if (alive && ui && !G.lock) ui.setTarget('lb'); });
      }
      if (target === 'lb') {
        Object.assign(frame.style, { outline: `2px solid ${ACCENT}`, outlineOffset: '4px', borderRadius: '4px', zIndex: '5' });
      }
    }

    function update() {
      const cfg = E();
      if (selected >= cfg.stops.length) selected = cfg.stops.length - 1;
      if (selected < -1) selected = -1;              // -1 = no stop selected
      const isKeys = target === 'keys';

      // Target controls
      setActive(keysBtn, isKeys); setActive(lbBtn, !isKeys);
      setActive(lockBtn, !!G.lock);
      setDisabled(lbBtn, !!G.lock);
      if (lockBtn.dataset.locked !== String(!!G.lock)) { lockBtn.innerHTML = lockIcon(!!G.lock); lockBtn.dataset.locked = String(!!G.lock); }
      lockBtn.title = G.lock ? 'Light Indicator is synced to the key gradient. Click to unsync and edit it separately.' : 'Sync the Light Indicator with the key gradient';
      lockBtn.setAttribute('aria-label', lockBtn.title);
      lockBtn.setAttribute('aria-pressed', String(!!G.lock));
      lbBtn.title = G.lock ? 'The Light Indicator is synced to the key gradient. Unsync it to edit it separately.' : 'Edit the Light Indicator gradient (you can also click the light bar on the keyboard above)';
      renderStripHighlight();

      // Gradient bar
      const s = [...cfg.stops].sort((a, b) => a.pos - b.pos);
      const list = s.map(st => `${st.color} ${(st.pos * 100).toFixed(1)}%`).join(', ');
      bar.style.background = (cfg.blend === 'oklab' && CSS.supports('background', 'linear-gradient(in oklab, red, blue)'))
        ? `linear-gradient(in oklab 90deg, ${list})` : `linear-gradient(90deg, ${list})`;
      bar.style.backgroundOrigin = 'border-box';   // span the whole bar, so the gradient doesn't repeat under the border

      // Selected stop
      const cur = cfg.stops[selected];
      show(tag, !!cur);
      if (cur) swatch.style.background = cur.color;
      if (picker && picker.open) {
        if (!E().stops[pickerStop]) closePicker();
        else picker.sync(E().stops[pickerStop].color);   // follow undo / typed hex codes
      }
      if (cur && document.activeElement !== hexInput) hexInput.value = cur.color;
      const hexMode = colourMode.get() === 'HEX';
      show(hexInput, hexMode); show(rgbBox, !hexMode);
      if (cur) {
        const c = hexToRgb(cur.color);
        [c.red, c.green, c.blue].forEach((v, i) => { if (document.activeElement !== rgbTagInputs[i]) rgbTagInputs[i].value = v; });
      }
      if (cur && document.activeElement !== posInput) posInput.value = Math.round(cur.pos * 100);
      setDisabled(delBtn, cfg.stops.length <= 2);

      // Keys-only controls
      show(controlsRow, isKeys);                     // Angle and Type only apply to the keys
      show(typeGroup.wrap, isKeys);
      setActive(linearBtn, G.mode === 'linear'); setActive(radialBtn, G.mode === 'radial');
      // Light bar view keeps the row for Reverse only (it has no angle or centre)
      show(angleGroup.wrap, isKeys);
      const lin = G.mode === 'linear';
      [dial, angle, angleBox, rotateBtn].forEach(e => show(e, isKeys && lin));
      angleGroup.label.textContent = lin ? 'Angle' : 'Centre';
      needle.style.transform = `rotate(${G.angle}deg)`;
      show(centreVal, isKeys && !lin);
      angle.value = G.angle;
      if (document.activeElement !== angleNum) angleNum.value = G.angle;
      if (document.activeElement !== cxInput) cxInput.value = Math.round(G.cx * 100);
      if (document.activeElement !== cyInput) cyInput.value = Math.round(G.cy * 100);
      const icon = lin ? 'pen' : 'cross';
      if (onKbBtn.dataset.icon !== icon) { onKbBtn.innerHTML = lin ? penIcon : crossIcon; onKbBtn.dataset.icon = icon; }
      onKbBtn.title = overlay.el ? 'Click again or press Esc to finish'
        : lin ? 'Draw on keyboard: drag across the keys to set the direction' : 'Place centre on keyboard: click the keys to set the centre';
      onKbBtn.setAttribute('aria-label', onKbBtn.title);

      renderHandles();
      placeTag();
      renderPresetLabel();
      if (gest.id == null) persist();               // saved once when the drag ends
      syncLive();
      renderStatus();
    }

    let frame = 0;
    requestUpdate = () => { if (!frame) frame = requestAnimationFrame(() => { frame = 0; update(); }); };
    flushUpdate = () => { if (frame) { cancelAnimationFrame(frame); frame = 0; update(); } };

    rememberSnapshot();                              // the state we started from
    colourMode.onChange = () => update();            // switching RGB / HEX in the picker switches the tag too
    ui = { card, update, setTarget, closePicker: () => { closePicker(); closeMenu(); }, restoreSnapshot };
    return card;
  }

  function ensureGradientCard() {
    // Anchor on the "Colours" card of the RGB Settings page.
    const heading = [...document.querySelectorAll('h1,h2,h3,h4,h5,h6,p,div,span')]
      .find(e => e.childElementCount === 0 && /^colou?rs$/i.test(e.textContent.trim()));
    if (!heading) { closeOverlay(); ui && ui.closePicker(); return; }
    let card = heading.parentElement;
    while (card && card !== document.body && getComputedStyle(card).backgroundColor.match(/rgba?\([^)]*,\s*0\)$|transparent/)) card = card.parentElement;
    if (!card || card === document.body) return;
    // The row holding both the Colours and Effects cards.
    let row = card.parentElement;
    while (row && row !== document.body && !/Effects/.test(row.textContent || '')) row = row.parentElement;
    if (!row || row === document.body) return;
    // Make sure we're on the RGB Settings page (its heading lives a few levels up).
    let scope = row, onRgbPage = false;
    for (let i = 0; i < 6 && scope; i++, scope = scope.parentElement)
      if (/RGB Settings/.test(scope.textContent || '')) { onRgbPage = true; break; }
    if (!onRgbPage) { closeOverlay(); ui && ui.closePicker(); return; }

    const existing = document.getElementById(CARD_ID);
    if (existing && layoutOk(row, existing)) return;
    const node = existing || (ui && ui.card) || buildCard(card, heading);
    placeCard(row, card, node);
    if (!existing) requestAnimationFrame(() => ui.update());
  }

  // Put the card above Wootility's Colours / Effects row, at full width.
  function layoutOk(row, node) { return node.nextElementSibling === row; }
  function placeCard(row, coloursCard, node) {
    Object.assign(node.style, { marginTop: '0', marginBottom: '16px', gridColumn: '', gridRow: '' });
    row.insertAdjacentElement('beforebegin', node);
  }
  const GRID_MARK = 'wootModGrid';   // used by earlier versions' 2-column layout; undone below if present
  function undoGrid() {
    document.querySelectorAll('[data-woot-mod-grid]').forEach(row => {
      ['display', 'gridTemplateColumns', 'columnGap', 'rowGap', 'alignItems'].forEach(k => (row.style[k] = ''));
      [...row.children].forEach(c => { c.style.gridColumn = ''; c.style.gridRow = ''; });
      delete row.dataset[GRID_MARK]; delete row.dataset.wootModColW;
    });
  }

  // Keep the card in sync with layer switches and light bar changes made elsewhere.
  let lastSig = null;
  const poll = setInterval(() => {
    if (!ui || !document.getElementById(CARD_ID)) return;
    const prof = currentProfile();
    const sig = activeLayer() + '|' + (prof ? prof.lightbar?.layers?.map(l => l.uid).join(',') : '') + '|' + !!lightbarStrip();
    if (sig !== lastSig) { lastSig = sig; ui.update(); }
  }, 600);

  // =====================================================================
  // Boot: re-inject UI whenever React re-renders
  // =====================================================================

  let alive = true;
  let pending = false;
  // Follow Wootility's undo/redo: when the profile state changes to one this editor wrote, restore
  // the gradient settings that produced it.
  let unsubscribe = null, lastPresent = null;
  function onStoreChange() {
    const p = currentProfile();
    if (!p || p === lastPresent) return;
    const prev = lastPresent;
    lastPresent = p;
    const pair = pairs.get(p);
    if (pair) {
      // Landed halfway through a locked edit: take the second step too.
      const type = prev === pair.after ? 'PROFILE_UNDO' : prev === pair.before ? 'PROFILE_REDO' : null;
      if (type) { setTimeout(() => getStore().dispatch({ type }), 0); return; }
    }
    const snap = snaps.get(p);
    if (snap && snap.g !== JSON.stringify(G) && ui) ui.restoreSnapshot(snap);
  }
  // If Wootility's state no longer looks the way the mod expects, take the mod's UI off the page and say
  // so, rather than write half-understood data into the profile.
  const NOTICE_ID = 'woot-mod-notice';
  let paused = false;
  function pauseMod(problems) {
    if (!paused) {
      paused = true;
      console.warn('[woot-mod] paused: Wootility has changed.', problems);
      closeOverlay();
      try { ui && ui.closePicker(); } catch {}
      document.getElementById(CARD_ID)?.remove();
    }
    const sig = problems.join('|');
    try { if (sessionStorage.getItem('wootMod.noticeDismissed') === sig) return; } catch {}
    if (document.getElementById(NOTICE_ID)) return;
    const box = el('div', { position: 'fixed', left: '16px', bottom: '16px', zIndex: '99999', maxWidth: '440px',
      background: 'rgb(43,46,49)', border: '1px solid #FFBC00', borderRadius: '8px', padding: '12px 36px 12px 14px',
      color: 'rgb(204,209,214)', fontSize: '13px', lineHeight: '1.45', textAlign: 'left', boxShadow: '0 8px 24px rgba(0,0,0,0.45)' });
    box.id = NOTICE_ID;
    const title = el('div', { fontWeight: '700', color: '#FFD45C', marginBottom: '4px' }, 'Gradient Tools paused');
    const body = el('div', {}, 'Wootility seems to have changed, so the mod has switched itself off rather than risk writing bad data to your profile.');
    const list = el('ul', { margin: '6px 0 6px 18px', padding: '0', listStyle: 'disc', color: 'rgb(166,173,181)', fontSize: '12px' });
    problems.forEach(t => list.append(el('li', {}, t)));
    const foot = el('div', { fontSize: '12px', color: 'rgb(166,173,181)' }, 'Run wootMod.selfCheck() in the console for details.');
    const x = el('button', { position: 'absolute', top: '6px', right: '8px', background: 'none', border: 'none',
      color: 'rgb(166,173,181)', fontSize: '16px', cursor: 'pointer', lineHeight: '1' }, '✕');
    x.title = 'Dismiss'; x.setAttribute('aria-label', 'Dismiss');
    x.onclick = () => { try { sessionStorage.setItem('wootMod.noticeDismissed', sig); } catch {} box.remove(); };
    box.append(title, body, list, foot, x);
    document.body.append(box);
  }
  function resumeMod() {
    if (!paused) return;
    paused = false;
    document.getElementById(NOTICE_ID)?.remove();
  }

  const tick = () => {
    pending = false;
    const problems = selfCheck();
    if (problems === null) return;
    if (problems.length) { pauseMod(problems); return; }
    resumeMod();
    if (!getStore()) return;
    if (!unsubscribe) { lastPresent = currentProfile(); unsubscribe = getStore().subscribe(onStoreChange); }
    try { ensureGradientCard(); } catch (e) { console.error('[woot-mod] gradient', e); }
  };
  const observer = new MutationObserver(() => { if (!pending) { pending = true; requestAnimationFrame(tick); } });
  observer.observe(document.body, { childList: true, subtree: true });
  tick();

  window.__wootModTeardown = () => {
    cleanups.forEach(f => { try { f(); } catch {} });
    alive = false;
    unsubscribe && unsubscribe();
    observer.disconnect();
    clearInterval(poll);
    closeOverlay();
    try { ui && ui.closePicker(); } catch {}
    document.getElementById('woot-mod-stop-picker')?.remove();
    document.getElementById('woot-mod-presets-menu')?.remove();
    clearPaint();
    hideDirectionFlash();
    document.querySelectorAll('[data-woot-mod-strip]').forEach(s => { s.style.outline = ''; s.style.outlineOffset = ''; s.style.zIndex = ''; s.style.cursor = ''; s.removeAttribute('title'); delete s.dataset.wootModStrip; });
    document.getElementById(CARD_ID)?.remove();
    undoGrid();
    document.getElementById('woot-mod-style')?.remove();
    document.getElementById(NOTICE_ID)?.remove();
  };

  // Handy for the console.
  window.wootMod = {
    getStore, currentProfile, selfCheck, keyboardContext, keyGeometry, lightbarGeometry, lightbarTargets,
    applyToKeys, applyToLightbar,
    gradient: () => G, target: () => target,
    refresh: () => ui && ui.update(),
    setTarget: t => ui && ui.setTarget(t),
  };
  LOG('loaded');
})();
