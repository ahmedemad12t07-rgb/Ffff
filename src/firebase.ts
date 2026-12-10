import { initializeApp } from 'firebase/app';
import { getAuth, GoogleAuthProvider, signInWithPopup, signOut } from 'firebase/auth';
import {
  collection,
  doc,
  getDocFromServer,
  getDocs,
  getFirestore,
  limit,
  query,
  serverTimestamp,
  setDoc,
  where,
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

export async function syncEmp006MetadataToFirestore(
  collectionName:
    | 'emp006_datasets'
    | 'emp006_levels'
    | 'emp006_events'
    | 'emp006_validation_runs'
    | 'emp006_model_versions'
    | 'emp006_reports'
    | 'emp006_audit_logs',
  docId: string,
  payload: Record<string, unknown>
): Promise<{ synced: boolean; reason?: string }> {
  const user = firebaseAuth.currentUser;
  if (!user || !user.emailVerified) {
    return { synced: false, reason: 'Firebase Auth user not signed in or email unverified; persisted in server SQLite only.' };
  }
  const safeId = collectionName === 'emp006_model_versions'
    ? docId.replace(/[^a-zA-Z0-9_.-]/g, '_').slice(0, 64)
    : docId.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 128);
  const path = `${collectionName}/${safeId}`;
  try {
    const baseDoc: Record<string, unknown> = { ...payload };
    if (collectionName === 'emp006_audit_logs') {
      baseDoc.actorUid = user.uid;
    } else {
      baseDoc.ownerUid = user.uid;
    }
    if (collectionName === 'emp006_events' || collectionName === 'emp006_model_versions') {
      baseDoc.updatedAt = serverTimestamp();
    }
    baseDoc.createdAt = serverTimestamp();
    await setDoc(doc(firestoreDb, collectionName, safeId), baseDoc);
    return { synced: true };
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function syncEmp007MetadataToFirestore(
  collectionName:
    | 'emp007_instrument_specs'
    | 'emp007_datasets'
    | 'emp007_experiments'
    | 'emp007_reports'
    | 'emp007_audit_logs'
    | 'emp007_failure_records',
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
    const baseDoc: Record<string, unknown> = { ...payload };
    if (collectionName === 'emp007_audit_logs') {
      baseDoc.actorUid = user.uid;
    } else {
      baseDoc.ownerUid = user.uid;
    }
    if (collectionName === 'emp007_experiments' || collectionName === 'emp007_failure_records') {
      baseDoc.updatedAt = serverTimestamp();
    }
    baseDoc.createdAt = serverTimestamp();
    await setDoc(doc(firestoreDb, collectionName, safeId), baseDoc);
    return { synced: true };
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function syncEmp008MetadataToFirestore(
  collectionName:
    | 'emp008_sources'
    | 'emp008_events'
    | 'emp008_news'
    | 'emp008_event_studies'
    | 'emp008_alerts'
    | 'emp008_audit_logs',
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
    const baseDoc: Record<string, unknown> = { ...payload };
    if (collectionName === 'emp008_audit_logs') {
      baseDoc.actorUid = user.uid;
    } else {
      baseDoc.ownerUid = user.uid;
      baseDoc.updatedAt = serverTimestamp();
    }
    baseDoc.createdAt = serverTimestamp();
    await setDoc(doc(firestoreDb, collectionName, safeId), baseDoc);
    return { synced: true };
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function syncEmp009MetadataToFirestore(
  collectionName:
    | 'emp009_sources'
    | 'emp009_source_retrieval_logs'
    | 'emp009_indicators'
    | 'emp009_macro_observations'
    | 'emp009_data_vintages'
    | 'emp009_consensus_snapshots'
    | 'emp009_economic_events'
    | 'emp009_surprise_results'
    | 'emp009_regime_records'
    | 'emp009_scenario_records'
    | 'emp009_transmission_studies'
    | 'emp009_research_experiments'
    | 'emp009_test_registry'
    | 'emp009_test_executions'
    | 'emp009_audit_evidence'
    | 'emp009_reports'
    | 'emp009_integration_messages'
    | 'emp009_system_versions',
  docId: string,
  payload: Record<string, unknown>
): Promise<{ synced: boolean; reason?: string }> {
  const user = firebaseAuth.currentUser;
  if (!user || !user.emailVerified) {
    return { synced: false, reason: 'Firebase Auth user not signed in or email unverified; persisted in server SQLite only.' };
  }
  const safeId =
    collectionName === 'emp009_system_versions'
      ? docId.replace(/[^a-zA-Z0-9_.-]/g, '_').slice(0, 64)
      : docId.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 128);
  const path = `${collectionName}/${safeId}`;
  try {
    const baseDoc: Record<string, unknown> = { ...payload };
    if (collectionName === 'emp009_audit_evidence') {
      baseDoc.actorUid = user.uid;
    } else {
      baseDoc.ownerUid = user.uid;
    }
    if (
      collectionName === 'emp009_sources' ||
      collectionName === 'emp009_economic_events' ||
      collectionName === 'emp009_regime_records' ||
      collectionName === 'emp009_research_experiments' ||
      collectionName === 'emp009_test_registry' ||
      collectionName === 'emp009_system_versions'
    ) {
      baseDoc.updatedAt = serverTimestamp();
    }
    baseDoc.createdAt = serverTimestamp();
    await setDoc(doc(firestoreDb, collectionName, safeId), baseDoc);
    return { synced: true };
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function syncEmp012MetadataToFirestore(
  collectionName:
    | 'emp012_specs'
    | 'emp012_datasets'
    | 'emp012_engine_runs'
    | 'emp012_gate_decisions'
    | 'emp012_reports'
    | 'emp012_alerts'
    | 'emp012_audit_logs',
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
    const baseDoc: Record<string, unknown> = { ...payload };
    if (collectionName === 'emp012_audit_logs') {
      baseDoc.actorUid = user.uid;
    } else if (collectionName === 'emp012_gate_decisions') {
      baseDoc.approverUid = user.uid;
    } else {
      baseDoc.ownerUid = user.uid;
    }
    if (collectionName === 'emp012_alerts') {
      baseDoc.updatedAt = serverTimestamp();
    }
    baseDoc.createdAt = serverTimestamp();
    await setDoc(doc(firestoreDb, collectionName, safeId), baseDoc);
    return { synced: true };
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function syncEmp013MetadataToFirestore(
  collectionName:
    | 'emp013_contract_specs'
    | 'emp013_orders'
    | 'emp013_halt_events'
    | 'emp013_reconciliations'
    | 'emp013_incidents'
    | 'emp013_evidence_records'
    | 'emp013_reports'
    | 'emp013_test_runs'
    | 'emp013_audit_logs',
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
    const baseDoc: Record<string, unknown> = { ...payload };
    if (collectionName === 'emp013_audit_logs' || collectionName === 'emp013_evidence_records') {
      baseDoc.actorUid = user.uid;
    } else if (collectionName === 'emp013_halt_events') {
      baseDoc.requestedByUid = user.uid;
      baseDoc.updatedAt = serverTimestamp();
    } else {
      baseDoc.ownerUid = user.uid;
      if (collectionName === 'emp013_orders' || collectionName === 'emp013_incidents') {
        baseDoc.updatedAt = serverTimestamp();
      }
    }
    baseDoc.createdAt = serverTimestamp();
    await setDoc(doc(firestoreDb, collectionName, safeId), baseDoc);
    return { synced: true };
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function syncEmp014MetadataToFirestore(
  collectionName:
    | 'emp014_tasks'
    | 'emp014_findings'
    | 'emp014_reports'
    | 'emp014_audit_logs',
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
    const baseDoc: Record<string, unknown> = { ...payload };
    if (collectionName === 'emp014_audit_logs') {
      baseDoc.actorUid = user.uid;
    } else {
      baseDoc.ownerUid = user.uid;
      if (collectionName === 'emp014_tasks' || collectionName === 'emp014_findings') {
        baseDoc.updatedAt = serverTimestamp();
      }
    }
    baseDoc.createdAt = serverTimestamp();
    await setDoc(doc(firestoreDb, collectionName, safeId), baseDoc);
    return { synced: true };
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function syncInstitutionWorkspaceToFirestore(payload: {
  lastPage: string;
  activeFiltersJson?: string;
  draftStateJson?: string;
  preferencesJson?: string;
  lastTransactionId?: string;
}): Promise<{ synced: boolean; reason?: string }> {
  const user = firebaseAuth.currentUser;
  if (!user || !user.emailVerified) {
    return { synced: false, reason: 'Firebase Auth user not signed in; persisted on institutional server DB.' };
  }
  const path = `institution_workspaces/${user.uid}`;
  try {
    const docPayload: Record<string, unknown> = {
      userId: user.uid,
      ownerUid: user.uid,
      lastPage: payload.lastPage.slice(0, 64),
      updatedAt: serverTimestamp(),
    };
    if (payload.activeFiltersJson) docPayload.activeFiltersJson = payload.activeFiltersJson.slice(0, 4000);
    if (payload.draftStateJson) docPayload.draftStateJson = payload.draftStateJson.slice(0, 8000);
    if (payload.preferencesJson) docPayload.preferencesJson = payload.preferencesJson.slice(0, 4000);
    if (payload.lastTransactionId) docPayload.lastTransactionId = payload.lastTransactionId.slice(0, 128);
    await setDoc(doc(firestoreDb, 'institution_workspaces', user.uid), docPayload);
    return { synced: true };
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function syncInstitutionTransactionToFirestore(
  txId: string,
  payload: {
    txType: string;
    symbol: string;
    title: string;
    summary: string;
    status: string;
    pageContext: string;
  }
): Promise<{ synced: boolean; reason?: string }> {
  const user = firebaseAuth.currentUser;
  if (!user || !user.emailVerified) {
    return { synced: false, reason: 'Firebase Auth user not signed in; persisted on institutional server DB.' };
  }
  const safeId = txId.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 128);
  const path = `institution_transactions/${safeId}`;
  try {
    await setDoc(doc(firestoreDb, 'institution_transactions', safeId), {
      txId: safeId,
      ownerUid: user.uid,
      txType: payload.txType.slice(0, 64),
      symbol: payload.symbol.slice(0, 32),
      title: payload.title.slice(0, 200),
      summary: payload.summary.slice(0, 500),
      status: payload.status.slice(0, 32),
      pageContext: payload.pageContext.slice(0, 64),
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    return { synced: true };
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function syncTradingSessionToFirestore(
  sessionId: string,
  payload: {
    accountRef: string;
    symbol: string;
    mode: 'SIMULATION' | 'PAPER_ANALYSIS';
    openingBalance: number;
    currentBalance: number;
    closingBalance?: number | null;
    realizedPnl: number;
    operationsCount: number;
    status: 'OPEN' | 'CLOSED';
    openedAt: string;
    closedAt?: string | null;
    closingReportId?: string | null;
  }
): Promise<{ synced: boolean; reason?: string }> {
  const user = firebaseAuth.currentUser;
  if (!user || !user.emailVerified) {
    return { synced: false, reason: 'Firebase Auth user not signed in; persisted on institutional server DB.' };
  }
  const safeId = sessionId.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 128);
  const path = `trading_sessions/${safeId}`;
  try {
    const docData: Record<string, unknown> = {
      sessionId: safeId,
      ownerUid: user.uid,
      accountRef: payload.accountRef.slice(0, 64),
      symbol: payload.symbol.slice(0, 32),
      mode: payload.mode,
      openingBalance: payload.openingBalance,
      currentBalance: payload.currentBalance,
      realizedPnl: payload.realizedPnl,
      operationsCount: payload.operationsCount,
      status: payload.status,
      openedAt: payload.openedAt.slice(0, 64),
      updatedAt: serverTimestamp(),
    };
    if (typeof payload.closingBalance === 'number') docData.closingBalance = payload.closingBalance;
    if (payload.closedAt) docData.closedAt = payload.closedAt.slice(0, 64);
    if (payload.closingReportId) docData.closingReportId = payload.closingReportId.slice(0, 128);

    await setDoc(doc(firestoreDb, 'trading_sessions', safeId), docData, { merge: true });
    return { synced: true };
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function syncTradingOperationToFirestore(
  opId: string,
  payload: {
    sessionId: string;
    side: 'BUY' | 'SELL' | 'ADJUSTMENT';
    symbol: string;
    volume: number;
    entryPrice: number;
    exitPrice?: number | null;
    pnl: number;
    balanceAfter: number;
    status: string;
  }
): Promise<{ synced: boolean; reason?: string }> {
  const user = firebaseAuth.currentUser;
  if (!user || !user.emailVerified) {
    return { synced: false, reason: 'Firebase Auth user not signed in; persisted on institutional server DB.' };
  }
  const safeId = opId.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 128);
  const path = `trading_session_operations/${safeId}`;
  try {
    const docData: Record<string, unknown> = {
      opId: safeId,
      sessionId: payload.sessionId.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 128),
      ownerUid: user.uid,
      side: payload.side,
      symbol: payload.symbol.slice(0, 32),
      volume: payload.volume,
      entryPrice: payload.entryPrice,
      pnl: payload.pnl,
      balanceAfter: payload.balanceAfter,
      status: payload.status.slice(0, 32),
      createdAt: serverTimestamp(),
    };
    if (typeof payload.exitPrice === 'number') docData.exitPrice = payload.exitPrice;
    await setDoc(doc(firestoreDb, 'trading_session_operations', safeId), docData);
    return { synced: true };
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function syncTradingReportToFirestore(
  reportId: string,
  payload: {
    sessionId: string;
    openingBalance: number;
    closingBalance: number;
    totalPnl: number;
    totalOperations: number;
    buyCount: number;
    sellCount: number;
    reportHash: string;
  }
): Promise<{ synced: boolean; reason?: string }> {
  const user = firebaseAuth.currentUser;
  if (!user || !user.emailVerified) {
    return { synced: false, reason: 'Firebase Auth user not signed in; persisted on institutional server DB.' };
  }
  const safeId = reportId.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 128);
  const path = `trading_session_reports/${safeId}`;
  try {
    await setDoc(doc(firestoreDb, 'trading_session_reports', safeId), {
      reportId: safeId,
      sessionId: payload.sessionId.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 128),
      ownerUid: user.uid,
      openingBalance: payload.openingBalance,
      closingBalance: payload.closingBalance,
      totalPnl: payload.totalPnl,
      totalOperations: payload.totalOperations,
      buyCount: payload.buyCount,
      sellCount: payload.sellCount,
      reportHash: payload.reportHash,
      createdAt: serverTimestamp(),
    });
    return { synced: true };
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function fetchTradingSessionsFromFirestore(): Promise<Array<Record<string, unknown>>> {
  const user = firebaseAuth.currentUser;
  if (!user || !user.emailVerified) return [];
  const path = 'trading_sessions';
  try {
    const q = query(
      collection(firestoreDb, 'trading_sessions'),
      where('ownerUid', '==', user.uid),
      limit(50)
    );
    const snap = await getDocs(q);
    return snap.docs.map((d) => d.data() as Record<string, unknown>);
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}





