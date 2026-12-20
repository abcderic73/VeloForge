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

    // Inside VeloForge Desktop (Electron), complete Google OAuth in the real system browser
    // and exchange the returned Google OAuth credential with Firebase Auth.
    if (window.veloforgeDesktop?.signInWithGoogle) {
      const tokens = await window.veloforgeDesktop.signInWithGoogle();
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
    this.lastSyncedAt = null;
    this.lastError = null;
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

  async deleteWorkout(id) {
    if (!this.isSignedIn || !this._db || !id) return;
    const { doc, deleteDoc } = this._sdk.fsMod;
    await deleteDoc(doc(this._db, 'users', this.user.uid, 'workouts', sanitizeDocId(id)));
    this._markSynced();
  }

  async pushRoute(route) {
    if (!this.isSignedIn || !this._db || !route?.id) return;
    const { doc, setDoc } = this._sdk.fsMod;
    const payload = prepareRouteForCloud(route);
    await setDoc(doc(this._db, 'users', this.user.uid, 'routes', sanitizeDocId(route.id)), payload);
    this._markSynced();
  }

  async deleteRoute(id) {
    if (!this.isSignedIn || !this._db || !id) return;
    const { doc, deleteDoc } = this._sdk.fsMod;
    await deleteDoc(doc(this._db, 'users', this.user.uid, 'routes', sanitizeDocId(id)));
    this._markSynced();
  }

  async pushRide(ride) {
    if (!this.isSignedIn || !this._db || !ride?.id) return;
    const { doc, setDoc } = this._sdk.fsMod;
    const payload = prepareRideForCloud(ride);
    await setDoc(doc(this._db, 'users', this.user.uid, 'rides', sanitizeDocId(ride.id)), payload);
    this._markSynced();
  }

  async deleteRide(id) {
    if (!this.isSignedIn || !this._db || !id) return;
    const { doc, deleteDoc } = this._sdk.fsMod;
    await deleteDoc(doc(this._db, 'users', this.user.uid, 'rides', sanitizeDocId(id)));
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

  // ---- Full Two-Way Merge Sync (Settings + Workouts + Routes + Rides) ----
  async syncAll({ localSettings, localWorkouts, localRoutes, localRides }) {
    if (!this.isSignedIn || !this._db) return null;
    if (this.syncing) return null;

    this.syncing = true;
    this.lastError = null;
    this.onSyncStateChange({ syncing: true });

    try {
      const { doc, getDoc, collection, getDocs } = this._sdk.fsMod;
      const uid = this.user.uid;

      const [settingsSnap, workoutsSnap, routesSnap, ridesSnap] = await Promise.all([
        getDoc(doc(this._db, 'users', uid, 'profile', 'settings')),
        getDocs(collection(this._db, 'users', uid, 'workouts')),
        getDocs(collection(this._db, 'users', uid, 'routes')),
        getDocs(collection(this._db, 'users', uid, 'rides')),
      ]);

      const result = {
        settingsToSaveLocal: null,
        workoutsToSaveLocal: [],
        routesToSaveLocal: [],
        ridesToSaveLocal: [],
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

      // Helper for collection union merge by item.id
      const mergeCollection = async (localList, cloudSnap, pushFn, targetLocalArr) => {
        const localMap = new Map((localList || []).map((item) => [item.id, item]));
        const cloudMap = new Map();
        cloudSnap.forEach((d) => {
          const data = d.data();
          if (data?.id) cloudMap.set(data.id, data);
        });

        // Pull cloud items that are missing locally or newer in cloud
        for (const [id, cItem] of cloudMap.entries()) {
          const lItem = localMap.get(id);
          const lUpd = Number(lItem?.updatedAt || lItem?.stravaUploadedAt || lItem?.startedAt || 0);
          const cUpd = Number(cItem?.updatedAt || cItem?.stravaUploadedAt || cItem?.startedAt || 0);
          if (!lItem || cUpd > lUpd) {
            targetLocalArr.push(cItem);
            result.pulledCount++;
          }
        }

        // Push local items that are missing in cloud or newer locally
        for (const [id, lItem] of localMap.entries()) {
          const cItem = cloudMap.get(id);
          const lUpd = Number(lItem?.updatedAt || lItem?.stravaUploadedAt || lItem?.startedAt || 0);
          const cUpd = Number(cItem?.updatedAt || cItem?.stravaUploadedAt || cItem?.startedAt || 0);
          if (!cItem || lUpd > cUpd) {
            try {
              await pushFn(lItem);
              result.pushedCount++;
            } catch (err) {
              console.warn(`[CloudSync] Failed pushing item ${id}:`, err);
            }
          }
        }
      };

      await mergeCollection(localWorkouts, workoutsSnap, (w) => this.pushWorkout(w), result.workoutsToSaveLocal);
      await mergeCollection(localRoutes, routesSnap, (r) => this.pushRoute(r), result.routesToSaveLocal);
      await mergeCollection(localRides, ridesSnap, (r) => this.pushRide(r), result.ridesToSaveLocal);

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
