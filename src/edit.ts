// Izmjena postojeće lokacije. Ovo je JEDINA implementacija (ranije su postojale dvije kopije u
// app.js i ui.js sa odvojenim stanjem, zbog čega je svako čuvanje brisalo postojeće priloge).

import { getLocation, putLocation } from './db.js';
import {
  openModalElement, closeModal, registerEditHandler, refreshViews
} from './ui.js';
import { syncLocationsWithCloud } from './sync.js';
import { getMediaUrl, compressImage, assertDocumentSize } from './media.js';
import { bindCoordinateInputs, toMgrs } from './coords.js';
import { isValidLatLng, uuid } from './utils.js';
import { showToast } from './toast.js';
import { $, $input, $textarea, $maybe } from './dom.js';
import type { Location, DocumentRef, NewMedia } from './types.js';

// Stanje izmjene — jedno mjesto, bez duplikata
interface EditState {
  original: Location;
  images: string[];
  documents: DocumentRef[];
  removedIds: Set<string>;
}

let state: EditState | null = null;

export function initEdit(): void {
  registerEditHandler(openEditModal);

  bindCoordinateInputs({
    latEl: $maybe<HTMLInputElement>('editLat'),
    lngEl: $maybe<HTMLInputElement>('editLng'),
    mgrsEl: $maybe<HTMLInputElement>('editMgrsInput')
  });

  $maybe('editForm')?.addEventListener('submit', (e) => { void handleEditSubmit(e); });
}

export async function openEditModal(id: string): Promise<void> {
  const found = await getLocation(id);
  if (!found) return;
  if (found.undecryptable || found.lat === null || found.lng === null) {
    showToast('Zapis nije moguće urediti jer ga nije moguće dešifrovati.', 'error');
    return;
  }

  const loc: Location = { ...found, lat: found.lat, lng: found.lng };
  state = {
    original: loc,
    images: [...loc.images],
    documents: loc.documents.map((d) => ({ ...d })),
    removedIds: new Set()
  };

  $input('editId').value = loc.id;
  $input('editLat').value = String(loc.lat);
  $input('editLng').value = String(loc.lng);
  $input('editMgrsInput').value = toMgrs(loc.lat, loc.lng) ?? '';
  $input('editTitle').value = loc.title;
  $textarea('editDescription').value = loc.description || '';
  $input('editNewImages').value = '';
  $input('editNewDocs').value = '';

  renderGallery();
  renderDocs();
  openModalElement('editModal');
}

function renderGallery(): void {
  if (!state) return;
  const current = state;
  const gallery = $('editExistingGallery');
  gallery.replaceChildren();
  if (current.images.length === 0) {
    const p = document.createElement('span');
    p.className = 'muted';
    p.textContent = 'Nema slika.';
    gallery.append(p);
    return;
  }

  for (const mediaId of current.images) {
    const item = document.createElement('div');
    item.className = 'gallery-item';

    const img = document.createElement('img');
    img.alt = 'Postojeća fotografija';
    getMediaUrl(mediaId).then((url) => { if (url) img.src = url; }).catch(() => { img.alt = 'Slika nije dostupna'; });

    const del = document.createElement('button');
    del.type = 'button';
    del.className = 'delete-img-btn';
    del.textContent = '×';
    del.setAttribute('aria-label', 'Ukloni fotografiju');
    del.addEventListener('click', () => {
      current.images = current.images.filter((id) => id !== mediaId);
      current.removedIds.add(mediaId);
      renderGallery();
    });

    item.append(img, del);
    gallery.append(item);
  }
}

function renderDocs(): void {
  if (!state) return;
  const current = state;
  const container = $('editExistingDocs');
  container.replaceChildren();
  if (current.documents.length === 0) {
    const span = document.createElement('span');
    span.className = 'muted';
    span.textContent = 'Nema priloženih dokumenata.';
    container.append(span);
    return;
  }

  for (const doc of current.documents) {
    const row = document.createElement('div');
    row.className = 'edit-doc-row';

    const name = document.createElement('span');
    name.className = 'edit-doc-name';
    name.textContent = doc.name;

    const del = document.createElement('button');
    del.type = 'button';
    del.className = 'btn btn-danger btn-small';
    del.textContent = '×';
    del.setAttribute('aria-label', `Ukloni dokument ${doc.name}`);
    del.addEventListener('click', () => {
      current.documents = current.documents.filter((d) => d.id !== doc.id);
      current.removedIds.add(doc.id);
      renderDocs();
    });

    row.append(name, del);
    container.append(row);
  }
}

async function handleEditSubmit(e: Event): Promise<void> {
  e.preventDefault();
  if (!state) return;
  const current = state;

  const submitBtn = (e.target as HTMLFormElement).querySelector<HTMLButtonElement>('button[type="submit"]');
  const lat = parseFloat($input('editLat').value);
  const lng = parseFloat($input('editLng').value);
  const title = $input('editTitle').value.trim();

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
    const original = current.original;
    const locationId = original.id;
    const addMedia: NewMedia[] = [];
    const newImageIds: string[] = [];
    const newDocs: DocumentRef[] = [];

    for (const file of Array.from($input('editNewImages').files ?? [])) {
      const blob = await compressImage(file);
      const id = uuid();
      addMedia.push({ id, locationId, mime: 'image/jpeg', blob });
      newImageIds.push(id);
    }
    for (const file of Array.from($input('editNewDocs').files ?? [])) {
      assertDocumentSize(file);
      const id = uuid();
      addMedia.push({ id, locationId, mime: file.type || 'application/octet-stream', blob: file });
      newDocs.push({ id, name: file.name });
    }

    const coordsChanged = lat !== original.lat || lng !== original.lng;

    await putLocation({
      id: locationId,
      title,
      description: $textarea('editDescription').value,
      lat,
      lng,
      accuracy: coordsChanged ? null : original.accuracy,
      createdAt: original.createdAt, // vrijeme prvobitnog zapisa se čuva
      updatedAt: new Date().toISOString(),
      images: [...current.images, ...newImageIds],
      audio: original.audio,
      documents: [...current.documents, ...newDocs]
    }, { addMedia, removeMediaIds: [...current.removedIds] });

    closeModal('editModal');
    state = null;
    showToast('Izmjena sačuvana!', 'success');
    await refreshViews();
    syncLocationsWithCloud({ silent: true }).catch(() => {});
  } catch (err) {
    console.error('Greška pri izmjeni lokacije:', err);
    const e2 = err as { name?: string; message?: string } | null;
    showToast(e2?.name === 'QuotaExceededError'
      ? 'Nema dovoljno slobodnog prostora na uređaju.'
      : (e2?.message || 'Greška pri spremanju izmjena.'), 'error');
  } finally {
    if (submitBtn) submitBtn.disabled = false;
  }
}
