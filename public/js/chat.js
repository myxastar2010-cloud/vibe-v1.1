/* Чат: рендер, реакции (одна на участника, видно кто), меню изменить/удалить. */
import { state } from './state.js';
import { $, el, escapeHtml } from './ui.js';

const REACTIONS = ['👍', '❤️', '😂', '🔥', '😮', '😢', '🎉'];
let editingId = null;
let menuTargetId = null;

export function initChat() {
  const form = $('#chat-form');
  const input = $('#chat-input');

  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const text = input.value.trim();
    if (!text) return;
    if (editingId) { state.socket.emit('chat:edit', { id: editingId, text }); stopEditing(); }
    else state.socket.emit('chat:send', { text });
    input.value = ''; input.focus();
  });
  input.addEventListener('keydown', (e) => { if (e.key === 'Escape' && editingId) { stopEditing(); input.value = ''; } });

  buildReactionBar();
  document.addEventListener('click', closeMenus);
  document.addEventListener('scroll', closeMenus, true);
}

export function renderAllMessages(messages) {
  const box = $('#chat-messages');
  box.innerHTML = '';
  (messages || []).forEach(addMessage);
  scrollChat();
}

export function addMessage(msg) {
  const box = $('#chat-messages');
  const mine = msg.authorId === state.self.id;
  const wrap = el('div', `msg ${mine ? 'mine' : ''}`);
  wrap.dataset.id = msg.id;
  wrap.innerHTML = `
    <div class="msg-bubble">
      ${mine ? '' : `<div class="msg-author">${escapeHtml(msg.authorName)}</div>`}
      <div class="msg-text">${escapeHtml(msg.text)}</div>
      <div class="msg-meta">${time(msg.ts)}${msg.edited ? ' · изменено' : ''}</div>
    </div>
    <div class="msg-reactions"></div>`;
  attachInteractions(wrap, msg);
  renderReactions(wrap, msg.reactions || []);
  box.appendChild(wrap);
  scrollChat();
}

function attachInteractions(wrap, msg) {
  const bubble = wrap.querySelector('.msg-bubble');
  bubble.addEventListener('mouseenter', () => showReactionBar(wrap, msg.id));
  wrap.addEventListener('contextmenu', (e) => {
    if (msg.authorId !== state.self.id) return;
    e.preventDefault();
    openMenu(e.clientX, e.clientY, msg.id);
  });
  let lp;
  wrap.addEventListener('touchstart', (e) => {
    lp = setTimeout(() => {
      const t = e.touches[0];
      if (msg.authorId === state.self.id) openMenu(t.clientX, t.clientY, msg.id);
      else showReactionBar(wrap, msg.id, true);
    }, 460);
  }, { passive: true });
  wrap.addEventListener('touchend', () => clearTimeout(lp));
  wrap.addEventListener('touchmove', () => clearTimeout(lp));
}

export function editMessage(id, text) {
  const w = msgEl(id); if (!w) return;
  w.querySelector('.msg-text').textContent = text;
  const meta = w.querySelector('.msg-meta');
  if (meta && !/изменено/.test(meta.textContent)) meta.textContent += ' · изменено';
}
export function deleteMessage(id) {
  const w = msgEl(id); if (!w) return;
  w.style.transition = 'opacity .2s, transform .2s'; w.style.opacity = '0'; w.style.transform = 'scale(.92)';
  setTimeout(() => w.remove(), 200);
}
export function updateReactions(id, reactions) {
  const w = msgEl(id); if (w) renderReactions(w, reactions);
}

function renderReactions(wrap, reactions) {
  const box = wrap.querySelector('.msg-reactions');
  box.innerHTML = '';
  const groups = {};
  reactions.forEach((r) => { (groups[r.emoji] = groups[r.emoji] || []).push(r.name); });
  Object.entries(groups).forEach(([emoji, names]) => {
    const byMe = reactions.some((r) => r.emoji === emoji && r.userId === state.self.id);
    const chip = el('div', `reaction ${byMe ? 'by-me' : ''}`, `${emoji}<span class="cnt">${names.length}</span>`);
    chip.addEventListener('click', (e) => { e.stopPropagation(); state.socket.emit('chat:react', { id: wrap.dataset.id, emoji }); });
    chip.addEventListener('mouseenter', () => showWho(chip, reactions));
    chip.addEventListener('mouseleave', hideWhoSoon);
    box.appendChild(chip);
  });
}

/* ---------- Кто поставил реакцию ---------- */
let whoTimer;
function showWho(anchor, reactions) {
  clearTimeout(whoTimer);
  const who = $('#reaction-who');
  who.innerHTML = '';
  reactions.forEach((r) => {
    who.appendChild(el('div', 'rw-row', `<span class="rw-emoji">${r.emoji}</span><span>${escapeHtml(r.name)}</span>`));
  });
  who.classList.add('open');
  const rect = anchor.getBoundingClientRect();
  const ww = who.offsetWidth, wh = who.offsetHeight;
  who.style.left = Math.max(8, Math.min(rect.left, window.innerWidth - ww - 8)) + 'px';
  who.style.top = Math.max(8, rect.top - wh - 6) + 'px';
  who.onmouseenter = () => clearTimeout(whoTimer);
  who.onmouseleave = hideWhoSoon;
}
function hideWhoSoon() { whoTimer = setTimeout(() => $('#reaction-who').classList.remove('open'), 220); }

/* ---------- Палитра реакций ---------- */
function buildReactionBar() {
  const bar = $('#reaction-bar');
  bar.innerHTML = '';
  REACTIONS.forEach((emoji) => {
    const b = el('button', '', emoji);
    b.addEventListener('click', (e) => {
      e.stopPropagation();
      if (menuTargetId) state.socket.emit('chat:react', { id: menuTargetId, emoji });
      closeMenus();
    });
    bar.appendChild(b);
  });
}
let hideBar;
function showReactionBar(wrap, id, force = false) {
  const bar = $('#reaction-bar');
  menuTargetId = id;
  const rect = wrap.querySelector('.msg-bubble').getBoundingClientRect();
  bar.classList.add('open');
  const bw = bar.offsetWidth || 280;
  bar.style.left = Math.max(8, Math.min(rect.left, window.innerWidth - bw - 10)) + 'px';
  bar.style.top = Math.max(8, rect.top - bar.offsetHeight - 6) + 'px';
  clearTimeout(hideBar);
  if (!force) {
    wrap.addEventListener('mouseleave', () => { hideBar = setTimeout(() => bar.classList.remove('open'), 250); }, { once: true });
    bar.onmouseenter = () => clearTimeout(hideBar);
    bar.onmouseleave = () => bar.classList.remove('open');
  }
}

/* ---------- Меню изменить/удалить ---------- */
function openMenu(x, y, id) {
  closeMenus();
  menuTargetId = id;
  const menu = $('#msg-menu');
  menu.classList.add('open');
  menu.style.left = Math.min(x, window.innerWidth - menu.offsetWidth - 8) + 'px';
  menu.style.top = Math.min(y, window.innerHeight - menu.offsetHeight - 8) + 'px';
  menu.querySelector('[data-action="edit"]').onclick = (e) => { e.stopPropagation(); startEditing(menuTargetId); closeMenus(); };
  menu.querySelector('[data-action="delete"]').onclick = (e) => { e.stopPropagation(); state.socket.emit('chat:delete', { id: menuTargetId }); closeMenus(); };
}
function startEditing(id) {
  const w = msgEl(id); if (!w) return;
  editingId = id;
  const input = $('#chat-input');
  input.value = w.querySelector('.msg-text').textContent;
  input.placeholder = 'Изменение… (Esc — отмена)';
  input.focus();
}
function stopEditing() { editingId = null; $('#chat-input').placeholder = 'Сообщение…'; }

function closeMenus() {
  $('#msg-menu').classList.remove('open');
  $('#reaction-bar').classList.remove('open');
}

const msgEl = (id) => document.querySelector(`.msg[data-id="${CSS.escape(id)}"]`);
function scrollChat() { const b = $('#chat-messages'); b.scrollTop = b.scrollHeight; }
function time(ts) { return new Date(ts).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' }); }
