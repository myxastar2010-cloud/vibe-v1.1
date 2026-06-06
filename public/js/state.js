/* Общий стейт приложения и константы. */

// Сложные, но спокойные градиенты в духе Apple.
export const AVATARS = [
  'linear-gradient(135deg,#7c6cff 0%,#5ac8fa 100%)',
  'linear-gradient(135deg,#ff8fb1 0%,#a583ff 100%)',
  'linear-gradient(135deg,#34d8a8 0%,#7bdff0 100%)',
  'linear-gradient(135deg,#5ac8fa 0%,#7af0d6 100%)',
  'linear-gradient(135deg,#ffb07a 0%,#ff8fa3 100%)',
  'linear-gradient(135deg,#ffd479 0%,#ff9ec4 100%)',
  'linear-gradient(135deg,#8aa3ff 0%,#b9e0ff 100%)',
  'linear-gradient(135deg,#c08bff 0%,#ff9ecf 100%)',
  'linear-gradient(135deg,#48e0b0 0%,#5ac8fa 100%)',
  'linear-gradient(135deg,#ff7a9d 0%,#ffb37a 100%)',
];

export const THEMES = [
  { id: 'aurora', name: 'Aurora', sw: 'linear-gradient(135deg,#3a2d6b,#1a2348)' },
  { id: 'dusk',   name: 'Dusk',   sw: 'linear-gradient(135deg,#4a2a44,#2a1c38)' },
  { id: 'forest', name: 'Forest', sw: 'linear-gradient(135deg,#1f4a40,#13302a)' },
  { id: 'ocean',  name: 'Ocean',  sw: 'linear-gradient(135deg,#1a4a5e,#102634)' },
  { id: 'ember',  name: 'Ember',  sw: 'linear-gradient(135deg,#4a2a36,#2a1820)' },
  { id: 'mono',   name: 'Graphite', sw: 'linear-gradient(135deg,#2a2d36,#15171d)' },
];

export const state = {
  socket: null,
  self: { id: null, name: '', avatar: '0' },
  room: { code: '', hostId: null, admins: [], participants: [], video: null, messages: [] },
};

export function isPhoto(avatar) {
  return typeof avatar === 'string' && (avatar.startsWith('data:') || avatar.startsWith('http'));
}

/** Применяет аватар к элементу: фото-картинка или градиент. */
export function applyAvatar(node, avatar) {
  if (isPhoto(avatar)) {
    node.style.backgroundImage = `url("${avatar}")`;
    node.style.backgroundSize = 'cover';
    node.style.backgroundPosition = 'center';
    node.classList.add('has-photo');
  } else {
    const idx = parseInt(avatar, 10);
    node.style.backgroundImage = 'none';
    node.style.background = AVATARS[idx] || AVATARS[0];
    node.classList.remove('has-photo');
  }
}

export function initial(name) {
  return (name || '?').trim().charAt(0).toUpperCase() || '?';
}

export const isAdmin = (id) => state.room.admins.includes(id);
export const isHost = (id) => state.room.hostId === id;
export const amAdmin = () => isAdmin(state.self.id);
export const amHost = () => isHost(state.self.id);
export const participant = (id) => state.room.participants.find((p) => p.id === id);
