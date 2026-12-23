// Guarda el proyecto en el navegador (IndexedDB) para no perder nada al recargar.
const DB = 'brote-voces', ST = 'datos';
let dbp = null;

function db() {
  if (!dbp) {
    dbp = new Promise((res, rej) => {
      const r = indexedDB.open(DB, 1);
      r.onupgradeneeded = () => r.result.createObjectStore(ST);
      r.onsuccess = () => res(r.result);
      r.onerror = () => rej(r.error);
    });
  }
  return dbp;
}

function req(mode, fn) {
  return db().then((d) => new Promise((res, rej) => {
    const tx = d.transaction(ST, mode);
    const r = fn(tx.objectStore(ST));
    tx.oncomplete = () => res(r && r.result);
    tx.onerror = () => rej(tx.error);
    tx.onabort = () => rej(tx.error);
  }));
}

export const get = (k) => req('readonly', (s) => s.get(k));
export const set = (k, v) => req('readwrite', (s) => s.put(v, k));
export const del = (k) => req('readwrite', (s) => s.delete(k));
export const clear = () => req('readwrite', (s) => s.clear());
export const keys = () => req('readonly', (s) => s.getAllKeys());
