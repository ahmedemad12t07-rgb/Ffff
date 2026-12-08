import { initializeApp } from 'firebase/app';
import { getAuth, GoogleAuthProvider, signInWithPopup, signOut } from 'firebase/auth';
import {
  doc,
  getDocFromServer,
  getFirestore,
  serverTimestamp,
  setDoc,
} from 'firebase/firestore';
import firebaseConfig from '../firebase-applet-config.json';

const app = initializeApp(firebaseConfig);
export const firestoreDb = getFirestore(app, firebaseConfig.firestoreDatabaseId);
export const firebaseAuth = getAuth(app);
export const googleProvider = new GoogleAuthProvider();

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerInfo?: Array<{ providerId?: string | null; email?: string | null }>;
  };
}

export function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null
): never {
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: firebaseAuth.currentUser?.uid,
      email: firebaseAuth.currentUser?.email,
      emailVerified: firebaseAuth.currentUser?.emailVerified,
      isAnonymous: firebaseAuth.currentUser?.isAnonymous,
      tenantId: firebaseAuth.currentUser?.tenantId,
      providerInfo:
        firebaseAuth.currentUser?.providerData?.map((provider) => ({
          providerId: provider.providerId,
          email: provider.email,
        })) || [],
    },
    operationType,
    path,
  };
  console.error('Firestore Error: ', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

export interface FirebaseConnectionCheckResult {
  connected: boolean;
  projectId: string;
  databaseId: string;
  message: string;
}

export async function testFirestoreConnection(): Promise<FirebaseConnectionCheckResult> {
  try {
    await getDocFromServer(doc(firestoreDb, 'test', 'connection'));
    return {
      connected: true,
      projectId: firebaseConfig.projectId,
      databaseId: firebaseConfig.firestoreDatabaseId,
      message: 'Firestore server connection reachable.',
    };
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    if (msg.includes('Missing or insufficient permissions')) {
      return {
        connected: true,
        projectId: firebaseConfig.projectId,
        databaseId: firebaseConfig.firestoreDatabaseId,
        message: 'Firestore reachable (default-deny active prior to Firebase sign-in).',
      };
    }
    if (msg.includes('the client is offline')) {
      console.error('Please check your Firebase configuration.');
    }
    return {
      connected: false,
      projectId: firebaseConfig.projectId,
      databaseId: firebaseConfig.firestoreDatabaseId,
      message: msg,
    };
  }
}

export async function signInWithFirebaseGooglePopup() {
  return signInWithPopup(firebaseAuth, googleProvider);
}

export async function signOutFirebase() {
  return signOut(firebaseAuth);
}

export async function syncEmp004MetadataToFirestore(
  collectionName: 'emp004_datasets' | 'emp004_experiments' | 'emp004_monitoring' | 'emp004_reports' | 'emp004_audit_logs',
  docId: string,
  payload: Record<string, unknown>
): Promise<{ synced: boolean; reason?: string }> {
  const user = firebaseAuth.currentUser;
  if (!user || !user.emailVerified) {
    return { synced: false, reason: 'Firebase Auth user not signed in or email unverified; persisted in server SQLite only.' };
  }
  const safeId = docId.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 128);
  const path = `${collectionName}/${safeId}`;
  try {
    await setDoc(doc(firestoreDb, collectionName, safeId), {
      ...payload,
      ownerUid: collectionName === 'emp004_audit_logs' ? undefined : user.uid,
      actorUid: collectionName === 'emp004_audit_logs' ? user.uid : undefined,
      createdAt: serverTimestamp(),
    });
    return { synced: true };
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}
