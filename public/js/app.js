/* Точка входа: лобби, сокет, участники, камеры, медиа, меню. */
import { state, applyAvatar, isPhoto, initial, isHost, isAdmin, amHost, amAdmin } from './state.js';
import { $, $all, el, escapeHtml, toast, showScreen, copy } from './ui.js';
import { loadPrefs, initSettings, buildAvatars, selectAvatar } from './settings.js';
import { initChat, renderAllMessages, addMessage, editMessage, deleteMessage, updateReactions } from './chat.js';
import { initPlayer, applyVideoSet, applyRemoteState, isFullscreen } from './player.js';
import * as rtc from './webrtc.js';
import { BACKEND_URL } from './config.js';

const speaking = new Set();
let rafPending = false;

init();

function init() {
  loadPrefs();
  initSettings();
  initChat();
  initPlayer();
  setupLobby();
  setupRoomControls();
  rtc.setRemoteChangeHandler(scheduleRender);
}

/* ====================== ЛОББИ ====================== */
function setupLobby() {
  const nameInput = $('#input-name');
  nameInput.value = state.self.name || '';

  buildAvatars($('#avatar-presets'), (idx) => {
    state.self.avatar = String(idx);
    try { localStorage.setItem('avatar', state.self.avatar); } catch {}
    selectAvatar($('#avatar-presets'), idx);
  });
  selectAvatar($('#avatar-presets'), isPhoto(state.self.avatar) ? -1 : (parseInt(state.self.avatar, 10) || 0));

  const preCode = new URLSearchParams(location.search).get('room');
  if (preCode) $('#input-code').value = preCode.toUpperCase();

  $('#btn-create').addEventListener('click', () => act('create'));
  $('#btn-join').addEventListener('click', () => act('join'));
  $('#input-code').addEventListener('keydown', (e) => { if (e.key === 'Enter') act('join'); });
  nameInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') act(preCode ? 'join' : 'create'); });
}

function validName() {
  const name = $('#input-name').value.trim();
  if (!name) { showLobbyError('Введите имя'); $('#input-name').focus(); return null; }
  state.self.name = name;
  try { localStorage.setItem('name', name); } catch {}
  return name;
}
function showLobbyError(msg) { $('#lobby-error').textContent = msg || ''; }
function backendError() {
  showLobbyError(BACKEND_URL
    ? `Не удаётся подключиться к серверу (${BACKEND_URL}). Проверьте, что бэкенд запущен.`
    : 'Нет сервера: это только интерфейс. Запустите бэкенд (см. GITHUB-RENDER.md) и впишите его адрес в public/js/config.js → BACKEND_URL.');
}

function act(kind) {
  const name = validName();
  if (!name) return;
  if (kind === 'join') {
    const code = $('#input-code').value.trim().toUpperCase();
    if (!code) { showLobbyError('Введите код комнаты'); return; }
    connect(() => state.socket.emit('room:join', { code, name, avatar: state.self.avatar }, onJoinAck));
  } else {
    connect(() => state.socket.emit('room:create', { name, avatar: state.self.avatar }, onJoinAck));
  }
}

/* ====================== СОКЕТ ====================== */
let connecting = false;
function connect(then) {
  if (state.socket && state.socket.connected) { then(); return; }
  if (connecting) return;
  if (state.socket && !state.socket.connected) { try { state.socket.close(); } catch {} state.socket = null; }
  if (typeof io === 'undefined') { showLobbyError('Не загрузилась библиотека Socket.IO.'); return; }
  connecting = true;
  showLobbyError('Подключение к серверу…');

  const opts = { transports: ['websocket', 'polling'], timeout: 9000, reconnection: false };
  const s = BACKEND_URL ? io(BACKEND_URL, opts) : io(opts);
  state.socket = s;

  let ok = false;
  const fail = setTimeout(() => { if (!ok) { connecting = false; backendError(); try { s.close(); } catch {} } }, 9500);
  s.on('connect', () => { ok = true; connecting = false; clearTimeout(fail); state.self.id = s.id; showLobbyError(''); then(); });
  s.on('connect_error', () => { if (!ok) { connecting = false; clearTimeout(fail); backendError(); } });

  s.on('participants:update', (d) => {
    state.room.hostId = d.hostId; state.room.admins = d.admins; state.room.participants = d.participants;
    renderParticipants(); renderTopbarRoles();
  });

  s.on('chat:new', onChatNew);
  s.on('chat:edited', ({ id, text }) => editMessage(id, text));
  s.on('chat:deleted', ({ id }) => deleteMessage(id));
  s.on('chat:reaction', ({ id, reactions }) => updateReactions(id, reactions));

  s.on('video:set', applyVideoSet);
  s.on('video:state', applyRemoteState);
  s.on('room:code-changed', ({ code }) => { state.room.code = code; $('#room-code-value').textContent = code; toast('Код комнаты обновлён', 'good'); });

  s.on('speaking', ({ id, speaking: sp }) => setSpeaking(id, sp));
  s.on('rtc:signal', ({ fromId, data }) => rtc.handleSignal(fromId, data));
  s.on('rtc:peer-left', ({ id }) => { rtc.removePeer(id); speaking.delete(id); });
  s.on('kicked', ({ reason }) => leaveToLobby(reason || 'Вы покинули комнату'));
  s.on('disconnect', () => toast('Соединение потеряно', 'bad'));
}

function onJoinAck(res) {
  if (!res || !res.ok) { showLobbyError(res?.error || 'Не удалось войти'); return; }
  state.self.id = state.socket.id;
  Object.assign(state.room, {
    code: res.state.code, hostId: res.state.hostId, admins: res.state.admins,
    participants: res.state.participants, video: res.state.video, messages: res.state.messages || [],
  });
  enterRoom();
  if (res.peers && res.peers.length) res.peers.forEach((id) => rtc.ensurePeer(id));
}

function enterRoom() {
  showScreen('screen-room');
  document.body.setAttribute('data-mobile-view', 'stage');
  $('#room-code-value').textContent = state.room.code;
  renderParticipants(); renderTopbarRoles();
  renderAllMessages(state.room.messages || []);
  if (state.room.video && state.room.video.url) applyVideoSet(state.room.video);
}

/* ====================== РЕНДЕР УЧАСТНИКОВ И КАМЕР ====================== */
function scheduleRender() {
  if (rafPending) return;
  rafPending = true;
  requestAnimationFrame(() => { rafPending = false; renderParticipants(); });
}

function renderParticipants() {
  const list = $('#people-list');
  if (!list) return;
  list.innerHTML = '';
  $('#people-count').textContent = state.room.participants.length;
  const overlay = $('#overlay-people'); overlay.innerHTML = '';

  state.room.participants.forEach((p) => {
    list.appendChild(personRow(p));
    overlay.appendChild(overlayPerson(p));
  });
  renderCameraRail();
}

function listAvatar(p) {
  const av = el('div', `p-avatar ${speaking.has(p.id) ? 'speaking' : ''}`);
  av.dataset.id = p.id;
  applyAvatar(av, p.avatar);
  if (!isPhoto(p.avatar)) av.textContent = initial(p.name);
  return av;
}

function personRow(p) {
  const row = el('div', 'person');
  row.dataset.id = p.id;
  const me = p.id === state.self.id;

  const main = el('div', 'p-main');
  main.innerHTML = `
    <div class="p-name"><span class="nm">${escapeHtml(p.name)}</span>${me ? '<span class="you">(вы)</span>' : ''}
      ${isAdmin(p.id) ? `<span class="badge-admin">${isHost(p.id) ? 'Гл. админ' : 'Админ'}</span>` : ''}
    </div>
    <div class="p-status">${p.mic ? micIc(false) : micIc(true)}${p.cam ? camIc(false) : ''}</div>`;

  row.appendChild(listAvatar(p));
  row.appendChild(main);

  if (!me) {
    row.addEventListener('contextmenu', (e) => { e.preventDefault(); openPersonMenu(e.clientX, e.clientY, p); });
    let lp;
    row.addEventListener('touchstart', (e) => { const t = e.touches[0]; lp = setTimeout(() => openPersonMenu(t.clientX, t.clientY, p), 460); }, { passive: true });
    row.addEventListener('touchend', () => clearTimeout(lp));
    row.addEventListener('touchmove', () => clearTimeout(lp));
  }
  return row;
}

function overlayPerson(p) {
  const wrap = el('div', 'ov-person');
  const av = el('div', `ov-avatar ${speaking.has(p.id) ? 'speaking' : ''}`);
  av.dataset.id = p.id;
  const stream = streamFor(p);
  if (p.cam && hasVideo(stream)) {
    const v = document.createElement('video');
    v.autoplay = true; v.playsInline = true; v.muted = true; v.srcObject = stream;
    av.appendChild(v);
  } else {
    applyAvatar(av, p.avatar);
    if (!isPhoto(p.avatar)) av.textContent = initial(p.name);
  }
  wrap.appendChild(av);
  wrap.appendChild(el('div', 'ov-name', escapeHtml(p.name)));
  return wrap;
}

function renderCameraRail() {
  const rail = $('#camera-rail');
  const tiles = $('#camera-tiles');
  tiles.innerHTML = '';
  let count = 0;
  state.room.participants.forEach((p) => {
    const stream = streamFor(p);
    if (!(p.cam && hasVideo(stream))) return;
    count++;
    const tile = el('div', `cam-tile ${p.id === state.self.id ? 'self' : ''} ${speaking.has(p.id) ? 'speaking' : ''}`);
    tile.dataset.id = p.id;
    const v = document.createElement('video');
    // Всегда muted: звук участников идёт через отдельный аудио-элемент с регулировкой громкости.
    v.autoplay = true; v.playsInline = true; v.muted = true;
    v.srcObject = stream;
    tile.appendChild(v);
    tile.appendChild(el('div', 'ct-name', escapeHtml(p.name) + (p.id === state.self.id ? ' (вы)' : '')));
    tiles.appendChild(tile);
  });
  rail.hidden = count === 0;
}

const streamFor = (p) => (p.id === state.self.id ? rtc.localUserStream() : rtc.remoteStreams.get(p.id));
const hasVideo = (s) => !!(s && s.getVideoTracks && s.getVideoTracks().length);

function setSpeaking(id, sp) {
  if (sp) speaking.add(id); else speaking.delete(id);
  $all(`[data-id="${CSS.escape(id)}"]`).forEach((node) => {
    if (node.classList.contains('p-avatar') || node.classList.contains('ov-avatar') || node.classList.contains('cam-tile'))
      node.classList.toggle('speaking', sp);
  });
}

/* иконки статуса */
function micIc(off) { return `<svg viewBox="0 0 24 24" class="ic ${off ? 'off' : ''}"><path d="M12 14a3 3 0 003-3V6a3 3 0 00-6 0v5a3 3 0 003 3zm5-3a5 5 0 01-10 0H5a7 7 0 006 6.9V21h2v-3.1A7 7 0 0019 11z"/></svg>`; }
function camIc(off) { return `<svg viewBox="0 0 24 24" class="ic ${off ? 'off' : ''}"><path d="M4 6h11v12H4zm13 3l4-3v12l-4-3z"/></svg>`; }

/* ====================== КОНТЕКСТНОЕ МЕНЮ УЧАСТНИКА ====================== */
function openPersonMenu(x, y, p) {
  closePersonMenu();
  const menu = $('#person-menu');
  menu.innerHTML = '';

  const head = el('div', 'pm-head');
  const ava = el('div', 'pm-ava');
  applyAvatar(ava, p.avatar);
  if (!isPhoto(p.avatar)) ava.textContent = initial(p.name);
  head.appendChild(ava);
  head.appendChild(el('div', 'pm-name', escapeHtml(p.name)));
  menu.appendChild(head);

  if (amAdmin()) {
    if (!isAdmin(p.id)) menu.appendChild(menuBtn('★ Назначить админом', () => emitT('admin:promote', p.id)));
    else if (amHost() && !isHost(p.id)) menu.appendChild(menuBtn('☆ Снять админа', () => emitT('admin:demote', p.id)));
    if (!isHost(p.id)) menu.appendChild(menuBtn('✕ Исключить', () => { if (confirm(`Исключить ${p.name}?`)) emitT('admin:kick', p.id); }, true));
    menu.appendChild(el('div', 'menu-sep'));
  }

  const cur = Math.round(rtc.getPeerVolume(p.id) * 100);
  const row = el('div', 'vol-row');
  row.innerHTML = `<label>Громкость <span class="vv">${cur}%</span></label><input type="range" min="0" max="100" value="${cur}" />`;
  const range = row.querySelector('input');
  range.addEventListener('input', () => { rtc.setPeerVolume(p.id, range.value / 100); row.querySelector('.vv').textContent = range.value + '%'; });
  range.addEventListener('click', (e) => e.stopPropagation());
  menu.appendChild(row);

  menu.classList.add('open');
  menu.style.left = Math.min(x, window.innerWidth - menu.offsetWidth - 8) + 'px';
  menu.style.top = Math.min(y, window.innerHeight - menu.offsetHeight - 8) + 'px';
}
function menuBtn(label, onClick, danger) {
  const b = el('button', danger ? 'danger' : '', escapeHtml(label));
  b.onclick = (e) => { e.stopPropagation(); onClick(); closePersonMenu(); };
  return b;
}
function emitT(ev, targetId) { state.socket.emit(ev, { targetId }); }
function closePersonMenu() { $('#person-menu').classList.remove('open'); }
document.addEventListener('click', (e) => { if (!e.target.closest('#person-menu')) closePersonMenu(); });
document.addEventListener('scroll', closePersonMenu, true);

/* ====================== РОЛИ / ВЕРХНЯЯ ПАНЕЛЬ ====================== */
function renderTopbarRoles() {
  let btn = $('#btn-edit-code');
  if (amHost()) {
    if (!btn) {
      btn = el('button', 'icon-btn'); btn.id = 'btn-edit-code'; btn.title = 'Изменить код комнаты';
      btn.innerHTML = '<svg viewBox="0 0 24 24" class="ic"><path d="M3 17.25V21h3.75L17.8 9.94l-3.75-3.75L3 17.25zM20.7 7a1 1 0 000-1.4l-2.3-2.3a1 1 0 00-1.4 0l-1.8 1.8 3.75 3.75L20.7 7z"/></svg>';
      btn.onclick = changeCode;
      $('.topbar-center').appendChild(btn);
    }
  } else if (btn) btn.remove();
}
function changeCode() {
  const next = prompt('Новый код комнаты (буквы и цифры):', state.room.code);
  if (!next) return;
  state.socket.emit('admin:setCode', { code: next }, (res) => { if (!res || !res.ok) toast(res?.error || 'Не удалось сменить код', 'bad'); });
}

/* ====================== ЧАТ: НОВОЕ СООБЩЕНИЕ ====================== */
function onChatNew(msg) {
  addMessage(msg);
  if (msg.authorId === state.self.id) return;
  if (isFullscreen()) showFsNotify(msg);
  const view = document.body.getAttribute('data-mobile-view');
  if (window.matchMedia('(max-width: 820px)').matches && view !== 'chat') $('#chat-badge').hidden = false;
}
let fsTimer;
function showFsNotify(msg) {
  const n = $('#fs-notify');
  n.innerHTML = `<span class="fn-author">${escapeHtml(msg.authorName)}</span><span class="fn-text">${escapeHtml(msg.text)}</span>`;
  n.classList.add('show');
  clearTimeout(fsTimer);
  fsTimer = setTimeout(() => n.classList.remove('show'), 3500);
}

/* ====================== УПРАВЛЕНИЕ КОМНАТОЙ ====================== */
function setupRoomControls() {
  $('#room-code-chip').addEventListener('click', async () => { if (await copy(state.room.code)) toast('Код скопирован', 'good'); });
  $('#btn-copy-link').addEventListener('click', async () => {
    const link = `${location.origin}/?room=${encodeURIComponent(state.room.code)}`;
    if (await copy(link)) toast('Ссылка-приглашение скопирована', 'good');
  });

  $('#btn-leave').addEventListener('click', () => { if (state.socket) state.socket.emit('room:leave'); leaveToLobby('Вы вышли из комнаты'); });

  $('#btn-mic').addEventListener('click', toggleMic);
  $('#btn-cam').addEventListener('click', toggleCam);

  document.addEventListener('keydown', (e) => {
    if (!$('#screen-room').classList.contains('active')) return;
    const tag = document.activeElement?.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA') return;
    if (['v', 'V', 'м', 'М'].includes(e.key)) { e.preventDefault(); toggleMic(); }
  });

  // Нижняя навигация (мобильные)
  $all('.mnav-btn').forEach((b) => b.addEventListener('click', () => {
    const view = b.dataset.view;
    document.body.setAttribute('data-mobile-view', view);
    $all('.mnav-btn').forEach((x) => x.classList.toggle('active', x === b));
    if (view === 'chat') $('#chat-badge').hidden = true;
  }));
}

async function toggleMic() {
  const st = await rtc.toggleMic();
  $('#btn-mic').classList.toggle('on', st.mic);
  $('#btn-mic').classList.toggle('off', !st.mic);
  micToast(st.mic);
}
async function toggleCam() {
  const st = await rtc.toggleCam();
  $('#btn-cam').classList.toggle('on', st.cam);
  $('#btn-cam').classList.toggle('off', !st.cam);
}

let micTimer;
function micToast(on) {
  if (!isFullscreen()) return;
  const t = $('#mic-toast');
  t.innerHTML = `${on ? micIc(false) : micIc(true)}<span>Микрофон ${on ? 'включён' : 'выключен'}</span>`;
  t.classList.add('show');
  clearTimeout(micTimer);
  micTimer = setTimeout(() => t.classList.remove('show'), 1800);
}

function leaveToLobby(msg) {
  rtc.closeAll();
  state.room = { code: '', hostId: null, admins: [], participants: [], video: null, messages: [] };
  speaking.clear();
  $('#btn-mic').classList.remove('on'); $('#btn-mic').classList.add('off');
  $('#btn-cam').classList.remove('on'); $('#btn-cam').classList.add('off');
  showScreen('screen-lobby');
  if (msg) toast(msg, '');
  history.replaceState(null, '', location.pathname);
}
