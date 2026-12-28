// ============================================================================
// IndexedDB Storage Layer (settings, custom workouts, ride history, plans)
// ============================================================================

import { DEFAULT_SETTINGS } from '../config.js';

const DB_NAME = 'veloforge_db';
const DB_VERSION = 3;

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
        if (!db.objectStoreNames.contains('plans')) {
          db.createObjectStore('plans', { keyPath: 'id' });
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

  async resetSettings() {
    return this.tx('settings', 'readwrite', (store) => store.delete('athlete'));
  }

  // ---- Custom Workouts ----
  async getWorkouts() {
    const db = await this.open();
    return new Promise((resolve, reject) => {
      const req = db.transaction('workouts', 'readonly').objectStore('workouts').getAll();
      req.onsuccess = () => resolve((req.result || []).filter((w) => w && !w.deleted));
      req.onerror = () => reject(req.error);
    });
  }

  async saveWorkout(workout) {
    await this.clearCloudTombstone('workouts', workout?.id);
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
        const list = (req.result || [])
          .filter((r) => r && !r.deleted)
          .sort((a, b) => b.startedAt - a.startedAt);
        resolve(list);
      };
      req.onerror = () => reject(req.error);
    });
  }

  async saveRide(ride) {
    await this.clearCloudTombstone('rides', ride?.id);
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
      req.onsuccess = () => resolve((req.result || []).filter((rt) => rt && !rt.deleted));
      req.onerror = () => reject(req.error);
    });
  }

  async saveRoute(route) {
    await this.clearCloudTombstone('routes', route?.id);
    return this.tx('routes', 'readwrite', (store) => store.put(route));
  }

  async deleteRoute(id) {
    return this.tx('routes', 'readwrite', (store) => store.delete(id));
  }

  // ---- Adaptive Training Plans ----
  async getPlans() {
    const db = await this.open();
    if (!db.objectStoreNames.contains('plans')) return [];
    return new Promise((resolve, reject) => {
      const req = db.transaction('plans', 'readonly').objectStore('plans').getAll();
      req.onsuccess = () => {
        const list = (req.result || [])
          .filter((p) => p && !p.deleted)
          .sort((a, b) => Number(b.updatedAt || b.createdAt || 0) - Number(a.updatedAt || a.createdAt || 0));
        resolve(list);
      };
      req.onerror = () => reject(req.error);
    });
  }

  async savePlan(plan) {
    await this.clearCloudTombstone('plans', plan?.id);
    return this.tx('plans', 'readwrite', (store) => store.put(plan));
  }

  async deletePlan(id) {
    return this.tx('plans', 'readwrite', (store) => store.delete(id));
  }

  // ---- Athlete Training Profile (Progression Levels & PMC Snapshot) ----
  async getTrainingProfile() {
    const db = await this.open();
    return new Promise((resolve, reject) => {
      const req = db.transaction('settings', 'readonly').objectStore('settings').get('training_profile');
      req.onsuccess = () => resolve(req.result?.value || null);
      req.onerror = () => reject(req.error);
    });
  }

  async saveTrainingProfile(profile) {
    return this.tx('settings', 'readwrite', (store) =>
      store.put({ key: 'training_profile', value: profile })
    );
  }

  async resetTrainingProfile() {
    return this.tx('settings', 'readwrite', (store) => store.delete('training_profile'));
  }

  // ---- Active Ride Autosave Draft (crash / reload recovery) ----
  async getActiveRideDraft() {
    const db = await this.open();
    return new Promise((resolve, reject) => {
      const req = db.transaction('settings', 'readonly').objectStore('settings').get('active_ride_draft');
      req.onsuccess = () => resolve(req.result?.value || null);
      req.onerror = () => reject(req.error);
    });
  }

  async saveActiveRideDraft(draft) {
    return this.tx('settings', 'readwrite', (store) =>
      store.put({ key: 'active_ride_draft', value: draft })
    );
  }

  async clearActiveRideDraft() {
    return this.tx('settings', 'readwrite', (store) => store.delete('active_ride_draft'));
  }

  // ---- Cloud Sync Deletion Tombstones (prevents deleted items resurrecting across devices) ----
  async getCloudTombstones() {
    const db = await this.open();
    return new Promise((resolve, reject) => {
      const req = db.transaction('settings', 'readonly').objectStore('settings').get('cloud_tombstones');
      req.onsuccess = () => {
        const val = req.result?.value || {};
        resolve({
          workouts: { ...(val.workouts || {}) },
          routes: { ...(val.routes || {}) },
          rides: { ...(val.rides || {}) },
          plans: { ...(val.plans || {}) },
        });
      };
      req.onerror = () => reject(req.error);
    });
  }

  async saveCloudTombstones(tombstones) {
    const normalized = {
      workouts: { ...(tombstones?.workouts || {}) },
      routes: { ...(tombstones?.routes || {}) },
      rides: { ...(tombstones?.rides || {}) },
      plans: { ...(tombstones?.plans || {}) },
    };
    return this.tx('settings', 'readwrite', (store) =>
      store.put({ key: 'cloud_tombstones', value: normalized })
    );
  }

  async recordCloudTombstone(collectionName, id, deletedAt = Date.now()) {
    if (!id || !['workouts', 'routes', 'rides', 'plans'].includes(collectionName)) return;
    const current = await this.getCloudTombstones();
    current[collectionName][id] = Math.max(Number(current[collectionName][id] || 0), Number(deletedAt) || Date.now());
    await this.saveCloudTombstones(current);
  }

  async clearCloudTombstone(collectionName, id) {
    if (!id || !['workouts', 'routes', 'rides', 'plans'].includes(collectionName)) return;
    const current = await this.getCloudTombstones();
    if (Object.prototype.hasOwnProperty.call(current[collectionName], id)) {
      delete current[collectionName][id];
      await this.saveCloudTombstones(current);
    }
  }

  // ---- Full Backup Export / Import ----
  async exportBackup() {
    const [settings, workouts, rides, routes, plans, trainingProfile] = await Promise.all([
      this.getSettings(),
      this.getWorkouts(),
      this.getRides(),
      this.getRoutes(),
      this.getPlans(),
      this.getTrainingProfile(),
    ]);
    return {
      app: 'VeloForge',
      version: 3,
      exportedAt: new Date().toISOString(),
      settings,
      workouts,
      rides,
      routes,
      plans,
      trainingProfile,
    };
  }

  async importBackup(data) {
    if (!data || data.app !== 'VeloForge') {
      throw new Error('Invalid VeloForge backup file.');
    }
    if (data.settings) await this.saveSettings(data.settings);
    if (data.trainingProfile) await this.saveTrainingProfile(data.trainingProfile);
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
    if (Array.isArray(data.plans)) {
      for (const p of data.plans) {
        if (p.id) await this.savePlan(p);
      }
    }
  }

  async clearAllLocalData() {
    const database = await this.open();
    const storeNames = ['settings', 'workouts', 'rides', 'routes', 'plans'].filter((name) =>
      database.objectStoreNames.contains(name)
    );
    if (!storeNames.length) return;
    return new Promise((resolve, reject) => {
      const tx = database.transaction(storeNames, 'readwrite');
      for (const name of storeNames) {
        tx.objectStore(name).clear();
      }
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  }
}

export const db = new StorageDB();
