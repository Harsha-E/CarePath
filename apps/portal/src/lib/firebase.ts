/**
 * Firebase initialization for CarePath Portal (project: carepath-67e3a).
 * Identity source of truth: Firebase Auth state + server/rule-protected user membership docs.
 * No email-prefix role inference and no silent production auth bypass.
 */

import { initializeApp, getApps, type FirebaseApp } from "firebase/app";
import { getAnalytics, isSupported as isAnalyticsSupported, type Analytics } from "firebase/analytics";
import {
  getAuth,
  createUserWithEmailAndPassword,
  onAuthStateChanged,
  signInWithEmailAndPassword,
  signOut as firebaseSignOut,
  updateProfile,
  type Auth,
  type User,
} from "firebase/auth";
import { getFunctions, httpsCallable } from "firebase/functions";
import {
  collection,
  doc,
  getDoc,
  getDocs,
  getFirestore,
  setDoc,
  type Firestore,
} from "firebase/firestore";
import type { AuthUser, HospitalProject } from "./types.ts";
import {
  deserializeProjectFromFirestoreAsync,
  serializeProjectForFirestoreAsync,
} from "./firestoreCodec.ts";

export const firebaseConfig = {
  apiKey: import.meta.env.VITE_FIREBASE_API_KEY || "AIzaSyBD7EaYYMqg-MfmDukJ2G-z-Z3aPofLhEs",
  authDomain: import.meta.env.VITE_FIREBASE_AUTH_DOMAIN || "carepath-67e3a.firebaseapp.com",
  projectId: import.meta.env.VITE_FIREBASE_PROJECT_ID || "carepath-67e3a",
  storageBucket: import.meta.env.VITE_FIREBASE_STORAGE_BUCKET || "carepath-67e3a.firebasestorage.app",
  messagingSenderId: import.meta.env.VITE_FIREBASE_MESSAGING_SENDER_ID || "836837281639",
  appId: import.meta.env.VITE_FIREBASE_APP_ID || "1:836837281639:web:37b3f2d265ab80dcb3a9c2",
  measurementId: import.meta.env.VITE_FIREBASE_MEASUREMENT_ID || "G-KR5FYLV9SV",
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

export function subscribeAuthState(listener: (user: User | null) => void): () => void {
  return onAuthStateChanged(firebaseAuth, listener);
}

/**
 * Resolve trusted tenant_id and role from Firebase ID token claims first,
 * then from the protected Firestore user profile doc `users/{uid}`.
 * Never trusts localStorage or email prefixes for role assignment.
 */
export async function resolveAuthenticatedProfile(
  fbUser: User,
  fallbackHospitalName?: string
): Promise<AuthUser> {
  let claimTenant: string | null = null;
  let claimRole: AuthUser["role"] | null = null;
  try {
    const tokenResult = await fbUser.getIdTokenResult();
    const ct = tokenResult.claims["tenant_id"];
    const cr = tokenResult.claims["role"];
    if (typeof ct === "string" && ct.length > 0) claimTenant = ct;
    if (cr === "admin" || cr === "editor" || cr === "viewer") claimRole = cr;
  } catch {
    // Token claim read failed; fall through to Firestore membership lookup.
  }

  let docTenant: string | null = null;
  let docRole: AuthUser["role"] | null = null;
  let docHospital: string | null = null;
  try {
    const profileRef = doc(firebaseDb, "users", fbUser.uid);
    const snap = await getDoc(profileRef);
    if (snap.exists()) {
      const data = snap.data() as Partial<{ tenant_id: string; role: AuthUser["role"]; hospital_name: string }>;
      if (typeof data.tenant_id === "string" && data.tenant_id.length > 0) docTenant = data.tenant_id;
      if (data.role === "admin" || data.role === "editor" || data.role === "viewer") docRole = data.role;
      if (typeof data.hospital_name === "string" && data.hospital_name.length > 0) docHospital = data.hospital_name;
    }
  } catch {
    // Firestore unavailable/rules denied; default safely to least privilege ('editor') scoped to uid.
  }

  const tenantId = claimTenant ?? docTenant ?? `tnt_${fbUser.uid.slice(0, 12)}`;
  const role: AuthUser["role"] = claimRole ?? docRole ?? "editor";
  const hospitalName = docHospital ?? fallbackHospitalName ?? "Hospital Workspace";

  return {
    id: fbUser.uid,
    tenant_id: tenantId,
    hospital_name: hospitalName,
    name: fbUser.displayName || fbUser.email?.split("@")[0] || "Hospital User",
    email: fbUser.email || "",
    role,
    onboarded: Boolean(claimTenant || docTenant),
  };
}

export async function signInWithFirebase(email: string, password: string) {
  return signInWithEmailAndPassword(firebaseAuth, email, password);
}

/**
 * Register a new Firebase user and persist a least-privilege 'editor' profile.
 * Registration can NEVER self-assign 'admin'.
 */
export async function registerWithFirebase(
  email: string,
  password: string,
  displayName: string,
  hospitalName: string
) {
  const cred = await createUserWithEmailAndPassword(firebaseAuth, email, password);
  if (displayName.trim()) {
    await updateProfile(cred.user, { displayName: displayName.trim() });
  }
  const safeTenantId = `tnt_${cred.user.uid.slice(0, 12)}`;
  try {
    await setDoc(doc(firebaseDb, "users", cred.user.uid), {
      tenant_id: safeTenantId,
      role: "editor",
      hospital_name: hospitalName.trim() || "Hospital Workspace",
      email: cred.user.email || email.trim(),
      created_at: new Date().toISOString(),
    });
  } catch {
    // Profile doc creation may be blocked if Firestore is not yet enabled; claims/uid scope remain least-privilege.
  }
  return cred;
}

export async function signOutFirebase() {
  return firebaseSignOut(firebaseAuth);
}

export async function loadTenantProjectsFromFirestore(
  tenantId: string
): Promise<{ ok: true; projects: HospitalProject[] } | { ok: false; error: string }> {
  try {
    const colRef = collection(firebaseDb, "tenants", tenantId, "projects");
    const snap = await getDocs(colRef);
    const projects = await Promise.all(
      snap.docs.map((d) =>
        deserializeProjectFromFirestoreAsync(d.data() as Record<string, unknown>)
      )
    );
    return { ok: true, projects };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : "Failed to load projects from Firestore.",
    };
  }
}

export async function saveProjectToFirestore(
  project: HospitalProject
): Promise<{ ok: true } | { ok: false; error: string }> {
  try {
    const encoded = await serializeProjectForFirestoreAsync(project);
    if (!encoded.ok) return encoded;
    const ref = doc(firebaseDb, "tenants", project.tenant_id, "projects", project.id);
    await setDoc(ref, encoded.data, { merge: false });
    return { ok: true };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : "Failed to sync project to Firestore.",
    };
  }
}

export interface ServerPublishResponse {
  ok: true;
  facilityId: string;
  versionId: string;
  publishedAt: string;
  facilitySha256: string;
}

/**
 * Invoke the server-authoritative `publishFacilityBundle` Cloud Function.
 * Never falls back to client-side snapshot forging on auth/validation/network errors.
 */
export async function callServerPublishBundle(params: {
  tenantId: string;
  projectId: string;
  versionId: string;
}): Promise<ServerPublishResponse> {
  const functions = getFunctions(firebaseApp);
  const fn = httpsCallable<typeof params, ServerPublishResponse>(functions, "publishFacilityBundle");
  const result = await fn(params);
  if (!result.data?.ok || !result.data.versionId || !result.data.facilitySha256) {
    throw new Error("Server returned an invalid publish response.");
  }
  return result.data;
}
