/**
 * Firebase initialization for CarePath Portal (project: carepath-67e3a).
 * Gracefully guards browser-only Analytics and exposes Auth + Firestore instances.
 */

import { initializeApp, getApps, type FirebaseApp } from "firebase/app";
import { getAnalytics, isSupported as isAnalyticsSupported, type Analytics } from "firebase/analytics";
import {
  getAuth,
  createUserWithEmailAndPassword,
  signInWithEmailAndPassword,
  signOut as firebaseSignOut,
  updateProfile,
  type Auth,
} from "firebase/auth";
import {
  collection,
  doc,
  getDocs,
  getFirestore,
  setDoc,
  type Firestore,
} from "firebase/firestore";
import type { HospitalProject } from "./types.ts";

export const firebaseConfig = {
  apiKey: "AIzaSyBD7EaYYMqg-MfmDukJ2G-z-Z3aPofLhEs",
  authDomain: "carepath-67e3a.firebaseapp.com",
  projectId: "carepath-67e3a",
  storageBucket: "carepath-67e3a.firebasestorage.app",
  messagingSenderId: "836837281639",
  appId: "1:836837281639:web:37b3f2d265ab80dcb3a9c2",
  measurementId: "G-KR5FYLV9SV",
};

export const firebaseApp: FirebaseApp =
  getApps().length > 0 ? getApps()[0]! : initializeApp(firebaseConfig);

export const firebaseAuth: Auth = getAuth(firebaseApp);
export const firebaseDb: Firestore = getFirestore(firebaseApp);

let analyticsPromise: Promise<Analytics | null> | null = null;
export function initFirebaseAnalytics(): Promise<Analytics | null> {
  if (!analyticsPromise) {
    analyticsPromise =
      typeof window === "undefined"
        ? Promise.resolve(null)
        : isAnalyticsSupported()
            .then((ok) => (ok ? getAnalytics(firebaseApp) : null))
            .catch(() => null);
  }
  return analyticsPromise;
}

export async function signInWithFirebase(email: string, password: string) {
  return signInWithEmailAndPassword(firebaseAuth, email, password);
}

export async function registerWithFirebase(email: string, password: string, displayName: string) {
  const cred = await createUserWithEmailAndPassword(firebaseAuth, email, password);
  if (displayName.trim()) {
    await updateProfile(cred.user, { displayName: displayName.trim() });
  }
  return cred;
}

export async function signOutFirebase() {
  return firebaseSignOut(firebaseAuth);
}

/**
 * Load all projects for a tenant from Cloud Firestore.
 * Returns null if Firestore is not initialized/reachable so callers fall back to localStorage.
 */
export async function loadTenantProjectsFromFirestore(
  tenantId: string
): Promise<HospitalProject[] | null> {
  try {
    const colRef = collection(firebaseDb, "tenants", tenantId, "projects");
    const snap = await getDocs(colRef);
    return snap.docs.map((d) => d.data() as HospitalProject);
  } catch {
    return null;
  }
}

/**
 * Persist a hospital project snapshot to Cloud Firestore under tenants/{tenantId}/projects/{projectId}.
 * Best-effort sync: errors fall back cleanly without breaking the local UI.
 */
export async function saveProjectToFirestore(project: HospitalProject): Promise<boolean> {
  try {
    const ref = doc(firebaseDb, "tenants", project.tenant_id, "projects", project.id);
    // Firestore rejects undefined values; JSON round-trip strips undefined cleanly.
    const clean = JSON.parse(JSON.stringify(project)) as HospitalProject;
    await setDoc(ref, clean, { merge: true });
    return true;
  } catch {
    return false;
  }
}
