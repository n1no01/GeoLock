// Tipizirani pristup elementima. Za razliku od document.getElementById ovo BACA grešku ako element
// ne postoji, pa pogrešan ID ispadne odmah pri pokretanju umjesto tihog "null" kasnije.

export function $<T extends HTMLElement = HTMLElement>(id: string): T {
  const el = document.getElementById(id);
  if (!el) throw new Error(`Element #${id} ne postoji u index.html.`);
  return el as T;
}

export const $input = (id: string): HTMLInputElement => $<HTMLInputElement>(id);
export const $textarea = (id: string): HTMLTextAreaElement => $<HTMLTextAreaElement>(id);
export const $select = (id: string): HTMLSelectElement => $<HTMLSelectElement>(id);
export const $button = (id: string): HTMLButtonElement => $<HTMLButtonElement>(id);
export const $form = (id: string): HTMLFormElement => $<HTMLFormElement>(id);
export const $img = (id: string): HTMLImageElement => $<HTMLImageElement>(id);
export const $audio = (id: string): HTMLAudioElement => $<HTMLAudioElement>(id);

/** Kao $, ali vraća null umjesto greške (za elemente koji su stvarno opcionalni). */
export function $maybe<T extends HTMLElement = HTMLElement>(id: string): T | null {
  return document.getElementById(id) as T | null;
}
