/* Мини-браузер: разбор ссылок и синхронный плеер (YouTube / прямое видео / iframe).
   Идеальное качество: каждый грузит контент сам, синхронизируется только плеер. */
import { state, amAdmin } from './state.js';
import { $, toast } from './ui.js';

let mode = 'none';      // none | youtube | video | iframe
let ytPlayer = null;
let ytReady = false;
let suppress = false;   // подавляем эхо при применении удалённого состояния
let heartbeat = null;

export function initPlayer() {
  $('#url-form').addEventListener('submit', (e) => {
    e.preventDefault();
    if (!amAdmin()) { toast('Менять видео может только админ', 'bad'); return; }
    const url = $('#url-input').value.trim();
    if (!url) return;
    state.socket.emit('video:set', { url, kind: detectKind(url) });
  });
  $('#btn-fullscreen').addEventListener('click', toggleFullscreen);
  loadYouTubeApi();
  initOverlay();
}

function detectKind(url) {
  if (/youtu\.?be/.test(url)) return 'youtube';
  if (/\.(mp4|webm|ogg|m4v)(\?|$)/i.test(url)) return 'video';
  return 'iframe';
}
function ytId(url) {
  const m = url.match(/(?:youtu\.be\/|v=|embed\/|shorts\/)([\w-]{11})/);
  return m ? m[1] : '';
}

export function applyVideoSet(video) {
  state.room.video = video;
  $('#url-input').value = video.url || '';
  mountPlayer(video);
}

function mountPlayer(video) {
  const mount = $('#player-mount');
  const viewport = $('#viewport');
  stopHeartbeat();
  mount.innerHTML = '';
  ytPlayer = null; ytReady = false;

  if (!video || !video.url) { mode = 'none'; viewport.classList.remove('has-content'); return; }
  viewport.classList.add('has-content');
  mode = video.kind;
  mount.classList.toggle('locked', !amAdmin() && mode === 'iframe');

  if (mode === 'youtube') return mountYouTube(video);
  if (mode === 'video') return mountVideo(video);
  return mountIframe(video);
}

function loadYouTubeApi() {
  if (window.YT) return;
  const s = document.createElement('script');
  s.src = 'https://www.youtube.com/iframe_api';
  document.head.appendChild(s);
}
window.onYouTubeIframeAPIReady = () => {};

function mountYouTube(video) {
  const id = ytId(video.url);
  if (!id) { toast('Не удалось распознать ссылку YouTube', 'bad'); return; }
  const host = document.createElement('div');
  $('#player-mount').appendChild(host);
  const create = () => {
    ytPlayer = new YT.Player(host, {
      videoId: id,
      playerVars: { autoplay: 0, modestbranding: 1, rel: 0, controls: amAdmin() ? 1 : 0, disablekb: amAdmin() ? 0 : 1, playsinline: 1 },
      events: {
        onReady: () => { ytReady = true; applyRemoteState(state.room.video, true); if (amAdmin()) startHeartbeat(); },
        onStateChange: (e) => {
          if (!amAdmin() || suppress) return;
          if (e.data === YT.PlayerState.PLAYING) emitState(true);
          else if (e.data === YT.PlayerState.PAUSED) emitState(false);
        },
      },
    });
  };
  if (window.YT && window.YT.Player) create();
  else { const iv = setInterval(() => { if (window.YT && window.YT.Player) { clearInterval(iv); create(); } }, 200); }
}

function mountVideo(video) {
  const v = document.createElement('video');
  v.src = video.url; v.playsInline = true; v.controls = amAdmin();
  $('#player-mount').appendChild(v);
  state._video = v;
  v.addEventListener('loadedmetadata', () => { applyRemoteState(state.room.video, true); if (amAdmin()) startHeartbeat(); });
  if (amAdmin()) {
    v.addEventListener('play', () => !suppress && emitState(true));
    v.addEventListener('pause', () => !suppress && emitState(false));
    v.addEventListener('seeked', () => !suppress && emitState(!v.paused));
  }
}

function mountIframe(video) {
  const f = document.createElement('iframe');
  f.src = video.url;
  f.allow = 'autoplay; encrypted-media; fullscreen; picture-in-picture';
  f.allowFullscreen = true;
  $('#player-mount').appendChild(f);
  if (!amAdmin()) toast('Сайт встроен без синхронизации плеера', '');
}

function emitState(playing) { state.socket.emit('video:state', { playing, time: currentTime(), rate: 1 }); }

export function applyRemoteState(v, immediate = false) {
  if (!v) return;
  const drift = v.playing ? (Date.now() - v.updatedAt) / 1000 : 0;
  const target = (v.time || 0) + drift;
  suppress = true;
  if (mode === 'youtube' && ytReady && ytPlayer) {
    if (Math.abs((ytPlayer.getCurrentTime() || 0) - target) > 1.3 || immediate) ytPlayer.seekTo(target, true);
    if (v.playing) ytPlayer.playVideo(); else ytPlayer.pauseVideo();
  } else if (mode === 'video' && state._video) {
    const vid = state._video;
    if (Math.abs(vid.currentTime - target) > 1.3 || immediate) vid.currentTime = target;
    if (v.playing) vid.play().catch(() => {}); else vid.pause();
  }
  setTimeout(() => { suppress = false; }, 400);
}

function currentTime() {
  if (mode === 'youtube' && ytReady && ytPlayer) return ytPlayer.getCurrentTime() || 0;
  if (mode === 'video' && state._video) return state._video.currentTime || 0;
  return 0;
}

function startHeartbeat() {
  stopHeartbeat();
  heartbeat = setInterval(() => {
    if (!amAdmin()) return;
    const playing = mode === 'youtube' ? (ytReady && ytPlayer && ytPlayer.getPlayerState() === 1)
                  : mode === 'video' ? (state._video && !state._video.paused) : false;
    state.socket.emit('video:state', { playing, time: currentTime(), rate: 1 });
  }, 3000);
}
function stopHeartbeat() { if (heartbeat) clearInterval(heartbeat); heartbeat = null; }

/* ---------- Полный экран ---------- */
function toggleFullscreen() {
  const vp = $('#viewport');
  if (!document.fullscreenElement) { vp.requestFullscreen?.().catch(() => {}); vp.classList.add('fs'); }
  else { document.exitFullscreen?.(); vp.classList.remove('fs'); }
}
document.addEventListener('fullscreenchange', () => { if (!document.fullscreenElement) $('#viewport').classList.remove('fs'); });
export function isFullscreen() { return $('#viewport').classList.contains('fs'); }

/* ---------- Всплывающая плашка участников ---------- */
let overlayTimer;
function initOverlay() {
  const vp = $('#viewport');
  const show = () => {
    if (!vp.classList.contains('fs')) return;
    $('#overlay-people').classList.add('show');
    clearTimeout(overlayTimer);
    overlayTimer = setTimeout(() => $('#overlay-people').classList.remove('show'), 2600);
  };
  vp.addEventListener('mousemove', show);
  vp.addEventListener('touchstart', show, { passive: true });
  vp.addEventListener('click', show);
}
