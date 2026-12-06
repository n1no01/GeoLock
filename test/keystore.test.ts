import { describe, it, expect, beforeEach } from 'vitest';
import { saveRemembered, loadRemembered, clearRemembered } from '../src/keystore.js';
import { generateDataKey, encryptText, decryptText } from '../src/crypto.js';

describe('keystore ("Zapamti me")', () => {
  beforeEach(async () => { await clearRemembered(); });

  it('prazno dok ništa nije sačuvano', async () => {
    expect(await loadRemembered()).toBeNull();
  });

  it('sačuvan ključ je neizvlačiv, ali dešifruje podatke šifrovane originalnim ključem', async () => {
    const dek = await generateDataKey();
    const cipher = await encryptText('tajna', dek);
    await saveRemembered('user-1', dek);

    const rec = await loadRemembered();
    expect(rec?.userId).toBe('user-1');
    expect(rec?.key.extractable).toBe(false);
    await expect(crypto.subtle.exportKey('raw', rec!.key)).rejects.toThrow();
    expect(await decryptText(cipher, rec!.key)).toBe('tajna');
  });

  it('clearRemembered briše ključ', async () => {
    await saveRemembered('user-1', await generateDataKey());
    await clearRemembered();
    expect(await loadRemembered()).toBeNull();
  });
});
