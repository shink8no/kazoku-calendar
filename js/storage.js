/**
 * IndexedDB storage wrapper ('family-calendar-db', v2) with graceful fallback
 * to an in-memory Map when IndexedDB is unavailable, blocked, or closed by iOS Safari.
 *
 * Stores:
 * - events      (keyPath: 'id')   — Google Calendar cached events ONLY (strictly isolated from demo)
 * - demo_events (keyPath: 'id')   — Local Demo Mode events ONLY
 * - outbox      (keyPath: 'opId') — Queued offline Google mutations (with monotonic seq & coalescing)
 * - meta        (keyPath: 'key')  — App settings & sync metadata
 */

const DB_NAME = 'family-calendar-db';
const DB_VERSION = 2;
const STORE_EVENTS = 'events';
const STORE_DEMO_EVENTS = 'demo_events';
const STORE_OUTBOX = 'outbox';
const STORE_META = 'meta';

let dbPromise = null;
let useMemoryFallback = false;
let outboxSeqCounter = 0;

const memStores = {
  [STORE_EVENTS]: new Map(),
  [STORE_DEMO_EVENTS]: new Map(),
  [STORE_OUTBOX]: new Map(),
  [STORE_META]: new Map(),
};

function cloneValue(val) {
  if (val === undefined || val === null) return val;
  if (typeof structuredClone === 'function') {
    try {
      return structuredClone(val);
    } catch {
      // fall through
    }
  }
  return JSON.parse(JSON.stringify(val));
}

export function isUsingMemoryFallback() {
  return useMemoryFallback;
}

function openDb() {
  if (useMemoryFallback) return Promise.resolve(null);
  if (dbPromise) return dbPromise;

  if (typeof indexedDB === 'undefined' || !indexedDB) {
    useMemoryFallback = true;
    return Promise.resolve(null);
  }

  dbPromise = new Promise((resolve) => {
    try {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_EVENTS)) {
          db.createObjectStore(STORE_EVENTS, { keyPath: 'id' });
        }
        if (!db.objectStoreNames.contains(STORE_DEMO_EVENTS)) {
          db.createObjectStore(STORE_DEMO_EVENTS, { keyPath: 'id' });
        }
        if (!db.objectStoreNames.contains(STORE_OUTBOX)) {
          db.createObjectStore(STORE_OUTBOX, { keyPath: 'opId' });
        }
        if (!db.objectStoreNames.contains(STORE_META)) {
          db.createObjectStore(STORE_META, { keyPath: 'key' });
        }
      };
      req.onsuccess = () => {
        const db = req.result;
        db.onversionchange = () => {
          db.close();
          dbPromise = null;
        };
        // iOS Safari may close backgrounded IDB handles; clear cached promise so next call reopens
        db.onclose = () => {
          dbPromise = null;
        };
        resolve(db);
      };
      req.onerror = () => {
        useMemoryFallback = true;
        dbPromise = null;
        resolve(null);
      };
      req.onblocked = () => {
        useMemoryFallback = true;
        dbPromise = null;
        resolve(null);
      };
    } catch {
      useMemoryFallback = true;
      dbPromise = null;
      resolve(null);
    }
  });

  return dbPromise;
}

async function runTx(storeName, mode, fn, retried = false) {
  const db = await openDb();
  if (!db) return null;

  try {
    return await new Promise((resolve, reject) => {
      try {
        const tx = db.transaction(storeName, mode);
        const store = tx.objectStore(storeName);
        let result;
        const req = fn(store);
        if (req && typeof req === 'object' && 'onsuccess' in req) {
          req.onsuccess = () => {
            result = req.result;
          };
        }
        tx.oncomplete = () => resolve(result);
        tx.onerror = () => reject(tx.error || new Error('IndexedDB transaction failed'));
        tx.onabort = () => reject(tx.error || new Error('IndexedDB transaction aborted'));
      } catch (err) {
        reject(err);
      }
    });
  } catch (err) {
    // Recover from Safari closing a backgrounded IDBDatabase connection
    if (!retried && err && (err.name === 'InvalidStateError' || err.name === 'TransactionInactiveError')) {
      dbPromise = null;
      return runTx(storeName, mode, fn, true);
    }
    throw err;
  }
}

// ============================================================================
// Meta Store
// ============================================================================

export async function getMeta(key) {
  const db = await openDb();
  if (!db) {
    return memStores[STORE_META].has(key)
      ? cloneValue(memStores[STORE_META].get(key))
      : undefined;
  }
  const rec = await runTx(STORE_META, 'readonly', (s) => s.get(key));
  return rec ? rec.val : undefined;
}

export async function setMeta(key, val) {
  const db = await openDb();
  if (!db) {
    memStores[STORE_META].set(key, cloneValue(val));
    return;
  }
  await runTx(STORE_META, 'readwrite', (s) => s.put({ key, val }));
}

/**
 * Delete all meta entries whose key starts with prefix (e.g. 'syncToken:').
 * @param {string} prefix
 * @returns {Promise<void>}
 */
export async function deleteMetaByPrefix(prefix) {
  if (!prefix) return;
  const db = await openDb();
  if (!db) {
    for (const k of Array.from(memStores[STORE_META].keys())) {
      if (String(k).startsWith(prefix)) memStores[STORE_META].delete(k);
    }
    return;
  }
  const all = await runTx(STORE_META, 'readonly', (s) => s.getAllKeys());
  const keys = Array.isArray(all) ? all.filter((k) => String(k).startsWith(prefix)) : [];
  if (keys.length === 0) return;
  await runTx(STORE_META, 'readwrite', (s) => {
    for (const k of keys) s.delete(k);
  });
}

// ============================================================================
// Generic Store Helpers (shared by events & demo_events)
// ============================================================================

async function getAllFromStore(storeName) {
  const db = await openDb();
  if (!db) {
    return Array.from(memStores[storeName].values()).map(cloneValue);
  }
  const list = await runTx(storeName, 'readonly', (s) => s.getAll());
  return Array.isArray(list) ? list : [];
}

async function putOneInStore(storeName, ev) {
  if (!ev || !ev.id) throw new Error('Event must have an id');
  const db = await openDb();
  if (!db) {
    memStores[storeName].set(ev.id, cloneValue(ev));
    return;
  }
  await runTx(storeName, 'readwrite', (s) => s.put(ev));
}

async function putManyInStore(storeName, evs) {
  if (!Array.isArray(evs) || evs.length === 0) return;
  const db = await openDb();
  if (!db) {
    for (const ev of evs) {
      if (ev && ev.id) memStores[storeName].set(ev.id, cloneValue(ev));
    }
    return;
  }
  await runTx(storeName, 'readwrite', (s) => {
    for (const ev of evs) {
      if (ev && ev.id) s.put(ev);
    }
  });
}

async function deleteOneFromStore(storeName, id) {
  const db = await openDb();
  if (!db) {
    memStores[storeName].delete(id);
    return;
  }
  await runTx(storeName, 'readwrite', (s) => s.delete(id));
}

async function clearStore(storeName) {
  const db = await openDb();
  if (!db) {
    memStores[storeName].clear();
    return;
  }
  await runTx(storeName, 'readwrite', (s) => s.clear());
}

/**
 * Atomically replace all records in a store within a single transaction.
 */
async function replaceAllInStore(storeName, evs) {
  const list = Array.isArray(evs) ? evs : [];
  const db = await openDb();
  if (!db) {
    memStores[storeName].clear();
    for (const ev of list) {
      if (ev && ev.id) memStores[storeName].set(ev.id, cloneValue(ev));
    }
    return;
  }
  await runTx(storeName, 'readwrite', (s) => {
    s.clear();
    for (const ev of list) {
      if (ev && ev.id) s.put(ev);
    }
  });
}

// ============================================================================
// Google Calendar Cached Events Store ('events')
// ============================================================================

export function getAllEvents() {
  return getAllFromStore(STORE_EVENTS);
}

export function putEvent(ev) {
  return putOneInStore(STORE_EVENTS, ev);
}

export function putEvents(evs) {
  return putManyInStore(STORE_EVENTS, evs);
}

export function deleteEventRecord(id) {
  return deleteOneFromStore(STORE_EVENTS, id);
}

export function clearAllEvents() {
  return clearStore(STORE_EVENTS);
}

export function replaceAllEvents(evs) {
  return replaceAllInStore(STORE_EVENTS, evs);
}

// ============================================================================
// Local Demo Mode Events Store ('demo_events') — strictly isolated from Google
// ============================================================================

export function getAllDemoEvents() {
  return getAllFromStore(STORE_DEMO_EVENTS);
}

export function putDemoEvent(ev) {
  return putOneInStore(STORE_DEMO_EVENTS, ev);
}

export function putDemoEvents(evs) {
  return putManyInStore(STORE_DEMO_EVENTS, evs);
}

export function deleteDemoEventRecord(id) {
  return deleteOneFromStore(STORE_DEMO_EVENTS, id);
}

export function clearAllDemoEvents() {
  return clearStore(STORE_DEMO_EVENTS);
}

export function replaceAllDemoEvents(evs) {
  return replaceAllInStore(STORE_DEMO_EVENTS, evs);
}

// ============================================================================
// Outbox Store ('outbox') with monotonic seq & mutation coalescing
// ============================================================================

async function nextOutboxSeq(existingOps) {
  let maxSeq = outboxSeqCounter;
  for (const item of existingOps) {
    if (typeof item.seq === 'number' && item.seq > maxSeq) {
      maxSeq = item.seq;
    }
  }
  outboxSeqCounter = maxSeq + 1;
  return outboxSeqCounter;
}

/**
 * Enqueue an offline mutation with automatic coalescing:
 * - update targeting pending create (tempId === eventId): merge payload into create op in-place
 * - delete targeting pending create (tempId === eventId): cancel create op & enqueue nothing
 * - update targeting pending update: merge payload in-place preserving original server etag
 * - delete targeting pending update: replace update with delete preserving original server etag
 *
 * @param {object} op - { opId?, type: 'create'|'update'|'delete', eventId?, tempId?, calendarId?, payload?, etag?, createdAt? }
 * @returns {Promise<object | null>}
 */
export async function enqueueOutbox(op) {
  const existing = await getOutbox();
  const targetId = op.eventId || op.tempId;

  if (op.type === 'update' && targetId) {
    const pendingCreate = existing.find((item) => item.type === 'create' && item.tempId === targetId);
    if (pendingCreate) {
      const merged = {
        ...pendingCreate,
        payload: { ...(pendingCreate.payload || {}), ...(op.payload || {}) },
        updatedAt: new Date().toISOString(),
      };
      await putOutboxRecord(merged);
      return merged;
    }

    const pendingUpdate = existing.find((item) => item.type === 'update' && item.eventId === targetId);
    if (pendingUpdate) {
      const merged = {
        ...pendingUpdate,
        payload: { ...(pendingUpdate.payload || {}), ...(op.payload || {}) },
        // Preserve original server etag
        etag: pendingUpdate.etag || op.etag,
        updatedAt: new Date().toISOString(),
      };
      await putOutboxRecord(merged);
      return merged;
    }
  }

  if (op.type === 'delete' && targetId) {
    const pendingCreate = existing.find((item) => item.type === 'create' && item.tempId === targetId);
    if (pendingCreate) {
      // Never existed on server: remove pending create and enqueue nothing!
      await removeOutbox(pendingCreate.opId);
      return null;
    }

    const pendingUpdate = existing.find((item) => item.type === 'update' && item.eventId === targetId);
    if (pendingUpdate) {
      const replaced = {
        opId: pendingUpdate.opId,
        seq: pendingUpdate.seq,
        createdAt: pendingUpdate.createdAt,
        calendarId: op.calendarId || pendingUpdate.calendarId,
        type: 'delete',
        eventId: targetId,
        etag: pendingUpdate.etag || op.etag,
      };
      await putOutboxRecord(replaced);
      return replaced;
    }
  }

  const seq = await nextOutboxSeq(existing);
  const record = {
    opId: op.opId || `op_${Date.now()}_${seq}_${Math.random().toString(36).slice(2, 6)}`,
    seq,
    createdAt: op.createdAt || new Date().toISOString(),
    ...op,
  };
  await putOutboxRecord(record);
  return record;
}

async function putOutboxRecord(record) {
  const db = await openDb();
  if (!db) {
    memStores[STORE_OUTBOX].set(record.opId, cloneValue(record));
    return;
  }
  await runTx(STORE_OUTBOX, 'readwrite', (s) => s.put(record));
}

/**
 * Return all pending outbox operations ordered deterministically by monotonic seq ascending.
 * @returns {Promise<Array<object>>}
 */
export async function getOutbox() {
  const db = await openDb();
  let items;
  if (!db) {
    items = Array.from(memStores[STORE_OUTBOX].values()).map(cloneValue);
  } else {
    const list = await runTx(STORE_OUTBOX, 'readonly', (s) => s.getAll());
    items = Array.isArray(list) ? list : [];
  }
  return items.sort((a, b) => {
    const seqA = typeof a.seq === 'number' ? a.seq : Number.MAX_SAFE_INTEGER;
    const seqB = typeof b.seq === 'number' ? b.seq : Number.MAX_SAFE_INTEGER;
    if (seqA !== seqB) return seqA - seqB;
    return String(a.createdAt || '').localeCompare(String(b.createdAt || ''));
  });
}

export async function removeOutbox(opId) {
  const db = await openDb();
  if (!db) {
    memStores[STORE_OUTBOX].delete(opId);
    return;
  }
  await runTx(STORE_OUTBOX, 'readwrite', (s) => s.delete(opId));
}

export async function clearOutbox() {
  await clearStore(STORE_OUTBOX);
}

/**
 * Wipe all local data across events, demo_events, outbox, and meta stores.
 * @returns {Promise<void>}
 */
export async function clearAllLocalData() {
  memStores[STORE_EVENTS].clear();
  memStores[STORE_DEMO_EVENTS].clear();
  memStores[STORE_OUTBOX].clear();
  memStores[STORE_META].clear();

  const db = await openDb();
  if (!db) return;

  await Promise.all([
    runTx(STORE_EVENTS, 'readwrite', (s) => s.clear()),
    runTx(STORE_DEMO_EVENTS, 'readwrite', (s) => s.clear()),
    runTx(STORE_OUTBOX, 'readwrite', (s) => s.clear()),
    runTx(STORE_META, 'readwrite', (s) => s.clear()),
  ]);
}
