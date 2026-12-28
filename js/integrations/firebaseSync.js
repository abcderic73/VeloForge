// ============================================================================
// Firebase Authentication & Cloud Firestore Sync (Offline-First)
// Syncs Athlete Settings, Custom Workouts, Custom GPX Routes, and Ride History
// under /users/{uid}/... while keeping local IndexedDB instant and offline-safe.
// ============================================================================

import { FIREBASE_CONFIG } from '../config.js';

const FB_VER = '10.14.1';
const FB_BASE = `https://www.gstatic.com/firebasejs/${FB_VER}`;
const MAX_DOC_BYTES = 820000; // Safe margin under Firestore's 1 MiB document limit

function sanitizeDocId(id) {
  return String(id || `item-${Date.now()}`).replace(/[\/\\#?\[\]]+/g, '_').slice(0, 120);
}

/**
 * Strip undefined values (Firestore rejects undefined) and return a plain JSON-safe clone.
 */
function toFirestoreSafe(obj) {
  return JSON.parse(JSON.stringify(obj));
}

/**
 * Ensure a ride document stays comfortably under Firestore's 1 MiB limit.
 * Normal rides (<3 hrs) stay at full 1Hz; ultra-long multi-hour rides smoothly
 * thin samples for cloud storage while preserving full 1Hz locally in IndexedDB.
 */
function prepareRideForCloud(ride) {
  const safe = toFirestoreSafe({ ...ride, updatedAt: ride.updatedAt || Date.now() });
  let size = JSON.stringify(safe).length;
  if (size <= MAX_DOC_BYTES || !Array.isArray(safe.samples) || safe.samples.length < 100) {
    return safe;
  }
  const stride = Math.ceil(size / (MAX_DOC_BYTES * 0.85));
  const orig = safe.samples;
  const thinned = [];
  for (let i = 0; i < orig.length; i += stride) {
    thinned.push(orig[i]);
  }
  if (thinned[thinned.length - 1] !== orig[orig.length - 1]) {
    thinned.push(orig[orig.length - 1]);
  }
  safe.samples = thinned;
  return safe;
}

/**
 * Ensure a custom GPX route stays comfortably under Firestore's 1 MiB limit.
 */
function prepareRouteForCloud(route) {
  const safe = toFirestoreSafe({ ...route, updatedAt: route.updatedAt || Date.now() });
  let size = JSON.stringify(safe).length;
  if (size <= MAX_DOC_BYTES || !Array.isArray(safe.points) || safe.points.length < 100) {
    return safe;
  }
  const stride = Math.ceil(size / (MAX_DOC_BYTES * 0.85));
  const orig = safe.points;
  const thinned = [];
  for (let i = 0; i < orig.length; i += stride) {
    thinned.push(orig[i]);
  }
  if (thinned[thinned.length - 1] !== orig[orig.length - 1]) {
    thinned.push(orig[orig.length - 1]);
  }
  safe.points = thinned;
  return safe;
}

export function friendlyAuthError(err) {
  const code = err?.code || '';
  switch (code) {
    case 'auth/invalid-credential':
    case 'auth/wrong-password':
    case 'auth/user-not-found':
      return 'Incorrect email or password.';
    case 'auth/email-already-in-use':
      return 'An account with this email already exists. Try signing in instead.';
    case 'auth/weak-password':
      return 'Password must be at least 6 characters.';
    case 'auth/invalid-email':
      return 'Please enter a valid email address.';
    case 'auth/too-many-requests':
      return 'Too many attempts — please wait a minute and try again.';
    case 'auth/popup-closed-by-user':
    case 'auth/cancelled-popup-request':
      return 'Sign-in window was closed.';
    case 'auth/network-request-failed':
      return 'Network error — check your internet connection.';
    case 'auth/unauthorized-domain':
      return 'This domain is not authorized in Firebase Auth settings yet.';
    case 'auth/requires-recent-login':
      return 'For security, please verify your sign-in again before deleting your account.';
    default:
      return err?.message || 'Authentication failed.';
  }
}

export class CloudSyncClient {
  constructor({ onAuthChange, onSyncStateChange } = {}) {
    this.onAuthChange = onAuthChange || (() => {});
    this.onSyncStateChange = onSyncStateChange || (() => {});

    this._sdk = null;
    this._app = null;
    this._auth = null;
    this._db = null;
    this._initPromise = null;

    this.user = null;
    this.ready = false;
    this.syncing = false;
    this.lastSyncedAt = null;
    this.lastError = null;
  }

  get isConfigured() {
    return Boolean(FIREBASE_CONFIG?.apiKey && FIREBASE_CONFIG?.projectId);
  }

  get isSignedIn() {
    return Boolean(this.user?.uid);
  }

  get displayName() {
    if (!this.user) return '';
    return this.user.displayName || this.user.email || 'VeloForge Rider';
  }

  /**
   * Lazily load Firebase ESM modules from Google CDN.
   * Safe to fail gracefully when offline (app continues seamlessly in IndexedDB mode).
   */
  async init() {
    if (!this.isConfigured) return false;
    if (this._initPromise) return this._initPromise;

    this._initPromise = (async () => {
      try {
        const [appMod, authMod, fsMod] = await Promise.all([
          import(`${FB_BASE}/firebase-app.js`),
          import(`${FB_BASE}/firebase-auth.js`),
          import(`${FB_BASE}/firebase-firestore.js`),
        ]);

        this._sdk = { appMod, authMod, fsMod };
        const existing = appMod.getApps();
        this._app = existing.length > 0 ? existing[0] : appMod.initializeApp(FIREBASE_CONFIG);
        this._auth = authMod.getAuth(this._app);
        this._db = fsMod.getFirestore(this._app);
        this.ready = true;

        // Complete any mobile redirect sign-in cleanly if applicable
        authMod.getRedirectResult(this._auth).catch(() => {});

        authMod.onAuthStateChanged(this._auth, (fbUser) => {
          this.user = fbUser
            ? {
                uid: fbUser.uid,
                email: fbUser.email || '',
                displayName: fbUser.displayName || '',
                photoURL: fbUser.photoURL || '',
              }
            : null;
          this.onAuthChange(this.user);
        });

        return true;
      } catch (err) {
        console.warn('[CloudSync] Firebase unavailable (offline or blocked):', err);
        this.ready = false;
        this._initPromise = null;
        return false;
      }
    })();

    return this._initPromise;
  }

  async _ensureReady() {
    const ok = await this.init();
    if (!ok || !this._auth || !this._db) {
      throw new Error('Cloud sync is currently unavailable (check your internet connection).');
    }
  }

  // ---- Authentication ----
  async signInWithEmail(email, password) {
    await this._ensureReady();
    const { signInWithEmailAndPassword } = this._sdk.authMod;
    return signInWithEmailAndPassword(this._auth, email.trim(), password);
  }

  async signUpWithEmail(email, password, displayName = '') {
    await this._ensureReady();
    const { createUserWithEmailAndPassword, updateProfile } = this._sdk.authMod;
    const cred = await createUserWithEmailAndPassword(this._auth, email.trim(), password);
    if (displayName.trim()) {
      try {
        await updateProfile(cred.user, { displayName: displayName.trim() });
        this.user = {
          uid: cred.user.uid,
          email: cred.user.email || '',
          displayName: displayName.trim(),
          photoURL: cred.user.photoURL || '',
        };
        this.onAuthChange(this.user);
      } catch {}
    }
    return cred;
  }

  async sendPasswordReset(email) {
    await this._ensureReady();
    const { sendPasswordResetEmail } = this._sdk.authMod;
    await sendPasswordResetEmail(this._auth, email.trim());
  }

  async signInWithGoogle() {
    await this._ensureReady();
    const { GoogleAuthProvider, signInWithPopup, signInWithRedirect, signInWithCredential } = this._sdk.authMod;

    // Inside VeloForge Desktop (Electron) or Native Mobile (Capacitor), complete Google OAuth
    // in the system browser / Chrome Custom Tab and exchange the returned credential with Firebase.
    const nativeGoogleSignIn = window.veloforgeDesktop?.signInWithGoogle || window.veloforgeMobile?.signInWithGoogle;
    if (nativeGoogleSignIn) {
      const tokens = await nativeGoogleSignIn();
      if (!tokens?.idToken && !tokens?.accessToken) {
        throw new Error('Google sign-in did not return a valid token.');
      }
      const credential = GoogleAuthProvider.credential(
        tokens.idToken || null,
        tokens.accessToken || null
      );
      return signInWithCredential(this._auth, credential);
    }

    const provider = new GoogleAuthProvider();
    try {
      return await signInWithPopup(this._auth, provider);
    } catch (err) {
      if (err?.code === 'auth/popup-blocked') {
        await signInWithRedirect(this._auth, provider);
        return null;
      }
      throw err;
    }
  }

  async signOut() {
    if (!this._auth || !this._sdk) return;
    await this._sdk.authMod.signOut(this._auth);
    try { await window.veloforgeMobile?.signOutNativeGoogle?.(); } catch {}
    this.lastSyncedAt = null;
    this.lastError = null;
  }

  getAuthProviders() {
    const fbUser = this._auth?.currentUser;
    if (!fbUser || !Array.isArray(fbUser.providerData)) return [];
    return fbUser.providerData.map((p) => p?.providerId).filter(Boolean);
  }

  /**
   * Retrieve a fresh Firebase Auth ID token (JWT) for authenticating with
   * VeloForge's edge Cloudflare Workers (e.g., AI Coach).
   */
  async getIdToken(forceRefresh = false) {
    await this._ensureReady();
    const fbUser = this._auth?.currentUser;
    if (!fbUser || typeof fbUser.getIdToken !== 'function') {
      throw new Error('Sign in to your VeloForge account to use AI Coach.');
    }
    return fbUser.getIdToken(Boolean(forceRefresh));
  }

  needsRecentReauth() {
    const lastSignIn = this._auth?.currentUser?.metadata?.lastSignInTime;
    if (!lastSignIn) return false;
    const ts = Date.parse(lastSignIn);
    if (!Number.isFinite(ts)) return false;
    return Date.now() - ts > 4 * 60 * 1000;
  }

  async reauthenticateWithPassword(password) {
    await this._ensureReady();
    const fbUser = this._auth?.currentUser;
    if (!fbUser || !fbUser.email) {
      throw new Error('No signed-in email account to verify.');
    }
    const { EmailAuthProvider, reauthenticateWithCredential } = this._sdk.authMod;
    const cred = EmailAuthProvider.credential(fbUser.email, password);
    return reauthenticateWithCredential(fbUser, cred);
  }

  async reauthenticateWithGoogle() {
    await this._ensureReady();
    const fbUser = this._auth?.currentUser;
    if (!fbUser) {
      throw new Error('No signed-in account to verify.');
    }
    const { GoogleAuthProvider, reauthenticateWithPopup, reauthenticateWithCredential } = this._sdk.authMod;
    const nativeGoogleSignIn = window.veloforgeDesktop?.signInWithGoogle || window.veloforgeMobile?.signInWithGoogle;
    if (nativeGoogleSignIn) {
      const tokens = await nativeGoogleSignIn();
      if (!tokens?.idToken && !tokens?.accessToken) {
        throw new Error('Google verification did not return a valid token.');
      }
      const cred = GoogleAuthProvider.credential(tokens.idToken || null, tokens.accessToken || null);
      return reauthenticateWithCredential(fbUser, cred);
    }
    const provider = new GoogleAuthProvider();
    return reauthenticateWithPopup(fbUser, provider);
  }

  /**
   * Permanently delete all Cloud Firestore documents under /users/{uid}/...
   */
  async purgeCloudData(uid = this.user?.uid) {
    if (!uid || !this._db || !this._sdk?.fsMod) return 0;
    const { doc, collection, getDoc, getDocs, deleteDoc } = this._sdk.fsMod;
    let deletedCount = 0;

    const subcollections = ['workouts', 'routes', 'rides', 'plans'];
    const [tpSnap, ...snaps] = await Promise.all([
      getDoc(doc(this._db, 'users', uid, 'profile', 'trainingProfile')).catch(() => null),
      ...subcollections.map((sub) => getDocs(collection(this._db, 'users', uid, sub))),
    ]);

    const deleteTasks = [];
    // Delete profile/settings doc
    deleteTasks.push(
      deleteDoc(doc(this._db, 'users', uid, 'profile', 'settings'))
        .then(() => { deletedCount++; })
        .catch(() => {})
    );
    if (tpSnap && tpSnap.exists()) {
      deleteTasks.push(
        deleteDoc(doc(this._db, 'users', uid, 'profile', 'trainingProfile'))
          .then(() => { deletedCount++; })
          .catch(() => {})
      );
    }

    snaps.forEach((snap, idx) => {
      const sub = subcollections[idx];
      snap.forEach((d) => {
        deleteTasks.push(
          deleteDoc(doc(this._db, 'users', uid, sub, d.id))
            .then(() => { deletedCount++; })
        );
      });
    });

    await Promise.all(deleteTasks);

    // Best-effort cleanup of root user document if present
    try {
      await deleteDoc(doc(this._db, 'users', uid));
    } catch {}

    return deletedCount;
  }

  /**
   * Permanently delete the user's cloud-synced data and Firebase Auth account.
   * Note: Firebase Auth requires recent authentication; if stale, deleteUser throws
   * auth/requires-recent-login so the caller can prompt re-authentication.
   */
  async deleteAccount() {
    await this._ensureReady();
    const fbUser = this._auth?.currentUser;
    if (!fbUser?.uid) {
      throw new Error('You must be signed in to delete your account.');
    }
    const uid = fbUser.uid;
    const deletedDocs = await this.purgeCloudData(uid);
    await this._sdk.authMod.deleteUser(fbUser);
    this.user = null;
    this.lastSyncedAt = null;
    this.lastError = null;
    this.onAuthChange(null);
    return { deletedUid: uid, deletedDocs };
  }

  // ---- Single-item cloud writes (called after local IndexedDB save/delete) ----
  async pushSettings(settings) {
    if (!this.isSignedIn || !this._db) return;
    const { doc, setDoc } = this._sdk.fsMod;
    const payload = toFirestoreSafe({ ...settings, updatedAt: settings.updatedAt || Date.now() });
    await setDoc(doc(this._db, 'users', this.user.uid, 'profile', 'settings'), payload, { merge: true });
    this._markSynced();
  }

  async pushWorkout(workout) {
    if (!this.isSignedIn || !this._db || !workout?.id) return;
    const { doc, setDoc } = this._sdk.fsMod;
    const payload = toFirestoreSafe({ ...workout, updatedAt: workout.updatedAt || Date.now() });
    await setDoc(doc(this._db, 'users', this.user.uid, 'workouts', sanitizeDocId(workout.id)), payload);
    this._markSynced();
  }

  async deleteWorkout(id, deletedAt = Date.now()) {
    if (!this.isSignedIn || !this._db || !id) return;
    const { doc, setDoc } = this._sdk.fsMod;
    const ts = Number(deletedAt) || Date.now();
    await setDoc(doc(this._db, 'users', this.user.uid, 'workouts', sanitizeDocId(id)), {
      id: String(id),
      deleted: true,
      deletedAt: ts,
      updatedAt: ts,
    });
    this._markSynced();
  }

  async pushRoute(route) {
    if (!this.isSignedIn || !this._db || !route?.id) return;
    const { doc, setDoc } = this._sdk.fsMod;
    const payload = prepareRouteForCloud(route);
    await setDoc(doc(this._db, 'users', this.user.uid, 'routes', sanitizeDocId(route.id)), payload);
    this._markSynced();
  }

  async deleteRoute(id, deletedAt = Date.now()) {
    if (!this.isSignedIn || !this._db || !id) return;
    const { doc, setDoc } = this._sdk.fsMod;
    const ts = Number(deletedAt) || Date.now();
    await setDoc(doc(this._db, 'users', this.user.uid, 'routes', sanitizeDocId(id)), {
      id: String(id),
      deleted: true,
      deletedAt: ts,
      updatedAt: ts,
    });
    this._markSynced();
  }

  async pushRide(ride) {
    if (!this.isSignedIn || !this._db || !ride?.id) return;
    const { doc, setDoc } = this._sdk.fsMod;
    const payload = prepareRideForCloud(ride);
    await setDoc(doc(this._db, 'users', this.user.uid, 'rides', sanitizeDocId(ride.id)), payload);
    this._markSynced();
  }

  async deleteRide(id, deletedAt = Date.now()) {
    if (!this.isSignedIn || !this._db || !id) return;
    const { doc, setDoc } = this._sdk.fsMod;
    const ts = Number(deletedAt) || Date.now();
    await setDoc(doc(this._db, 'users', this.user.uid, 'rides', sanitizeDocId(id)), {
      id: String(id),
      deleted: true,
      deletedAt: ts,
      updatedAt: ts,
    });
    this._markSynced();
  }

  async pushPlan(plan) {
    if (!this.isSignedIn || !this._db || !plan?.id) return;
    const { doc, setDoc } = this._sdk.fsMod;
    const payload = toFirestoreSafe({ ...plan, updatedAt: plan.updatedAt || Date.now() });
    await setDoc(doc(this._db, 'users', this.user.uid, 'plans', sanitizeDocId(plan.id)), payload);
    this._markSynced();
  }

  async deletePlan(id, deletedAt = Date.now()) {
    if (!this.isSignedIn || !this._db || !id) return;
    const { doc, setDoc } = this._sdk.fsMod;
    const ts = Number(deletedAt) || Date.now();
    await setDoc(doc(this._db, 'users', this.user.uid, 'plans', sanitizeDocId(id)), {
      id: String(id),
      deleted: true,
      deletedAt: ts,
      updatedAt: ts,
    });
    this._markSynced();
  }

  async pushTrainingProfile(profile) {
    if (!this.isSignedIn || !this._db || !profile) return;
    const { doc, setDoc } = this._sdk.fsMod;
    const payload = toFirestoreSafe({ ...profile, updatedAt: profile.updatedAt || Date.now() });
    await setDoc(doc(this._db, 'users', this.user.uid, 'profile', 'trainingProfile'), payload, { merge: true });
    this._markSynced();
  }

  /**
   * Save a feedback / bug report record into top-level /feedback collection.
   * Works for both guests and signed-in users (stores private reply email safely in Firestore
   * so user emails never have to be exposed in public GitHub Issues).
   */
  async submitFeedback(record) {
    await this._ensureReady();
    const { collection, addDoc } = this._sdk.fsMod;
    const payload = toFirestoreSafe({
      category: String(record.category || 'general').slice(0, 32),
      title: String(record.title || '').slice(0, 200),
      description: String(record.description || '').slice(0, 4000),
      contactEmail: String(record.contactEmail || '').slice(0, 160),
      reporterName: String(record.reporterName || '').slice(0, 100),
      uid: this.user?.uid || null,
      signedIn: this.isSignedIn,
      includeDiagnostics: Boolean(record.includeDiagnostics),
      diagnostics: record.diagnostics || null,
      issueNumber: null,
      issueUrl: null,
      githubSynced: false,
      appOrigin: window.location.origin,
      createdAt: Date.now(),
    });
    const ref = await addDoc(collection(this._db, 'feedback'), payload);
    return ref.id;
  }

  // ---- Full Two-Way Merge Sync (Settings + Training Profile + Workouts + Routes + Rides + Plans + Tombstones) ----
  async syncAll({
    localSettings,
    localTrainingProfile = null,
    localWorkouts,
    localRoutes,
    localRides,
    localPlans = [],
    localTombstones,
  } = {}) {
    if (!this.isSignedIn || !this._db) return null;
    if (this.syncing) return null;

    this.syncing = true;
    this.lastError = null;
    this.onSyncStateChange({ syncing: true });

    try {
      const { doc, getDoc, collection, getDocs } = this._sdk.fsMod;
      const uid = this.user.uid;

      const [settingsSnap, trainingProfileSnap, workoutsSnap, routesSnap, ridesSnap, plansSnap] = await Promise.all([
        getDoc(doc(this._db, 'users', uid, 'profile', 'settings')),
        getDoc(doc(this._db, 'users', uid, 'profile', 'trainingProfile')),
        getDocs(collection(this._db, 'users', uid, 'workouts')),
        getDocs(collection(this._db, 'users', uid, 'routes')),
        getDocs(collection(this._db, 'users', uid, 'rides')),
        getDocs(collection(this._db, 'users', uid, 'plans')),
      ]);

      const mergedTombstones = {
        workouts: { ...(localTombstones?.workouts || {}) },
        routes: { ...(localTombstones?.routes || {}) },
        rides: { ...(localTombstones?.rides || {}) },
        plans: { ...(localTombstones?.plans || {}) },
      };

      const result = {
        settingsToSaveLocal: null,
        trainingProfileToSaveLocal: null,
        workoutsToSaveLocal: [],
        routesToSaveLocal: [],
        ridesToSaveLocal: [],
        plansToSaveLocal: [],
        workoutsToDeleteLocal: [],
        routesToDeleteLocal: [],
        ridesToDeleteLocal: [],
        plansToDeleteLocal: [],
        mergedTombstones,
        pushedCount: 0,
        pulledCount: 0,
      };

      // 1. Settings merge (newest updatedAt wins; if cloud empty, push local)
      const cloudSettings = settingsSnap.exists() ? settingsSnap.data() : null;
      const localTs = Number(localSettings?.updatedAt || 0);
      const cloudTs = Number(cloudSettings?.updatedAt || 0);
      if (cloudSettings && cloudTs >= localTs) {
        result.settingsToSaveLocal = cloudSettings;
        result.pulledCount++;
      } else if (localSettings) {
        await this.pushSettings(localSettings);
        result.pushedCount++;
      }

      // 1b. Training Profile merge (Progression Levels & PMC snapshot)
      const cloudProfile = trainingProfileSnap.exists() ? trainingProfileSnap.data() : null;
      const localProfTs = Number(localTrainingProfile?.updatedAt || 0);
      const cloudProfTs = Number(cloudProfile?.updatedAt || 0);
      if (cloudProfile && cloudProfTs >= localProfTs) {
        result.trainingProfileToSaveLocal = cloudProfile;
        result.pulledCount++;
      } else if (localTrainingProfile) {
        await this.pushTrainingProfile(localTrainingProfile);
        result.pushedCount++;
      }

      const itemTs = (item) => Number(item?.updatedAt || item?.deletedAt || item?.stravaUploadedAt || item?.startedAt || 0);

      // Helper for tombstone-aware two-way collection merge by item.id
      const mergeCollection = async ({
        localList,
        cloudSnap,
        tombMap,
        pushFn,
        deleteCloudFn,
        targetLocalSave,
        targetLocalDelete,
      }) => {
        const localMap = new Map((localList || []).filter((i) => i?.id && !i.deleted).map((item) => [item.id, item]));
        const cloudMap = new Map();
        cloudSnap.forEach((d) => {
          const data = d.data();
          const id = data?.id || d.id;
          if (id) cloudMap.set(id, { ...data, id });
        });

        const allIds = new Set([
          ...localMap.keys(),
          ...cloudMap.keys(),
          ...Object.keys(tombMap),
        ]);

        for (const id of allIds) {
          const lItem = localMap.get(id) || null;
          const cItem = cloudMap.get(id) || null;
          const lTombTs = Number(tombMap[id] || 0);
          const lUpd = lItem ? itemTs(lItem) : 0;
          const cIsDeleted = Boolean(cItem?.deleted);
          const cUpd = cItem ? itemTs(cItem) : 0;

          // Case 1: Cloud has a tombstone (deleted on another device)
          if (cIsDeleted) {
            const effectiveDelTs = Math.max(cUpd, lTombTs);
            if (lItem && lUpd > effectiveDelTs) {
              // Local item was re-created/edited newer than the cloud tombstone -> revive in cloud
              delete tombMap[id];
              try {
                await pushFn(lItem);
                result.pushedCount++;
              } catch (err) {
                console.warn(`[CloudSync] Failed reviving item ${id}:`, err);
              }
            } else {
              // Honor cloud deletion
              tombMap[id] = effectiveDelTs || Date.now();
              if (lItem) {
                targetLocalDelete.push(id);
                result.pulledCount++;
              }
            }
            continue;
          }

          // Case 2: Local has a deletion tombstone (deleted locally while offline or online)
          if (lTombTs > 0 && !lItem) {
            if (cItem && cUpd > lTombTs) {
              // Cloud item was updated/re-created more recently than our local delete -> pull it
              delete tombMap[id];
              targetLocalSave.push(cItem);
              result.pulledCount++;
            } else if (cItem) {
              // Propagate local tombstone to cloud if cloud still holds the live doc
              try {
                await deleteCloudFn(id, lTombTs);
                result.pushedCount++;
              } catch (err) {
                console.warn(`[CloudSync] Failed propagating delete for ${id}:`, err);
              }
            }
            continue;
          }

          // Case 3: Both or either side has a live item (no deletion involved)
          if (cItem && (!lItem || cUpd > lUpd)) {
            delete tombMap[id];
            targetLocalSave.push(cItem);
            result.pulledCount++;
          } else if (lItem && (!cItem || lUpd > cUpd)) {
            delete tombMap[id];
            try {
              await pushFn(lItem);
              result.pushedCount++;
            } catch (err) {
              console.warn(`[CloudSync] Failed pushing item ${id}:`, err);
            }
          }
        }
      };

      await mergeCollection({
        localList: localWorkouts,
        cloudSnap: workoutsSnap,
        tombMap: mergedTombstones.workouts,
        pushFn: (w) => this.pushWorkout(w),
        deleteCloudFn: (id, ts) => this.deleteWorkout(id, ts),
        targetLocalSave: result.workoutsToSaveLocal,
        targetLocalDelete: result.workoutsToDeleteLocal,
      });

      await mergeCollection({
        localList: localRoutes,
        cloudSnap: routesSnap,
        tombMap: mergedTombstones.routes,
        pushFn: (r) => this.pushRoute(r),
        deleteCloudFn: (id, ts) => this.deleteRoute(id, ts),
        targetLocalSave: result.routesToSaveLocal,
        targetLocalDelete: result.routesToDeleteLocal,
      });

      await mergeCollection({
        localList: localRides,
        cloudSnap: ridesSnap,
        tombMap: mergedTombstones.rides,
        pushFn: (r) => this.pushRide(r),
        deleteCloudFn: (id, ts) => this.deleteRide(id, ts),
        targetLocalSave: result.ridesToSaveLocal,
        targetLocalDelete: result.ridesToDeleteLocal,
      });

      await mergeCollection({
        localList: localPlans,
        cloudSnap: plansSnap,
        tombMap: mergedTombstones.plans,
        pushFn: (p) => this.pushPlan(p),
        deleteCloudFn: (id, ts) => this.deletePlan(id, ts),
        targetLocalSave: result.plansToSaveLocal,
        targetLocalDelete: result.plansToDeleteLocal,
      });

      this._markSynced();
      return result;
    } catch (err) {
      this.lastError = err?.message || 'Cloud sync failed.';
      console.error('[CloudSync] syncAll error:', err);
      throw err;
    } finally {
      this.syncing = false;
      this.onSyncStateChange({ syncing: false, lastSyncedAt: this.lastSyncedAt, lastError: this.lastError });
    }
  }

  _markSynced() {
    this.lastSyncedAt = Date.now();
    this.lastError = null;
    this.onSyncStateChange({ syncing: this.syncing, lastSyncedAt: this.lastSyncedAt, lastError: null });
  }
}
