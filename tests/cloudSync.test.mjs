import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { CloudSyncClient } from '../js/integrations/firebaseSync.js';

/**
 * Tiny in-memory Firestore mock matching the subset of SDK functions used by CloudSyncClient.
 */
function createMockCloudClient(initialDocs = {}) {
  const store = new Map(Object.entries(initialDocs));

  const fsMod = {
    doc: (_db, ...segments) => ({ path: segments.join('/') }),
    collection: (_db, ...segments) => ({ path: segments.join('/') }),
    getDoc: async (ref) => {
      const val = store.get(ref.path);
      return { exists: () => val !== undefined, data: () => val };
    },
    setDoc: async (ref, data, opts = {}) => {
      if (opts.merge && store.has(ref.path)) {
        store.set(ref.path, { ...store.get(ref.path), ...data });
      } else {
        store.set(ref.path, data);
      }
    },
    deleteDoc: async (ref) => {
      store.delete(ref.path);
    },
    getDocs: async (colRef) => {
      const prefix = `${colRef.path}/`;
      const docs = [];
      for (const [k, v] of store.entries()) {
        if (k.startsWith(prefix) && !k.slice(prefix.length).includes('/')) {
          docs.push({ id: k.slice(prefix.length), data: () => v });
        }
      }
      return { forEach: (fn) => docs.forEach(fn) };
    },
  };

  const client = new CloudSyncClient();
  client._sdk = { fsMod };
  client._db = {};
  client.user = { uid: 'u1', email: 'rider@example.com', displayName: 'Rider' };
  client.ready = true;

  return { client, store };
}

describe('CloudSyncClient Two-Way Merge & Deletion Tombstones', () => {
  it('propagates cloud deletion tombstones to remove stale local items without resurrecting them', async () => {
    const { client, store } = createMockCloudClient({
      'users/u1/rides/ride-1': { id: 'ride-1', deleted: true, deletedAt: 2000, updatedAt: 2000 },
      'users/u1/rides/ride-2': { id: 'ride-2', title: 'Cloud Ride', startedAt: 1500, updatedAt: 1500 },
    });

    const res = await client.syncAll({
      localSettings: { ftp: 250, updatedAt: 1000 },
      localWorkouts: [],
      localRoutes: [],
      localRides: [
        { id: 'ride-1', title: 'Old Deleted Ride', startedAt: 1000, updatedAt: 1000 },
      ],
      localTombstones: { workouts: {}, routes: {}, rides: {} },
    });

    assert.deepEqual(res.ridesToDeleteLocal, ['ride-1']);
    assert.equal(res.ridesToSaveLocal.length, 1);
    assert.equal(res.ridesToSaveLocal[0].id, 'ride-2');
    assert.equal(res.mergedTombstones.rides['ride-1'], 2000);
    // Cloud doc must remain a tombstone, NOT resurrected
    assert.equal(store.get('users/u1/rides/ride-1').deleted, true);
  });

  it('propagates offline local deletion tombstones to cloud instead of re-downloading deleted items', async () => {
    const { client, store } = createMockCloudClient({
      'users/u1/workouts/w-1': { id: 'w-1', name: 'Old Workout', updatedAt: 1000 },
    });

    const res = await client.syncAll({
      localSettings: { ftp: 250, updatedAt: 1000 },
      localWorkouts: [],
      localRoutes: [],
      localRides: [],
      localTombstones: { workouts: { 'w-1': 3000 }, routes: {}, rides: {} },
    });

    assert.equal(res.workoutsToSaveLocal.length, 0);
    assert.equal(store.get('users/u1/workouts/w-1').deleted, true);
    assert.equal(store.get('users/u1/workouts/w-1').deletedAt, 3000);
  });

  it('revives an item if re-saved more recently than a tombstone', async () => {
    const { client, store } = createMockCloudClient({
      'users/u1/routes/rt-1': { id: 'rt-1', deleted: true, deletedAt: 2000, updatedAt: 2000 },
    });

    const res = await client.syncAll({
      localSettings: { ftp: 250, updatedAt: 1000 },
      localWorkouts: [],
      localRoutes: [{ id: 'rt-1', name: 'Recreated Route', updatedAt: 4000 }],
      localRides: [],
      localTombstones: { workouts: {}, routes: {}, rides: {} },
    });

    assert.equal(res.routesToDeleteLocal.length, 0);
    assert.equal(store.get('users/u1/routes/rt-1').deleted, undefined);
    assert.equal(store.get('users/u1/routes/rt-1').name, 'Recreated Route');
  });

  it('permanently purges all user cloud subcollections and deletes the Firebase Auth account', async () => {
    const { client, store } = createMockCloudClient({
      'users/u1/profile/settings': { ftp: 280 },
      'users/u1/workouts/w-1': { id: 'w-1', name: 'Threshold' },
      'users/u1/routes/rt-1': { id: 'rt-1', name: 'Climb' },
      'users/u1/rides/ride-1': { id: 'ride-1', title: 'Morning Ride' },
      'users/u2/rides/ride-other': { id: 'ride-other', title: 'Other User Ride' },
    });

    let deletedAuthUser = null;
    client._sdk.authMod = {
      deleteUser: async (u) => { deletedAuthUser = u; },
    };
    client._auth = { currentUser: { uid: 'u1', email: 'rider@example.com' } };
    client.init = async () => true;

    const res = await client.deleteAccount();

    assert.equal(res.deletedUid, 'u1');
    assert.equal(res.deletedDocs, 4);
    assert.equal(deletedAuthUser?.uid, 'u1');
    assert.equal(client.isSignedIn, false);
    assert.equal(store.has('users/u1/profile/settings'), false);
    assert.equal(store.has('users/u1/workouts/w-1'), false);
    assert.equal(store.has('users/u1/routes/rt-1'), false);
    assert.equal(store.has('users/u1/rides/ride-1'), false);
    // Must not touch any other user's documents
    assert.equal(store.has('users/u2/rides/ride-other'), true);
  });

  it('pulls saved cloud settings, routes, workouts, and rides when signing back in after sign-out wipes local state', async () => {
    const { client, store } = createMockCloudClient({
      'users/u1/profile/settings': { firstName: 'Eric', ftp: 305, weightKg: 72, updatedAt: 1500 },
      'users/u1/routes/gpx-1': { id: 'gpx-1', name: 'My Strava Climb', updatedAt: 1600 },
      'users/u1/workouts/w-1': { id: 'w-1', name: 'Custom VO2', updatedAt: 1700 },
      'users/u1/rides/r-1': { id: 'r-1', title: 'Morning Ride', startedAt: 1800, updatedAt: 1800 },
    });

    const res = await client.syncAll({
      // Fresh guest state after sign-out cleared IndexedDB
      localSettings: { firstName: '', ftp: 250, weightKg: 75 },
      localWorkouts: [],
      localRoutes: [],
      localRides: [],
      localTombstones: { workouts: {}, routes: {}, rides: {} },
    });

    assert.equal(res.settingsToSaveLocal?.firstName, 'Eric');
    assert.equal(res.settingsToSaveLocal?.ftp, 305);
    assert.equal(res.routesToSaveLocal.length, 1);
    assert.equal(res.routesToSaveLocal[0].id, 'gpx-1');
    assert.equal(res.workoutsToSaveLocal.length, 1);
    assert.equal(res.ridesToSaveLocal.length, 1);
    assert.equal(store.get('users/u1/profile/settings').ftp, 305);
  });

  it('merges training plans, plan deletion tombstones, and trainingProfile across devices', async () => {
    const { client, store } = createMockCloudClient({
      'users/u1/profile/trainingProfile': { progressionLevels: { Threshold: 4.2 }, updatedAt: 2500 },
      'users/u1/plans/plan-old': { id: 'plan-old', deleted: true, deletedAt: 3000, updatedAt: 3000 },
      'users/u1/plans/plan-cloud': { id: 'plan-cloud', name: 'Cloud Climbing Plan', status: 'active', updatedAt: 2200 },
    });

    const res = await client.syncAll({
      localSettings: { ftp: 250, updatedAt: 1000 },
      localTrainingProfile: { progressionLevels: { Threshold: 2.5 }, updatedAt: 1000 },
      localWorkouts: [],
      localRoutes: [],
      localRides: [],
      localPlans: [
        { id: 'plan-old', name: 'Stale Local Plan', status: 'archived', updatedAt: 1500 },
        { id: 'plan-local', name: 'Fresh Local Plan', status: 'active', updatedAt: 3500 },
      ],
      localTombstones: { workouts: {}, routes: {}, rides: {}, plans: {} },
    });

    assert.equal(res.trainingProfileToSaveLocal?.progressionLevels?.Threshold, 4.2);
    assert.deepEqual(res.plansToDeleteLocal, ['plan-old']);
    assert.equal(res.plansToSaveLocal.length, 1);
    assert.equal(res.plansToSaveLocal[0].id, 'plan-cloud');
    assert.equal(store.get('users/u1/plans/plan-local')?.name, 'Fresh Local Plan');
    assert.equal(store.get('users/u1/plans/plan-old')?.deleted, true);
  });
});
