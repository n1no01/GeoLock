// Leaf modul (bez importa) — koristi ga svako ko treba obavijestiti korisnika,
// čime se izbjegavaju ciklične zavisnosti između ui.js i sync.js.

export type ToastType = 'info' | 'success' | 'error';

let hideTimer: ReturnType<typeof setTimeout> | undefined;

export function showToast(message: string, type: ToastType = 'info', duration = 3000): void {
  const toast = document.getElementById('toastNotification');
  if (!toast) return;

  toast.replaceChildren();
  const text = document.createElement('span');
  text.textContent = message;
  toast.append(text);

  toast.className = `toast-notification ${type} show`;
  if (hideTimer !== undefined) clearTimeout(hideTimer);
  hideTimer = setTimeout(() => toast.classList.remove('show'), duration);
}

export type SyncState = 'ok' | 'busy' | 'warn' | 'locked';

export function setSyncStatus(text: string, state: SyncState = 'locked'): void {
  const el = document.getElementById('syncStatus');
  if (!el) return;
  el.textContent = text;
  el.dataset.state = state;
}
