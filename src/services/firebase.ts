import { initializeApp, getApps, getApp } from 'firebase/app';
import {
  getAuth,
  GoogleAuthProvider,
  signInWithPopup,
  signInAnonymously,
  signOut,
  onAuthStateChanged,
  User,
} from 'firebase/auth';
import {
  getFirestore,
  doc,
  getDoc,
  setDoc,
  collection,
  query,
  where,
  getDocs,
  deleteDoc,
  getDocFromServer,
} from 'firebase/firestore';
import firebaseConfig from '../../firebase-applet-config.json';
import { PaperAccount, PaperOrder, TradingJournalEntry, RiskLimits } from '../types/trading';
import { DEFAULT_RISK_LIMITS } from './riskEngine';

// Initialize Firebase App
const app = getApps().length === 0 ? initializeApp(firebaseConfig) : getApp();
export const auth = getAuth(app);
export const db = firebaseConfig.firestoreDatabaseId
  ? getFirestore(app, firebaseConfig.firestoreDatabaseId)
  : getFirestore(app);

// Test Firestore connection on boot per Firebase skill instruction
async function testConnection() {
  try {
    await getDocFromServer(doc(db, 'test', 'connection'));
  } catch (error) {
    if (error instanceof Error && error.message.includes('the client is offline')) {
      console.warn('[Firebase] Client is offline or Firestore database is provisioning.');
    }
  }
}
testConnection();

// Google Auth Provider
const googleProvider = new GoogleAuthProvider();

export async function loginWithGoogle(): Promise<User> {
  const result = await signInWithPopup(auth, googleProvider);
  return result.user;
}

export async function loginAsGuest(): Promise<User> {
  const result = await signInAnonymously(auth);
  return result.user;
}

export async function logout(): Promise<void> {
  await signOut(auth);
}

// ----------------------------------------------------
// LocalStorage Fallback Helper (Guarantees immediate zero-lag UX & offline resilience)
// ----------------------------------------------------
function getLocal<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(`marketmind:${key}`);
    return raw ? JSON.parse(raw) : fallback;
  } catch {
    return fallback;
  }
}

function setLocal<T>(key: string, data: T): void {
  try {
    localStorage.setItem(`marketmind:${key}`, JSON.stringify(data));
  } catch (err) {
    console.warn('LocalStorage error:', err);
  }
}

function stripUndefined<T extends Record<string, any>>(obj: T): T {
  const clean: Record<string, any> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (v !== undefined) clean[k] = v;
  }
  return clean as T;
}

// ----------------------------------------------------
// Paper Trading Persistence
// ----------------------------------------------------
const INITIAL_ACCOUNT_BALANCE = 10000;

export async function getPaperAccount(userId: string): Promise<PaperAccount> {
  const localKey = `account:${userId || 'guest'}`;
  const defaultAccount: PaperAccount = {
    userId: userId || 'guest',
    balance: INITIAL_ACCOUNT_BALANCE,
    initialBalance: INITIAL_ACCOUNT_BALANCE,
    currency: 'USD',
    equity: INITIAL_ACCOUNT_BALANCE,
    margin: 0,
    freeMargin: INITIAL_ACCOUNT_BALANCE,
    marginLevel: 0,
    leverage: 100,
    realizedPnl: 0,
    unrealizedPnl: 0,
    totalReturnPercent: 0,
    winRate: 0,
    totalTrades: 0,
    updatedAt: new Date().toISOString(),
  };

  const localAcc = getLocal<PaperAccount>(localKey, defaultAccount);

  if (!userId) return localAcc;

  try {
    const docRef = doc(db, 'paperAccounts', userId);
    const snap = await getDoc(docRef);
    if (snap.exists()) {
      const data = snap.data() as PaperAccount;
      setLocal(localKey, data);
      return data;
    } else {
      await setDoc(docRef, localAcc);
    }
  } catch (err) {
    console.warn('Firestore getPaperAccount fallback to local:', err);
  }

  return localAcc;
}

export async function savePaperAccount(account: PaperAccount): Promise<void> {
  const localKey = `account:${account.userId || 'guest'}`;
  setLocal(localKey, account);

  if (account.userId && account.userId !== 'guest') {
    try {
      const docRef = doc(db, 'paperAccounts', account.userId);
      await setDoc(docRef, stripUndefined(account), { merge: true });
    } catch (err) {
      console.warn('Firestore savePaperAccount error:', err);
    }
  }
}

// ----------------------------------------------------
// Paper Orders Persistence
// ----------------------------------------------------
export async function getPaperOrders(userId: string): Promise<PaperOrder[]> {
  const localKey = `orders:${userId || 'guest'}`;
  const localOrders = getLocal<PaperOrder[]>(localKey, []);

  if (!userId || userId === 'guest') return localOrders;

  try {
    const q = query(collection(db, 'paperOrders'), where('userId', '==', userId));
    const snap = await getDocs(q);
    if (!snap.empty) {
      const orders = snap.docs.map((d) => d.data() as PaperOrder);
      setLocal(localKey, orders);
      return orders;
    }
  } catch (err) {
    console.warn('Firestore getPaperOrders fallback to local:', err);
  }

  return localOrders;
}

export async function savePaperOrder(order: PaperOrder): Promise<void> {
  const localKey = `orders:${order.userId || 'guest'}`;
  const current = getLocal<PaperOrder[]>(localKey, []);
  const index = current.findIndex((o) => o.id === order.id);
  if (index >= 0) {
    current[index] = order;
  } else {
    current.unshift(order);
  }
  setLocal(localKey, current);

  if (order.userId && order.userId !== 'guest') {
    try {
      const docRef = doc(db, 'paperOrders', order.id);
      await setDoc(docRef, stripUndefined(order), { merge: true });
    } catch (err) {
      console.warn('Firestore savePaperOrder error:', err);
    }
  }
}

// ----------------------------------------------------
// Watchlists Persistence
// ----------------------------------------------------
export interface WatchlistItem {
  id: string;
  userId: string;
  symbol: string;
  name: string;
  market: string;
  notes?: string;
  addedAt: string;
}

const DEFAULT_WATCHLIST: WatchlistItem[] = [
  { id: 'w1', userId: 'default', symbol: 'BTC', name: 'Bitcoin', market: 'crypto', addedAt: new Date().toISOString() },
  { id: 'w2', userId: 'default', symbol: 'ETH', name: 'Ethereum', market: 'crypto', addedAt: new Date().toISOString() },
  { id: 'w3', userId: 'default', symbol: 'AAPL', name: 'Apple Inc.', market: 'stocks', addedAt: new Date().toISOString() },
  { id: 'w4', userId: 'default', symbol: 'NVDA', name: 'NVIDIA Corp.', market: 'stocks', addedAt: new Date().toISOString() },
  { id: 'w5', userId: 'default', symbol: 'EUR/USD', name: 'Euro / US Dollar', market: 'forex', addedAt: new Date().toISOString() },
];

export async function getWatchlist(userId: string): Promise<WatchlistItem[]> {
  const localKey = `watchlist:${userId || 'guest'}`;
  const localList = getLocal<WatchlistItem[]>(localKey, DEFAULT_WATCHLIST);

  if (!userId || userId === 'guest') return localList;

  try {
    const q = query(collection(db, 'watchlists'), where('userId', '==', userId));
    const snap = await getDocs(q);
    if (!snap.empty) {
      const items = snap.docs.map((d) => d.data() as WatchlistItem);
      setLocal(localKey, items);
      return items;
    }
  } catch (err) {
    console.warn('Firestore getWatchlist fallback:', err);
  }

  return localList;
}

export async function addToWatchlist(item: WatchlistItem): Promise<void> {
  const localKey = `watchlist:${item.userId || 'guest'}`;
  const current = getLocal<WatchlistItem[]>(localKey, DEFAULT_WATCHLIST);
  if (!current.some((w) => w.symbol === item.symbol && w.market === item.market)) {
    current.unshift(item);
    setLocal(localKey, current);
  }

  if (item.userId && item.userId !== 'guest') {
    try {
      await setDoc(doc(db, 'watchlists', item.id), stripUndefined(item));
    } catch (err) {
      console.warn('Firestore addToWatchlist error:', err);
    }
  }
}

export async function removeFromWatchlist(userId: string, itemId: string): Promise<void> {
  const localKey = `watchlist:${userId || 'guest'}`;
  const current = getLocal<WatchlistItem[]>(localKey, DEFAULT_WATCHLIST);
  const updated = current.filter((w) => w.id !== itemId);
  setLocal(localKey, updated);

  if (userId && userId !== 'guest') {
    try {
      await deleteDoc(doc(db, 'watchlists', itemId));
    } catch (err) {
      console.warn('Firestore removeFromWatchlist error:', err);
    }
  }
}

// ----------------------------------------------------
// Trading Journal Persistence
// ----------------------------------------------------
export async function getTradingJournals(userId: string): Promise<TradingJournalEntry[]> {
  const localKey = `journals:${userId || 'guest'}`;
  const localJournals = getLocal<TradingJournalEntry[]>(localKey, []);

  if (!userId || userId === 'guest') return localJournals;

  try {
    const q = query(collection(db, 'tradingJournals'), where('userId', '==', userId));
    const snap = await getDocs(q);
    if (!snap.empty) {
      const list = snap.docs.map((d) => d.data() as TradingJournalEntry);
      setLocal(localKey, list);
      return list;
    }
  } catch (err) {
    console.warn('Firestore getTradingJournals fallback:', err);
  }

  return localJournals;
}

export async function saveTradingJournal(entry: TradingJournalEntry): Promise<void> {
  const localKey = `journals:${entry.userId || 'guest'}`;
  const current = getLocal<TradingJournalEntry[]>(localKey, []);
  const index = current.findIndex((j) => j.id === entry.id);
  if (index >= 0) {
    current[index] = entry;
  } else {
    current.unshift(entry);
  }
  setLocal(localKey, current);

  if (entry.userId && entry.userId !== 'guest') {
    try {
      await setDoc(doc(db, 'tradingJournals', entry.id), stripUndefined(entry), { merge: true });
    } catch (err) {
      console.warn('Firestore saveTradingJournal error:', err);
    }
  }
}

// ----------------------------------------------------
// User Settings & Risk Limits Persistence
// ----------------------------------------------------
export async function getUserRiskLimits(userId: string): Promise<RiskLimits> {
  const localKey = `riskLimits:${userId || 'guest'}`;
  const localLimits = getLocal<RiskLimits>(localKey, DEFAULT_RISK_LIMITS);

  if (!userId || userId === 'guest') return localLimits;

  try {
    const docRef = doc(db, 'userSettings', userId);
    const snap = await getDoc(docRef);
    if (snap.exists()) {
      const data = snap.data();
      if (data.riskLimits) {
        setLocal(localKey, data.riskLimits);
        return data.riskLimits;
      }
    }
  } catch (err) {
    console.warn('Firestore getUserRiskLimits fallback:', err);
  }

  return localLimits;
}

export async function saveUserRiskLimits(userId: string, limits: RiskLimits): Promise<void> {
  const localKey = `riskLimits:${userId || 'guest'}`;
  setLocal(localKey, limits);

  if (userId && userId !== 'guest') {
    try {
      await setDoc(doc(db, 'userSettings', userId), { userId, riskLimits: limits, updatedAt: new Date().toISOString() }, { merge: true });
    } catch (err) {
      console.warn('Firestore saveUserRiskLimits error:', err);
    }
  }
}

// ----------------------------------------------------
// Structured Firestore Error Handler (Firebase Integration Skill)
// ----------------------------------------------------
export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
  };
}

export function handleFirestoreError(error: unknown, operationType: OperationType, path: string | null): never {
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: auth.currentUser?.uid,
      email: auth.currentUser?.email,
      emailVerified: auth.currentUser?.emailVerified,
      isAnonymous: auth.currentUser?.isAnonymous,
      tenantId: auth.currentUser?.tenantId,
    },
    operationType,
    path,
  };
  console.error('Firestore Error: ', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

// ----------------------------------------------------
// Chart Drawings Persistence (Per User & Instrument)
// ----------------------------------------------------
import type { ChartDrawing } from '../types/market';

export async function getChartDrawings(userId: string, symbol: string): Promise<ChartDrawing[]> {
  const cleanSym = symbol.toUpperCase();
  const localKey = `drawings:${userId || 'guest'}:${cleanSym}`;
  const localDrawings = getLocal<ChartDrawing[]>(localKey, []);

  if (!userId || userId === 'guest') return localDrawings;

  try {
    const q = query(
      collection(db, 'chartDrawings'),
      where('userId', '==', userId),
      where('symbol', '==', cleanSym)
    );
    const snap = await getDocs(q);
    if (!snap.empty) {
      const items = snap.docs.map((d) => d.data() as ChartDrawing);
      setLocal(localKey, items);
      return items;
    }
  } catch (err) {
    console.warn('Firestore getChartDrawings fallback:', err);
  }

  return localDrawings;
}

export async function saveChartDrawing(drawing: ChartDrawing): Promise<void> {
  const cleanSym = drawing.symbol.toUpperCase();
  const localKey = `drawings:${drawing.userId || 'guest'}:${cleanSym}`;
  const current = getLocal<ChartDrawing[]>(localKey, []);
  const sanitized: ChartDrawing = {
    id: drawing.id.slice(0, 128),
    userId: drawing.userId.slice(0, 128),
    symbol: cleanSym.slice(0, 32),
    market: drawing.market.slice(0, 32),
    type: drawing.type,
    price: Number(drawing.price),
    ...(drawing.price2 !== undefined ? { price2: Number(drawing.price2) } : {}),
    ...(drawing.time1 !== undefined ? { time1: Number(drawing.time1) } : {}),
    ...(drawing.time2 !== undefined ? { time2: Number(drawing.time2) } : {}),
    label: drawing.label.slice(0, 64),
    ...(drawing.color ? { color: drawing.color.slice(0, 32) } : {}),
    createdAt: drawing.createdAt,
  };

  const idx = current.findIndex((d) => d.id === sanitized.id);
  if (idx >= 0) current[idx] = sanitized;
  else current.push(sanitized);
  setLocal(localKey, current);

  if (drawing.userId && drawing.userId !== 'guest') {
    try {
      await setDoc(doc(db, 'chartDrawings', sanitized.id), sanitized);
    } catch (err) {
      console.warn('Firestore saveChartDrawing error:', err);
    }
  }
}

export async function deleteChartDrawing(userId: string, symbol: string, drawingId: string): Promise<void> {
  const cleanSym = symbol.toUpperCase();
  const localKey = `drawings:${userId || 'guest'}:${cleanSym}`;
  const current = getLocal<ChartDrawing[]>(localKey, []);
  setLocal(localKey, current.filter((d) => d.id !== drawingId));

  if (userId && userId !== 'guest') {
    try {
      await deleteDoc(doc(db, 'chartDrawings', drawingId));
    } catch (err) {
      console.warn('Firestore deleteChartDrawing error:', err);
    }
  }
}

export async function clearChartDrawings(userId: string, symbol: string): Promise<void> {
  const cleanSym = symbol.toUpperCase();
  const localKey = `drawings:${userId || 'guest'}:${cleanSym}`;
  const current = getLocal<ChartDrawing[]>(localKey, []);
  setLocal(localKey, []);

  if (userId && userId !== 'guest') {
    for (const d of current) {
      try {
        await deleteDoc(doc(db, 'chartDrawings', d.id));
      } catch (err) {
        console.warn('Firestore clearChartDrawings item error:', err);
      }
    }
  }
}

