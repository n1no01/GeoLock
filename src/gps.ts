import { centerMap, addGpsCircle } from './map.js';
import { $input, $maybe } from './dom.js';

export interface GpsFix {
  lat: number;
  lng: number;
  accuracy: number;
}

export interface GpsOptions {
  onUpdate?: (fix: GpsFix) => void;
  targetAccuracy?: number;
  maxWait?: number;
}

// Ciljana preciznost: čim je očitanje bolje od ovoga, praćenje staje.
const TARGET_ACCURACY_M = 10;
const MAX_WAIT_MS = 25_000;
const POOR_ACCURACY_M = 50;

let lastFix: GpsFix | null = null; // zadnje prihvaćeno očitanje
let cancelActive: (() => void) | null = null;

export function getLastFix(): GpsFix | null { return lastFix; }
export function clearLastFix(): void { lastFix = null; }

/** Da li se vrijednosti u poljima i dalje poklapaju sa GPS očitanjem (korisnik ih nije ručno mijenjao). */
export function fixMatches(lat: number, lng: number): boolean {
  return !!lastFix
    && lat.toFixed(6) === lastFix.lat.toFixed(6)
    && lng.toFixed(6) === lastFix.lng.toFixed(6);
}

function describeError(err: unknown): string {
  const code = (err as GeolocationPositionError | undefined)?.code;
  if (code === 1) return 'Pristup lokaciji je odbijen. Dozvolite ga u postavkama preglednika.';
  if (code === 2) return 'GPS signal nedostupan.';
  return 'GPS očitanje nije uspjelo (istek vremena).';
}

/**
 * Prati satelite dok preciznost ne padne ispod cilja (ili do isteka vremena) i zadržava
 * NAJBOLJE očitanje. Ranije se uzimala prva (često gruba Wi-Fi/toranj) pozicija.
 * @param onUpdate  poziva se pri svakom poboljšanju (da UI osvježi MGRS/pregled)
 */
export function getCurrentLocation(
  { onUpdate, targetAccuracy = TARGET_ACCURACY_M, maxWait = MAX_WAIT_MS }: GpsOptions = {}
): Promise<GpsFix> {
  return new Promise<GpsFix>((resolve, reject) => {
    const status = $maybe('gpsStatus');
    const setStatus = (text: string, state = ''): void => {
      if (!status) return;
      status.textContent = text;
      status.dataset.state = state;
    };

    if (!navigator.geolocation) {
      setStatus('GPS nije podržan na ovom uređaju.');
      reject(new Error('Geolocation not supported'));
      return;
    }

    cancelActive?.(); // ponovni klik prekida prethodno praćenje

    let best: GpsFix | null = null;
    let finished = false;
    let watchId = -1;
    // eslint-disable-next-line prefer-const -- dodjeljuje se nakon definicije finish()
    let timer: ReturnType<typeof setTimeout> | undefined;

    const finish = (err?: unknown): void => {
      if (finished) return;
      finished = true;
      navigator.geolocation.clearWatch(watchId);
      if (timer !== undefined) clearTimeout(timer);
      cancelActive = null;

      if (best) {
        const acc = Math.round(best.accuracy);
        setStatus(best.accuracy > POOR_ACCURACY_M
          ? `GPS očitan, ali slaba preciznost (~${acc} m). Pokušajte na otvorenom.`
          : `GPS očitan (preciznost: ~${acc} m)`, best.accuracy > POOR_ACCURACY_M ? 'warn' : '');
        resolve(best);
      } else {
        setStatus(describeError(err), 'error');
        reject(err ?? new Error('GPS timeout'));
      }
    };
    cancelActive = () => finish(new Error('cancelled'));

    setStatus('Tražim GPS signal…', 'busy');

    watchId = navigator.geolocation.watchPosition(
      (pos) => {
        const accuracy = pos.coords.accuracy;
        if (!best || accuracy < best.accuracy) {
          const first = best === null;
          best = {
            lat: parseFloat(pos.coords.latitude.toFixed(6)),
            lng: parseFloat(pos.coords.longitude.toFixed(6)),
            accuracy
          };
          lastFix = best;

          $input('lat').value = String(best.lat);
          $input('lng').value = String(best.lng);
          if (first) centerMap(best.lat, best.lng, 16);
          addGpsCircle(best.lat, best.lng, accuracy);
          onUpdate?.(best);
          setStatus(`Preciznost ~${Math.round(accuracy)} m (cilj ≤ ${targetAccuracy} m)…`, 'busy');
        }
        if (accuracy <= targetAccuracy) finish();
      },
      (err) => {
        // Istek vremena pojedinačnog očitanja nije fatalan ako već imamo neko očitanje
        if (!best || err.code === 1) finish(err);
      },
      { enableHighAccuracy: true, timeout: maxWait, maximumAge: 0 }
    );

    timer = setTimeout(() => finish(new Error('GPS timeout')), maxWait);
  });
}
