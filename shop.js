// The cedis shop: cedis you pick up are kept between runs and buy outfits and paraglider colours.
// Everything is saved in this browser (localStorage); patterns are drawn in code.
import * as THREE from 'three';

const load = (k, d) => { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch (e) { return d; } };
const save = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { /* private mode: just don't keep it */ } };

let cedis = load('zongo_cedis', 0);
if (!Number.isFinite(cedis) || cedis < 0) cedis = 0;
cedis = Math.floor(cedis);
const storedOwned = load('zongo_owned', ['plain', 'kente-wing']);
const owned = new Set(Array.isArray(storedOwned) ? storedOwned : ['plain', 'kente-wing']);
const storedWorn = load('zongo_worn', { outfit: 'plain', wing: 'kente-wing' });
const worn = storedWorn && typeof storedWorn === 'object'
  ? { outfit: typeof storedWorn.outfit === 'string' ? storedWorn.outfit : 'plain',
      wing: typeof storedWorn.wing === 'string' ? storedWorn.wing : 'kente-wing' }
  : { outfit: 'plain', wing: 'kente-wing' };

function pattern(draw, repeat = 2) {
  const c = document.createElement('canvas'); c.width = c.height = 128;
  draw(c.getContext('2d'));
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace; t.wrapS = t.wrapT = THREE.RepeatWrapping; t.repeat.set(repeat, repeat);
  return t;
}
const bands = (x, cols, w, vertical) => cols.forEach((col, i) => { x.fillStyle = col; vertical ? x.fillRect(i * w, 0, w, 128) : x.fillRect(0, i * w, 128, w); });

export const ITEMS = [
  { id: 'plain', kind: 'outfit', name: 'Plain shirt', price: 0 },
  { id: 'kente', kind: 'outfit', name: 'Kente shirt', price: 150, tex: () => pattern((x) => {     // woven blocks of gold, green, red and black
    bands(x, ['#f2c230', '#1f7a3a', '#f2c230', '#c0392b'], 32, false);
    for (let r = 0; r < 4; r++) for (let k = 0; k < 8; k++) if ((r + k) % 2) { x.fillStyle = ['#111', '#1f7a3a', '#c0392b', '#111'][r]; x.fillRect(k * 16, r * 32 + 8, 16, 16); }
  }) },
  { id: 'jersey', kind: 'outfit', name: 'Football jersey', price: 250, tex: () => pattern((x) => {  // green with a red and gold band
    x.fillStyle = '#1f8a3a'; x.fillRect(0, 0, 128, 128);
    bands(x, ['#c0392b', '#f2c230'], 10, false);
  }, 1) },
  { id: 'fugu', kind: 'outfit', name: 'Fugu smock', price: 400, tex: () => pattern((x) => {         // narrow woven stripes, northern style
    x.fillStyle = '#efe6d2'; x.fillRect(0, 0, 128, 128);
    for (let i = 0; i < 16; i++) { x.fillStyle = ['#1c2f6b', '#efe6d2', '#111', '#efe6d2'][i % 4]; x.fillRect(i * 8, 0, i % 2 ? 8 : 4, 128); }
  }, 3) },
  { id: 'kente-wing', kind: 'wing', name: 'Kente paraglider', price: 0, cols: ['#f2c230', '#1f7a3a', '#c0392b', '#f2c230', '#111111', '#1f7a3a', '#f2c230', '#c0392b'] },
  { id: 'sunset-wing', kind: 'wing', name: 'Sunset paraglider', price: 120, cols: ['#ffb703', '#fb8500', '#e63946', '#9d0208', '#e63946', '#fb8500', '#ffb703', '#fb8500'] },
  { id: 'ocean-wing', kind: 'wing', name: 'Ocean paraglider', price: 120, cols: ['#023e8a', '#0077b6', '#00b4d8', '#90e0ef', '#00b4d8', '#0077b6', '#023e8a', '#ffffff'] }
];
const item = (id) => ITEMS.find((i) => i.id === id);
const cache = {};
export function outfitTexture() {                       // null for the plain shirt
  const it = item(worn.outfit);
  return it && it.tex ? (cache[it.id] ||= it.tex()) : null;
}
export function wingColours() { return (item(worn.wing) || item('kente-wing')).cols; }

export const getCedis = () => cedis;
export function addCedis(n) { cedis += n; save('zongo_cedis', cedis); }

// the shop panel; onChange runs after anything is bought or put on
export function openShop(onChange) {
  if (document.getElementById('shop-panel')) return;
  const panel = document.createElement('div');
  panel.id = 'shop-panel';                         // main.js ignores the game's keys while this is open
  panel.style.cssText = 'position:fixed;inset:0;z-index:60;display:flex;align-items:center;justify-content:center;background:rgba(8,12,18,.78);font-family:system-ui,sans-serif;color:#fff;';
  panel.addEventListener('click', (e) => { e.stopPropagation(); if (e.target === panel) close(); });
  panel.addEventListener('touchend', (e) => e.stopPropagation());
  const close = () => { panel.remove(); window.removeEventListener('keydown', onKey, true); };
  const onKey = (e) => { if (e.key === 'Escape') close(); };
  window.addEventListener('keydown', onKey, true);
  const render = () => {
    const row = (it) => {
      const on = (it.kind === 'outfit' ? worn.outfit : worn.wing) === it.id, have = owned.has(it.id);
      const label = on ? 'Wearing' : have ? 'Wear' : `Buy ₵${it.price}`;
      const dis = on || (!have && cedis < it.price);
      return `<div style="display:flex;align-items:center;justify-content:space-between;gap:16px;padding:8px 0;border-bottom:1px solid rgba(255,255,255,.12)">
        <span>${it.name}</span>
        <button data-id="${it.id}" ${dis ? 'disabled' : ''} style="min-width:110px;font-weight:700;padding:8px 12px;border-radius:10px;border:none;cursor:${dis ? 'default' : 'pointer'};background:${on ? '#2a9d8f' : have ? '#3a86ff' : '#ffd166'};color:${have || on ? '#fff' : '#1b1b1b'};opacity:${dis && !on ? 0.45 : 1}">${label}</button></div>`;
    };
    panel.innerHTML = `<div role="dialog" aria-label="Shop" style="background:#1b2430;border-radius:16px;padding:22px 26px;width:min(420px,92vw);max-height:86vh;overflow:auto;box-shadow:0 10px 30px rgba(0,0,0,.5)">
      <div style="display:flex;justify-content:space-between;align-items:center"><b style="font-size:24px">Shop</b><span style="font-size:20px;font-weight:800;color:#ffd166">₵ ${cedis}</span></div>
      <div style="margin:14px 0 4px;opacity:.7;font-size:13px">OUTFITS</div>${ITEMS.filter((i) => i.kind === 'outfit').map(row).join('')}
      <div style="margin:16px 0 4px;opacity:.7;font-size:13px">PARAGLIDER</div>${ITEMS.filter((i) => i.kind === 'wing').map(row).join('')}
      <button id="shop-close" style="margin-top:18px;width:100%;font-size:16px;font-weight:700;padding:10px;border-radius:12px;border:2px solid rgba(255,255,255,.5);background:transparent;color:#fff;cursor:pointer">Done</button></div>`;
    panel.querySelector('#shop-close').onclick = close;
    panel.querySelectorAll('button[data-id]').forEach((b) => (b.onclick = () => {
      const it = item(b.dataset.id);
      if (!owned.has(it.id)) {
        if (cedis < it.price) return;
        cedis -= it.price; owned.add(it.id);
        save('zongo_cedis', cedis); save('zongo_owned', [...owned]);
      }
      if (it.kind === 'outfit') worn.outfit = it.id; else worn.wing = it.id;
      save('zongo_worn', worn);
      onChange && onChange();
      render();
    }));
  };
  render();
  document.body.appendChild(panel);
  panel.querySelector('#shop-close').focus();
}
