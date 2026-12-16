// The start menu's first working part: it loads before main.js and three.js, so Settings opens while the game downloads.
import { unlock, sfx, soundSettings, setMusic, setSfx } from './sound.js';

// settings: music and sound effects, each on or off, remembered in this browser
export function openSettings() {
  if (document.getElementById('settings-panel')) return;
  const st = soundSettings();
  const panel = document.createElement('div');
  panel.id = 'settings-panel';
  panel.style.cssText = 'position:fixed;inset:0;z-index:60;display:flex;align-items:center;justify-content:center;background:rgba(8,12,18,.78);font-family:system-ui,sans-serif;color:#fff;';
  const row = (id, label, hint, on) => `<label style="display:flex;align-items:center;justify-content:space-between;gap:16px;padding:12px 0;border-bottom:1px solid rgba(255,255,255,.12);cursor:pointer">
      <span><b>${label}</b><br><span style="font-size:13px;opacity:.7">${hint}</span></span>
      <input id="${id}" type="checkbox" ${on ? 'checked' : ''} style="width:22px;height:22px;accent-color:#ffd166;cursor:pointer"></label>`;
  panel.innerHTML = `<div role="dialog" aria-label="Settings" style="background:#1b2430;border-radius:16px;padding:22px 26px;width:min(380px,92vw);box-shadow:0 10px 30px rgba(0,0,0,.5)">
    <b style="font-size:24px">Settings</b>
    ${row('set-music', 'Music', 'The drum beat while you run', st.music)}
    ${row('set-sfx', 'Sound effects', 'Coins, jumps, crashes, and the street voices', st.sfx)}
    <button id="settings-close" style="margin-top:18px;width:100%;font-size:16px;font-weight:700;padding:10px;border-radius:12px;border:2px solid rgba(255,255,255,.5);background:transparent;color:#fff;cursor:pointer">Done</button></div>`;
  const close = () => { panel.remove(); window.removeEventListener('keydown', onKey, true); };
  const onKey = (e) => { if (e.key === 'Escape') { e.stopImmediatePropagation(); close(); } };
  window.addEventListener('keydown', onKey, true);
  panel.addEventListener('click', (e) => { e.stopPropagation(); if (e.target === panel) close(); });
  panel.addEventListener('touchend', (e) => e.stopPropagation());
  document.body.appendChild(panel);
  panel.querySelector('#set-music').onchange = (e) => setMusic(e.target.checked);
  panel.querySelector('#set-sfx').onchange = (e) => { setSfx(e.target.checked); if (e.target.checked) { unlock(); sfx.coin(); } };   // a blip so you hear it's back
  panel.querySelector('#settings-close').onclick = close;
  panel.querySelector('#set-music').focus();
}
document.getElementById('btn-settings').addEventListener('click', (e) => { e.stopPropagation(); openSettings(); });
