import { initMap, previewLocation, clearPreview } from './map.js';
import { getCurrentLocation, getLastFix, fixMatches, clearLastFix } from './gps.js';
import { toggleRecording, getCurrentAudio, resetAudioState } from './audio.js';
import { exportGeoJSON, exportCSV } from './export.js';
import { onAuthStateChange } from './supabase.js';
import { syncLocationsWithCloud, DATA_CHANGED_EVENT } from './sync.js';
import { putLocation } from './db.js';
import { hasActiveKey } from './crypto.js';
import { compressImage, assertDocumentSize } from './media.js';
import { bindCoordinateInputs } from './coords.js';
import { isValidLatLng, uuid } from './utils.js';
import { showToast } from './toast.js';
import { initModals, switchTab, renderListView, openDetails, refreshViews } from './ui.js';
import { initEdit } from './edit.js';
import { initAuth, checkAuthStatus, isAuthBusy, isUnlocked, handlePasswordRecovery } from './auth.js';

import { $, $input, $textarea, $form } from './dom.js';
import type { NewMedia, DocumentRef } from './types.js';

function debounce<A extends unknown[]>(fn: (...args: A) => void, ms: number): (...args: A) => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return (...args: A) => {
    if (timer !== undefined) clearTimeout(timer);
    timer = setTimeout(() => fn(...args), ms);
  };
}

// ---------- Dodavanje lokacije ----------

async function handleAddSubmit(e: Event): Promise<void> {
  e.preventDefault();

  if (!hasActiveKey()) {
    showToast('Aplikacija je zaključana. Otključajte je za spremanje.', 'error');
    await checkAuthStatus();
    return;
  }

  const submitBtn = (e.target as HTMLFormElement).querySelector<HTMLButtonElement>('button[type="submit"]');
  const lat = parseFloat($input('lat').value);
  const lng = parseFloat($input('lng').value);
  const title = $input('title').value.trim();

  if (!isValidLatLng(lat, lng)) {
    showToast('Koordinate nisu ispravne (Lat −90…90, Lng −180…180).', 'error');
    return;
  }
  if (!title) {
    showToast('Naziv je obavezan.', 'error');
    return;
  }

  if (submitBtn) submitBtn.disabled = true;
  try {
    const id = uuid();
    const now = new Date().toISOString();
    const addMedia: NewMedia[] = [];
    const images: string[] = [];
    const documents: DocumentRef[] = [];
    let audio: string | null = null;

    for (const file of Array.from($input('imageInput').files ?? [])) {
      const blob = await compressImage(file);
      const mediaId = uuid();
      addMedia.push({ id: mediaId, locationId: id, mime: 'image/jpeg', blob });
      images.push(mediaId);
    }
    for (const file of Array.from($input('documentInput').files ?? [])) {
      assertDocumentSize(file);
      const mediaId = uuid();
      addMedia.push({ id: mediaId, locationId: id, mime: file.type || 'application/octet-stream', blob: file });
      documents.push({ id: mediaId, name: file.name });
    }
    const recorded = getCurrentAudio();
    if (recorded) {
      audio = uuid();
      addMedia.push({ id: audio, locationId: id, mime: recorded.mime, blob: recorded.blob });
    }

    // Preciznost se bilježi samo ako koordinate još odgovaraju GPS očitanju (nisu ručno mijenjane)
    const fix = getLastFix();
    const accuracy = fix && fixMatches(lat, lng) ? fix.accuracy : null;

    // Greška (npr. QuotaExceededError) se propagira i prikazuje — nema više lažnog "sačuvano!"
    await putLocation({
      id, title, description: $textarea('description').value, lat, lng, accuracy,
      createdAt: now, updatedAt: now, images, audio, documents
    }, { addMedia });

    $form('locationForm').reset();
    $('gpsStatus').textContent = '';
    resetAudioState();
    clearLastFix();
    clearPreview();

    showToast('Lokacija sačuvana lokalno!', 'success');
    // Na mobitelu forma zauzima cijeli ekran: nakon spremanja vrati korisnika na kartu
    if (window.matchMedia('(max-width: 767px)').matches) switchTab('map-view');
    await refreshViews();
    syncLocationsWithCloud({ silent: true }).catch((err) => console.error(err));
  } catch (err) {
    console.error('Greška pri spremanju lokacije:', err);
    const e2 = err as { name?: string; message?: string } | null;
    showToast(e2?.name === 'QuotaExceededError'
      ? 'Nema dovoljno slobodnog prostora na uređaju. Lokacija NIJE sačuvana.'
      : `Lokacija nije sačuvana: ${e2?.message || 'nepoznata greška'}`, 'error', 6000);
  } finally {
    if (submitBtn) submitBtn.disabled = false;
  }
}

// ---------- Inicijalizacija ----------

async function init(): Promise<void> {
  initModals();
  initEdit();

  // Karta
  const { refreshMgrs } = bindCoordinateInputs({
    latEl: $input('lat'),
    lngEl: $input('lng'),
    mgrsEl: $input('mgrsInput'),
    onChange: () => {
      const lat = parseFloat($input('lat').value);
      const lng = parseFloat($input('lng').value);
      if (isValidLatLng(lat, lng)) previewLocation(lat, lng);
    }
  });

  await initMap({
    onPick: (lat, lng) => {
      $input('lat').value = lat.toFixed(6);
      $input('lng').value = lng.toFixed(6);
      refreshMgrs();
    },
    onDetails: (id) => { void openDetails(id); }
  });

  // Tabovi
  $('tabMapBtn').addEventListener('click', () => switchTab('map-view'));
  $('tabAddBtn').addEventListener('click', () => switchTab('add-view'));
  $('tabListBtn').addEventListener('click', () => switchTab('list-view'));

  // GPS: greška se prikazuje u statusu; ne smije ostati neuhvaćen rejection
  const readGps = async (announce: boolean): Promise<void> => {
    try {
      const fix = await getCurrentLocation({
        onUpdate: (f) => {
          refreshMgrs();
          previewLocation(f.lat, f.lng);
        }
      });
      if (announce) showToast(`GPS očitan (~${Math.round(fix.accuracy)} m). Dodirnite "Dodaj" za unos.`, 'success', 4000);
    } catch (err) {
      const message = (err as Error | null)?.message;
      if (message !== 'cancelled') {
        console.warn('GPS:', err);
        if (announce) showToast($('gpsStatus').textContent || 'GPS očitanje nije uspjelo.', 'error', 4500);
      }
    }
  };
  $('gpsBtn').addEventListener('click', () => { void readGps(false); });
  // Plutajuće dugme na karti (mobitel): rezultat se javlja porukom jer je forma sakrivena
  $('mapGpsBtn').addEventListener('click', () => { void readGps(true); });

  $('recordBtn').addEventListener('click', () => { void toggleRecording(); });
  $('exportGeoJsonBtn').addEventListener('click', () => { void exportGeoJSON(); });
  $('exportCsvBtn').addEventListener('click', () => { void exportCSV(); });
  $form('locationForm').addEventListener('submit', (e) => { void handleAddSubmit(e); });

  const rerenderList = debounce(() => { void renderListView(); }, 200);
  $('searchInput').addEventListener('input', rerenderList);
  $('sortSelect').addEventListener('change', () => { void renderListView(); });

  // Nakon sinhronizacije (preuzimanje sa drugog uređaja, medija i sl.) osvježi prikaz
  window.addEventListener(DATA_CHANGED_EVENT, () => { void refreshViews(); });

  // Veza: sinhronizacija kad se vrati internet
  window.addEventListener('online', () => {
    if (isUnlocked()) syncLocationsWithCloud({ silent: true, force: false }).catch(() => {});
  });

  // Supabase događaji (callback je već odgođen u supabase.js)
  onAuthStateChange(async (event) => {
    if (event === 'PASSWORD_RECOVERY') {
      await handlePasswordRecovery();
    } else if (event === 'SIGNED_OUT') {
      await checkAuthStatus();
    } else if (event === 'SIGNED_IN' || event === 'INITIAL_SESSION') {
      if (!isAuthBusy()) await checkAuthStatus();
    } else if (event === 'TOKEN_REFRESHED' && isUnlocked()) {
      syncLocationsWithCloud({ silent: true, force: false }).catch(() => {});
    }
  });

  await initAuth();
}

init().catch((err) => {
  console.error('Pokretanje aplikacije nije uspjelo:', err);
  showToast('Greška pri pokretanju aplikacije. Osvježite stranicu.', 'error', 8000);
});
