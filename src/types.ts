// Zajednički tipovi podataka.

/** Dokument priložen lokaciji: sadržaj je u šifrovanom mediju sa tim ID-em. */
export interface DocumentRef {
  id: string;
  name: string;
}

/** Lokacija kakvu vidi aplikacija (dešifrovana). */
export interface Location {
  id: string;
  title: string;
  description: string;
  lat: number;
  lng: number;
  /** Preciznost GPS očitanja u metrima; null ako su koordinate unesene ručno. */
  accuracy: number | null;
  createdAt: string;
  updatedAt: string;
  /** ID-evi medija (slike). */
  images: string[];
  /** ID medija (audio) ili null. */
  audio: string | null;
  documents: DocumentRef[];
  /** Samo za migraciju sa starog formata: putanje starih fajlova u storage-u koje treba obrisati. */
  legacyPaths?: string[];
}

/** Lokacija koja se snima: vremena su opcionalna (db ih popuni). */
export type LocationInput = Omit<Location, 'createdAt' | 'updatedAt'> & {
  createdAt?: string;
  updatedAt?: string;
};

/**
 * Lokacija iz lokalne baze. Zapis koji se ne može dešifrovati (drugi ključ) vraća se sa
 * `undecryptable: true` i bez koordinata.
 */
export type PublicLocation = Omit<Location, 'lat' | 'lng'> & {
  lat: number | null;
  lng: number | null;
  synced: boolean;
  undecryptable?: boolean;
};

/** Novi medij koji tek treba sačuvati (šifruje se u db sloju). */
export interface NewMedia {
  id: string;
  locationId: string;
  mime: string;
  blob: Blob;
}

/** Zapis medija u IndexedDB-u. `bytes` je šifrovano (IV || ciphertext), null dok nije preuzeto. */
export interface MediaRecord {
  id: string;
  locationId: string;
  mime: string;
  bytes: Uint8Array<ArrayBuffer> | null;
  missing: 0 | 1;
  uploaded: boolean;
  path: string | null;
}

/** Medij u obliku u kojem dolazi sa clouda (prije upisa u bazu). */
export interface CloudMedia {
  id: string;
  locationId: string;
  mime: string;
  bytes: Uint8Array<ArrayBuffer> | null;
  uploaded: boolean;
  path: string | null;
}

/** Omotani ključ za šifrovanje (lokalno i u cloudu). */
export interface KeyringRecord {
  version: 1;
  userId: string;
  email: string;
  salt: string;
  iterations: number;
  wrappedPassword: string;
  wrappedRecovery: string;
}

/** Red tabele user_keys. */
export interface CloudKeyRow {
  user_id: string;
  salt: string;
  iterations: number;
  wrapped_dek: string;
  recovery_wrapped_dek: string;
  updated_at?: string;
}

/** Red tabele locations (sva osjetljiva polja su šifrati ili, kod stare verzije, CryptoJS šifrati). */
export interface CloudLocationRow {
  id: string;
  user_id: string;
  title: string;
  description: string;
  lat: string;
  lng: string;
  images_urls: string[] | null;
  audio_url: string | null;
  documents_data: { name: string; data: string }[] | null;
  meta: string | null;
  timestamp: string;
}

/** Šifrovani sadržaj `meta` kolone. */
export interface CloudMeta {
  accuracy?: number | null;
  createdAt?: string;
  updatedAt?: string;
  mimes?: Record<string, string>;
}

/** Rezultat jedne sinhronizacije. */
export interface SyncStats {
  uploaded: number;
  downloaded: number;
  removed: number;
  errors: number;
  skipped: number;
  legacy: number;
}
