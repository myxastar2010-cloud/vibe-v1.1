/* WebRTC mesh: голос и камера. Perfect negotiation + индивидуальная громкость. */
import { state } from './state.js';
import { $, toast } from './ui.js';

const ICE = {
  iceServers: [
    { urls: 'stun:stun.l.google.com:19302' },
    { urls: 'stun:stun1.l.google.com:19302' },
    // Для надёжной работы за NAT добавьте сюда свой TURN-сервер (см. README).
  ],
};

const peers = new Map();          // id -> { pc, polite, makingOffer, ignoreOffer }
export const remoteStreams = new Map(); // id -> MediaStream (голос+камера пира)
const volumes = new Map();         // id -> 0..1

let userStream = null;             // локальный mic+cam
const local = { mic: false, cam: false };
let onRemoteChange = () => {};

export function setRemoteChangeHandler(fn) { onRemoteChange = fn; }
export function localState() { return { ...local }; }
export function localUserStream() { return userStream; }

async function ensureUserStream() { if (!userStream) userStream = new MediaStream(); return userStream; }

export async function toggleMic() {
  if (local.mic) { stopKind('audio'); local.mic = false; }
  else {
    try {
      const s = await navigator.mediaDevices.getUserMedia({ audio: prefAudio() });
      const track = s.getAudioTracks()[0];
      await addLocalTrack(track);
      local.mic = true;
      startSpeaking(track);
    } catch { toast('Нет доступа к микрофону', 'bad'); return local; }
  }
  state.socket.emit('media:state', { mic: local.mic });
  return local;
}

export async function toggleCam() {
  if (local.cam) { stopKind('video'); local.cam = false; }
  else {
    try {
      const s = await navigator.mediaDevices.getUserMedia({ video: prefVideo() });
      await addLocalTrack(s.getVideoTracks()[0]);
      local.cam = true;
    } catch { toast('Нет доступа к камере', 'bad'); return local; }
  }
  state.socket.emit('media:state', { cam: local.cam });
  onRemoteChange();
  return local;
}

async function addLocalTrack(track) {
  const stream = await ensureUserStream();
  stream.getTracks().filter((t) => t.kind === track.kind).forEach((t) => { t.stop(); stream.removeTrack(t); });
  stream.addTrack(track);
  for (const { pc } of peers.values()) pc.addTrack(track, stream);
}

function stopKind(kind) {
  if (!userStream) return;
  userStream.getTracks().filter((t) => t.kind === kind).forEach((track) => {
    track.stop(); userStream.removeTrack(track);
    for (const { pc } of peers.values()) {
      const sender = pc.getSenders().find((s) => s.track === track);
      if (sender) try { pc.removeTrack(sender); } catch {}
    }
  });
}

/* ---------- Соединения ---------- */
export function ensurePeer(id) {
  if (peers.has(id)) return peers.get(id);
  const pc = new RTCPeerConnection(ICE);
  const entry = { pc, polite: state.self.id > id, makingOffer: false, ignoreOffer: false };
  peers.set(id, entry);
  remoteStreams.set(id, new MediaStream());

  if (userStream) for (const t of userStream.getTracks()) pc.addTrack(t, userStream);

  pc.onnegotiationneeded = async () => {
    try { entry.makingOffer = true; await pc.setLocalDescription(); signal(id, { description: pc.localDescription }); }
    catch {} finally { entry.makingOffer = false; }
  };
  pc.onicecandidate = ({ candidate }) => { if (candidate) signal(id, { candidate }); };
  pc.ontrack = ({ track }) => {
    const rs = remoteStreams.get(id);
    if (!rs.getTracks().includes(track)) rs.addTrack(track);
    track.onended = () => { try { rs.removeTrack(track); } catch {} onRemoteChange(); };
    if (track.kind === 'audio') attachAudio(id, rs);
    onRemoteChange();
  };
  return entry;
}

function attachAudio(id, stream) {
  let a = document.getElementById('audio-' + id);
  if (!a) { a = document.createElement('audio'); a.id = 'audio-' + id; a.autoplay = true; a.style.display = 'none'; document.body.appendChild(a); }
  if (a.srcObject !== stream) a.srcObject = stream;
  a.volume = volumes.has(id) ? volumes.get(id) : 1;
}

/* ---------- Индивидуальная громкость ---------- */
export function setPeerVolume(id, vol) {
  const v = Math.max(0, Math.min(1, vol));
  volumes.set(id, v);
  const a = document.getElementById('audio-' + id);
  if (a) a.volume = v;
}
export function getPeerVolume(id) { return volumes.has(id) ? volumes.get(id) : 1; }

/* ---------- Сигналинг ---------- */
function signal(targetId, data) { state.socket.emit('rtc:signal', { targetId, data }); }

export async function handleSignal(fromId, data) {
  const entry = ensurePeer(fromId);
  const { pc } = entry;
  try {
    if (data.description) {
      const collision = data.description.type === 'offer' && (entry.makingOffer || pc.signalingState !== 'stable');
      entry.ignoreOffer = !entry.polite && collision;
      if (entry.ignoreOffer) return;
      await pc.setRemoteDescription(data.description);
      if (data.description.type === 'offer') { await pc.setLocalDescription(); signal(fromId, { description: pc.localDescription }); }
    } else if (data.candidate) {
      try { await pc.addIceCandidate(data.candidate); } catch (e) { if (!entry.ignoreOffer) throw e; }
    }
  } catch {}
}

export function removePeer(id) {
  const entry = peers.get(id);
  if (entry) { try { entry.pc.close(); } catch {} peers.delete(id); }
  remoteStreams.delete(id);
  volumes.delete(id);
  const a = document.getElementById('audio-' + id);
  if (a) a.remove();
  onRemoteChange();
}

/* ---------- Детектор речи ---------- */
let audioCtx, speakingNow = false;
function startSpeaking(track) {
  try {
    audioCtx = audioCtx || new (window.AudioContext || window.webkitAudioContext)();
    const src = audioCtx.createMediaStreamSource(new MediaStream([track]));
    const analyser = audioCtx.createAnalyser();
    analyser.fftSize = 512;
    src.connect(analyser);
    const data = new Uint8Array(analyser.frequencyBinCount);
    const loop = () => {
      if (!local.mic) { if (speakingNow) { speakingNow = false; state.socket.emit('speaking', { speaking: false }); } return; }
      analyser.getByteFrequencyData(data);
      const vol = data.reduce((a, b) => a + b, 0) / data.length;
      const sp = vol > 18;
      if (sp !== speakingNow) { speakingNow = sp; state.socket.emit('speaking', { speaking: sp }); }
      requestAnimationFrame(loop);
    };
    loop();
  } catch {}
}

function prefAudio() { const id = ls('micId'); return id ? { deviceId: { exact: id }, echoCancellation: true, noiseSuppression: true } : { echoCancellation: true, noiseSuppression: true }; }
function prefVideo() { const id = ls('camId'); return id ? { deviceId: { exact: id }, width: { ideal: 640 } } : { width: { ideal: 640 } }; }
function ls(k) { try { return localStorage.getItem(k); } catch { return null; } }

export function closeAll() {
  for (const { pc } of peers.values()) try { pc.close(); } catch {}
  peers.clear(); remoteStreams.clear(); volumes.clear();
  document.querySelectorAll('audio[id^="audio-"]').forEach((a) => a.remove());
  if (userStream) userStream.getTracks().forEach((t) => t.stop());
  userStream = null; local.mic = local.cam = false;
}
