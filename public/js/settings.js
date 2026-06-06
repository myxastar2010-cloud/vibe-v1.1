/* Настройки: имя, аватар (градиент или фото), устройства, тема. */
import { state, AVATARS, THEMES, applyAvatar, isPhoto } from './state.js';
import { $, el, openModal, closeModal, toast } from './ui.js';

const LS = {
  get(k, d) { try { const v = localStorage.getItem(k); return v === null ? d : v; } catch { return d; } },
  set(k, v) { try { localStorage.setItem(k, v); } catch {} },
};

export function loadPrefs() {
  document.documentElement.setAttribute('data-theme', LS.get('theme', 'aurora'));
  state.self.name = LS.get('name', '');
  state.self.avatar = LS.get('avatar', '0');
}

export function initSettings() {
  $('#btn-settings').addEventListener('click', openSettings);
  document.querySelectorAll('[data-close-modal]').forEach((b) => b.addEventListener('click', () => closeModal('settings-modal')));
  $('#settings-modal').addEventListener('click', (e) => { if (e.target.id === 'settings-modal') closeModal('settings-modal'); });

  buildAvatars($('#set-avatars'), (idx) => setAvatar(String(idx)));
  buildThemes();

  $('#set-name').addEventListener('input', (e) => {
    const v = e.target.value.trim().slice(0, 24);
    state.self.name = v; LS.set('name', v);
    if (state.socket) state.socket.emit('profile:update', { name: v });
  });
  $('#set-mic').addEventListener('change', (e) => LS.set('micId', e.target.value));
  $('#set-cam').addEventListener('change', (e) => LS.set('camId', e.target.value));

  // Загрузка фото
  $('#btn-upload-photo').addEventListener('click', () => $('#photo-input').click());
  $('#photo-input').addEventListener('change', onPhotoChosen);
  $('#btn-remove-photo').addEventListener('click', () => setAvatar('0'));
}

function setAvatar(avatar) {
  state.self.avatar = avatar;
  LS.set('avatar', avatar);
  if (state.socket) state.socket.emit('profile:update', { avatar });
  refreshAvatarUI();
}

function refreshAvatarUI() {
  // подсветка пресета (если градиент)
  const presets = $('#set-avatars');
  if (presets) selectAvatar(presets, isPhoto(state.self.avatar) ? -1 : (parseInt(state.self.avatar, 10) || 0));
  const lobby = $('#avatar-presets');
  if (lobby) selectAvatar(lobby, isPhoto(state.self.avatar) ? -1 : (parseInt(state.self.avatar, 10) || 0));
  const prev = $('#set-photo-preview');
  if (prev) applyAvatar(prev, state.self.avatar);
  const rm = $('#btn-remove-photo');
  if (rm) rm.hidden = !isPhoto(state.self.avatar);
}

function onPhotoChosen(e) {
  const file = e.target.files && e.target.files[0];
  e.target.value = '';
  if (!file) return;
  if (!file.type.startsWith('image/')) { toast('Это не изображение', 'bad'); return; }
  const reader = new FileReader();
  reader.onload = () => resizeToDataUrl(reader.result, 160, (dataUrl) => {
    if (dataUrl.length > 280000) { toast('Фото слишком большое, попробуйте другое', 'bad'); return; }
    setAvatar(dataUrl);
    toast('Аватар обновлён', 'good');
  });
  reader.readAsDataURL(file);
}

// Обрезает по центру в квадрат и сжимает до size×size (JPEG).
function resizeToDataUrl(src, size, cb) {
  const img = new Image();
  img.onload = () => {
    const canvas = document.createElement('canvas');
    canvas.width = size; canvas.height = size;
    const ctx = canvas.getContext('2d');
    const side = Math.min(img.width, img.height);
    const sx = (img.width - side) / 2, sy = (img.height - side) / 2;
    ctx.drawImage(img, sx, sy, side, side, 0, 0, size, size);
    cb(canvas.toDataURL('image/jpeg', 0.78));
  };
  img.onerror = () => toast('Не удалось прочитать фото', 'bad');
  img.src = src;
}

function openSettings() {
  $('#set-name').value = state.self.name;
  refreshAvatarUI();
  selectTheme(document.documentElement.getAttribute('data-theme'));
  populateDevices();
  openModal('settings-modal');
}

export function buildAvatars(container, onPick) {
  container.innerHTML = '';
  AVATARS.forEach((grad, i) => {
    const chip = el('div', 'avatar-chip');
    chip.style.background = grad;
    chip.dataset.idx = i;
    chip.addEventListener('click', () => onPick(i));
    container.appendChild(chip);
  });
}
export function selectAvatar(container, idx) {
  [...container.children].forEach((c) => c.classList.toggle('selected', +c.dataset.idx === idx));
}

function buildThemes() {
  const picker = $('#theme-picker');
  picker.innerHTML = '';
  THEMES.forEach((t) => {
    const sw = el('div', 'theme-swatch', `<span>${t.name}</span>`);
    sw.style.background = t.sw;
    sw.dataset.id = t.id;
    sw.addEventListener('click', () => { document.documentElement.setAttribute('data-theme', t.id); LS.set('theme', t.id); selectTheme(t.id); });
    picker.appendChild(sw);
  });
}
function selectTheme(id) {
  const p = $('#theme-picker');
  if (p) [...p.children].forEach((c) => c.classList.toggle('selected', c.dataset.id === id));
}

async function populateDevices() {
  try {
    const devices = await navigator.mediaDevices.enumerateDevices();
    fill($('#set-mic'), devices.filter((d) => d.kind === 'audioinput'), LS.get('micId', ''), 'Микрофон');
    fill($('#set-cam'), devices.filter((d) => d.kind === 'videoinput'), LS.get('camId', ''), 'Камера');
  } catch {}
}
function fill(sel, devices, current, label) {
  sel.innerHTML = '';
  if (!devices.length) { sel.appendChild(el('option', '', 'Доступ появится после разрешения')); return; }
  devices.forEach((d, i) => {
    const o = el('option', '', d.label || `${label} ${i + 1}`);
    o.value = d.deviceId;
    if (d.deviceId === current) o.selected = true;
    sel.appendChild(o);
  });
}
