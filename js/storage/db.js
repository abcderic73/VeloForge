// ============================================================================
// IndexedDB Storage Layer (settings, custom workouts, ride history)
// ============================================================================

import { DEFAULT_SETTINGS } from '../config.js';

const DB_NAME = 'veloforge_db';
const DB_VERSION = 2;

class StorageDB {
  constructor() {
    this.db = null;
  }

  async open() {
    if (this.db) return this.db;
    return new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = (e) => {
        const db = e.target.result;
        if (!db.objectStoreNames.contains('settings')) {
          db.createObjectStore('settings', { keyPath: 'key' });
        }
        if (!db.objectStoreNames.contains('workouts')) {
          db.createObjectStore('workouts', { keyPath: 'id' });
        }
        if (!db.objectStoreNames.contains('rides')) {
          const store = db.createObjectStore('rides', { keyPath: 'id' });
          store.createIndex('startedAt', 'startedAt', { unique: false });
        }
        if (!db.objectStoreNames.contains('routes')) {
          db.createObjectStore('routes', { keyPath: 'id' });
        }
      };
      req.onsuccess = () => {
        this.db = req.result;
        resolve(this.db);
      };
      req.onerror = () => reject(req.error);
    });
  }

  async tx(storeName, mode, fn) {
    const db = await this.open();
    return new Promise((resolve, reject) => {
      const transaction = db.transaction(storeName, mode);
      const store = transaction.objectStore(storeName);
      const result = fn(store);
      transaction.oncomplete = () => resolve(result?.result ?? result);
      transaction.onerror = () => reject(transaction.error);
    });
  }

  // ---- Settings ----
  async getSettings() {
    const db = await this.open();
    return new Promise((resolve, reject) => {
      const req = db.transaction('settings', 'readonly').objectStore('settings').get('athlete');
      req.onsuccess = () => {
        resolve({ ...DEFAULT_SETTINGS, ...(req.result?.value || {}) });
      };
      req.onerror = () => reject(req.error);
    });
  }

  async saveSettings(settings) {
    return this.tx('settings', 'readwrite', (store) =>
      store.put({ key: 'athlete', value: { ...DEFAULT_SETTINGS, ...settings } })
    );
  }

  // ---- Custom Workouts ----
  async getWorkouts() {
    const db = await this.open();
    return new Promise((resolve, reject) => {
      const req = db.transaction('workouts', 'readonly').objectStore('workouts').getAll();
      req.onsuccess = () => resolve(req.result || []);
      req.onerror = () => reject(req.error);
    });
  }

  async saveWorkout(workout) {
    return this.tx('workouts', 'readwrite', (store) => store.put(workout));
  }

  async deleteWorkout(id) {
    return this.tx('workouts', 'readwrite', (store) => store.delete(id));
  }

  // ---- Rides ----
  async getRides() {
    const db = await this.open();
    return new Promise((resolve, reject) => {
      const req = db.transaction('rides', 'readonly').objectStore('rides').getAll();
      req.onsuccess = () => {
        const list = (req.result || []).sort((a, b) => b.startedAt - a.startedAt);
        resolve(list);
      };
      req.onerror = () => reject(req.error);
    });
  }

  async saveRide(ride) {
    return this.tx('rides', 'readwrite', (store) => store.put(ride));
  }

  async deleteRide(id) {
    return this.tx('rides', 'readwrite', (store) => store.delete(id));
  }

  // ---- Custom GPX Routes ----
  async getRoutes() {
    const db = await this.open();
    return new Promise((resolve, reject) => {
      const req = db.transaction('routes', 'readonly').objectStore('routes').getAll();
      req.onsuccess = () => resolve(req.result || []);
      req.onerror = () => reject(req.error);
    });
  }

  async saveRoute(route) {
    return this.tx('routes', 'readwrite', (store) => store.put(route));
  }

  async deleteRoute(id) {
    return this.tx('routes', 'readwrite', (store) => store.delete(id));
  }

  // ---- Full Backup Export / Import ----
  async exportBackup() {
    const [settings, workouts, rides, routes] = await Promise.all([
      this.getSettings(),
      this.getWorkouts(),
      this.getRides(),
      this.getRoutes(),
    ]);
    return {
      app: 'VeloForge',
      version: 2,
      exportedAt: new Date().toISOString(),
      settings,
      workouts,
      rides,
      routes,
    };
  }

  async importBackup(data) {
    if (!data || data.app !== 'VeloForge') {
      throw new Error('Invalid VeloForge backup file.');
    }
    if (data.settings) await this.saveSettings(data.settings);
    if (Array.isArray(data.workouts)) {
      for (const w of data.workouts) {
        if (w.id && !w.builtin) await this.saveWorkout(w);
      }
    }
    if (Array.isArray(data.rides)) {
      for (const r of data.rides) {
        if (r.id) await this.saveRide(r);
      }
    }
    if (Array.isArray(data.routes)) {
      for (const rt of data.routes) {
        if (rt.id && !rt.builtin) await this.saveRoute(rt);
      }
    }
  }
}

export const db = new StorageDB();
