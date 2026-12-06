import { showToast } from './toast.js';
import { $maybe } from './dom.js';

const MAX_RECORDING_SECONDS = 10 * 60;
const PREFERRED_TYPES = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg;codecs=opus', 'audio/ogg'];

export interface RecordedAudio {
  blob: Blob;
  mime: string;
}

let mediaRecorder: MediaRecorder | null = null;
let stream: MediaStream | null = null;
let chunks: Blob[] = [];
let isRecording = false;
let timerInterval: ReturnType<typeof setInterval> | undefined;
let secondsRecorded = 0;
let currentAudio: RecordedAudio | null = null;
let previewUrl: string | null = null;

/** Safari/iOS ne podržava webm, pa biramo prvi podržani tip umjesto fiksnog audio/webm. */
function pickMimeType(): string {
  if (typeof MediaRecorder === 'undefined' || !MediaRecorder.isTypeSupported) return '';
  return PREFERRED_TYPES.find((t) => MediaRecorder.isTypeSupported(t)) || '';
}

function releaseStream(): void {
  // Bez ovoga mikrofon ostaje aktivan (indikator u pregledniku) i nakon snimanja
  stream?.getTracks().forEach((t) => t.stop());
  stream = null;
}

function setPreview(blob: Blob | null): void {
  if (previewUrl) URL.revokeObjectURL(previewUrl);
  previewUrl = blob ? URL.createObjectURL(blob) : null;
  const audioPreview = $maybe<HTMLAudioElement>('audioPreview');
  if (!audioPreview) return;
  if (previewUrl) {
    audioPreview.src = previewUrl;
    audioPreview.hidden = false;
  } else {
    audioPreview.removeAttribute('src');
    audioPreview.hidden = true;
  }
}

function setButtonLabel(text: string): void {
  const label = document.getElementById('recordBtn')?.querySelector('span');
  if (label) label.textContent = text;
}

function stopRecording(): void {
  if (mediaRecorder && mediaRecorder.state !== 'inactive') mediaRecorder.stop();
  isRecording = false;
  if (timerInterval !== undefined) clearInterval(timerInterval);
  document.getElementById('recordBtn')?.classList.remove('recording');
  const timerDiv = document.getElementById('recordTimer');
  if (timerDiv) timerDiv.hidden = true;
  setButtonLabel('Snimi ponovo');
}

export async function toggleRecording(): Promise<void> {
  if (isRecording) {
    stopRecording();
    return;
  }

  if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
    showToast('Snimanje zvuka nije podržano u ovom pregledniku.', 'error');
    return;
  }

  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: true });
  } catch {
    showToast('Omogućite pristup mikrofonu u pregledniku.', 'error');
    return;
  }

  const mimeType = pickMimeType();
  const recorder = mimeType ? new MediaRecorder(stream, { mimeType }) : new MediaRecorder(stream);
  mediaRecorder = recorder;
  chunks = [];

  recorder.ondataavailable = (e) => { if (e.data.size > 0) chunks.push(e.data); };
  recorder.onstop = () => {
    releaseStream();
    const mime = recorder.mimeType || mimeType || 'audio/webm';
    const blob = new Blob(chunks, { type: mime });
    chunks = [];
    if (blob.size === 0) return;
    currentAudio = { blob, mime };
    setPreview(blob);
  };

  recorder.start();
  isRecording = true;
  document.getElementById('recordBtn')?.classList.add('recording');
  setButtonLabel('Zaustavi snimanje');
  const timerDiv = document.getElementById('recordTimer');
  if (timerDiv) timerDiv.hidden = false;

  secondsRecorded = 0;
  timerInterval = setInterval(() => {
    secondsRecorded++;
    const mins = String(Math.floor(secondsRecorded / 60)).padStart(2, '0');
    const secs = String(secondsRecorded % 60).padStart(2, '0');
    const val = document.getElementById('timerVal');
    if (val) val.textContent = `${mins}:${secs}`;
    if (secondsRecorded >= MAX_RECORDING_SECONDS) {
      stopRecording();
      showToast('Dostignuto je maksimalno trajanje snimka (10 min).', 'info');
    }
  }, 1000);
}

/** { blob, mime } ili null */
export function getCurrentAudio(): RecordedAudio | null {
  return currentAudio;
}

export function resetAudioState(): void {
  if (isRecording) {
    // otkaži snimanje bez čuvanja
    if (mediaRecorder) mediaRecorder.onstop = () => releaseStream();
    stopRecording();
  }
  releaseStream();
  currentAudio = null;
  setPreview(null);
  setButtonLabel('Snimi glasovnu bilješku');
}
