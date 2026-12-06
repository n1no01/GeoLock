# GeoLock

Offline-first PWA za terensku evidenciju lokacija: GPS i karta, MGRS koordinate, fotografije,
glasovne bilješke, dokumenti i DOCX/CSV/GeoJSON izvoz. Svi osjetljivi podaci se šifruju **na uređaju**
prije spremanja i prije slanja u cloud (Supabase), pa server nikad ne vidi naslove, opise, koordinate ni priloge.

## Pokretanje

```bash
npm install
npm run dev        # razvoj
npm run build      # produkcijski build u dist/
npm run typecheck  # TypeScript (strict)
npm run lint       # ESLint (typescript-eslint)
npm test           # jedinični testovi (Vitest)
```

Zahtijeva Node ≥ 20.19.

### Konfiguracija

Kopirajte `.env.example` u `.env` i postavite vlastiti Supabase projekat
(`VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY`). Ako se izostave, koriste se zadane vrijednosti iz
`src/supabase.ts`. Anon ključ je javan po dizajnu — zaštitu daju RLS politike.

### Postavljanje Supabase backenda (obavezno)

U **SQL Editoru** pokrenite [`supabase/schema.sql`](supabase/schema.sql). Skripta je idempotentna i:

- kreira/nadograđuje tabele `locations` (nova kolona `meta`, `id` postaje `text`) i `user_keys`,
- uključuje **RLS** s politikama „samo vlastiti redovi“,
- postavlja bucket `location-images` na **privatan** i dodaje storage politike po korisničkom folderu.

Nakon pokretanja provjerite da ne postoje starije, šire politike (npr. javno čitanje bucketa)
koje bi poništile nove. Bez ove skripte sinhronizacija neće raditi.

## Model šifrovanja

| Element | Rješenje |
|---|---|
| Šifra podataka | AES-256-GCM (WebCrypto), nasumični 12-bajtni IV, format `v1:<base64>` |
| Ključ za podatke (DEK) | Nasumičan; **nikad se ne zapisuje u localStorage**. Živi u memoriji, a uz „Zapamti me“ (zadano) i kao *neizvlačiv* WebCrypto ključ u IndexedDB-u (`src/keystore.ts`), da se lozinka ne traži pri svakom otvaranju |
| Zaštita DEK-a | Omotan ključem iz lozinke (PBKDF2-SHA256, 600 000 iteracija, nasumični salt) |
| Recovery | Pri prvoj prijavi generiše se recovery ključ (32 bajta, Base32). Drugi omot DEK-a |
| Promjena lozinke | Samo se ponovo omota isti DEK — podaci ostaju čitljivi |
| Lokalna baza | IndexedDB zapisi i mediji su šifrovani u mirovanju |
| Biometrija | WebAuthn **PRF** ekstenzija: ključ za omatanje izvodi sam autentifikator nakon biometrijske provjere. Ako uređaj ne podržava PRF, biometrija se ne nudi |
| Cloud | Server čuva samo šifrate i omotane ključeve (`user_keys`); mediji u privatnom bucketu |

**Posljedice koje treba znati**

- **Zapamti me (zadano):** aplikacija se otvara otključana i ne zaključava se sama. Dugme 🔒 u zaglavlju, odjava, promjena računa i „počni iznova“ brišu zapamćeni ključ. Svako ko ima pristup otključanom pregledniku na tom uređaju može otvoriti podatke, pa na dijeljenim uređajima isključite tu opciju pri prijavi.
- **Bez „Zapamti me“:** ključ je samo u memoriji; nakon osvježavanja stranice traži se lozinka (ili biometrija), a aplikacija se zaključava i nakon 15 min u pozadini.
- Promjena lozinke, novi recovery ključ i uključivanje biometrije traže lozinku jednom, jer zapamćeni ključ ne može biti izvučen.
- **Bez lozinke i recovery ključa podaci se ne mogu povratiti.** To je cijena end-to-end enkripcije.
- Odjava ne briše lokalne podatke, ali oni ostaju šifrovani. Prijava drugim računom na istom uređaju traži potvrdu i briše lokalne podatke prethodnog računa.

### Migracija sa verzije 1.0

Pri prvoj prijavi nove verzije lozinkom:

1. ključevi koje je stara verzija držala u plain tekstu (`terenska_secret_key`, `bio_vault_key`, …) se brišu iz localStorage-a;
2. nesinhronizovani lokalni zapisi se pretvaraju u šifrovani format (ne gube se);
3. zapisi u cloudu šifrovani starim algoritmom (CryptoJS) se dešifruju, ponovo šifruju novim formatom i šalju natrag; stari fajlovi u storage-u se brišu.

Stari biometrijski unos ne radi (nije bio siguran) — ponovo ga omogućite u ⚙️ Sigurnost.

## Struktura

```
src/              TypeScript (strict), ulazna tačka je app.ts
  app.ts        forma za unos, inicijalizacija
  auth.ts       prijava / otključavanje / recovery / zaključavanje / odjava
  crypto.ts     WebCrypto primitivi, DEK wrapping, podrška za stari format
  keystore.ts   „Zapamti me“: neizvlačiv DEK u IndexedDB-u
  keyring.ts    DEK: kreiranje, otključavanje, recovery, promjena lozinke
  biometrics.ts WebAuthn PRF
  db.ts         šifrovani IndexedDB (lokacije + mediji kao Blob)
  sync.ts       sinhronizacija (mutex, stabilne putanje, brisanje fajlova)
  edit.ts       izmjena lokacije (jedina implementacija)
  ui.ts         lista, detalji, modali, dijalozi
  map.ts        Leaflet + klasteri
  gps.ts        watchPosition do ciljane preciznosti
  types.ts      zajednički tipovi (Location, MediaRecord, KeyringRecord…)
  dom.ts        tipizirani pristup elementima ($, $input, …)
  audio.ts, export.ts, media.ts, coords.ts, utils.ts, toast.ts
supabase/schema.sql   šema + RLS + storage politike
test/                 Vitest testovi (kripto, baza, pomoćne funkcije), također TypeScript
e2e/                  end-to-end test u pravom pregledniku (opcionalno)
```

## Testovi

`npm test` pokriva kriptografiju (uključujući otkrivanje izmjene šifrata i wrapping ključeva),
lokalnu bazu (šifrovanje u mirovanju, regresija: izmjena lokacije ne briše priloge, zaštita od
prepisivanja nesinhronizovanih izmjena, migracija) i pomoćne funkcije (CSV injection, MGRS…).

Opcioni E2E test pokreće pravi Chromium s lažnim Supabase backendom u memoriji i provjerava šta
server zaista vidi:

```bash
npm i --no-save playwright && npx playwright install chromium
npm run build && npm run e2e
```

## Offline karte

Pločice se keširaju (service worker) do 500 po sloju. Masovno unaprijed preuzimanje OpenStreetMap pločica
krši njihovu [tile politiku](https://operations.osmfoundation.org/policies/tiles/); za ozbiljan offline rad
koristite vlastiti ili komercijalni tile izvor.

## Licenca

ISC
