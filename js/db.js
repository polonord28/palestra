// On-device storage (REQ-007) with IndexedDB. Two stores:
//   sessions  the workout sheet (one record per session, exercises inside)
//   workouts  the history, plus at most one workout with status 'in_progress'
// Nothing leaves the phone.

const DB_NAME = 'palestra';
const DB_VERSION = 1;
export const STORE_SESSIONS = 'sessions';
export const STORE_WORKOUTS = 'workouts';

let openDatabasePromise = null;

function openDatabase() {
  if (openDatabasePromise !== null) {
    return openDatabasePromise;
  }
  openDatabasePromise = new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const database = request.result;
      if (!database.objectStoreNames.contains(STORE_SESSIONS)) {
        database.createObjectStore(STORE_SESSIONS, { keyPath: 'id' });
      }
      if (!database.objectStoreNames.contains(STORE_WORKOUTS)) {
        database.createObjectStore(STORE_WORKOUTS, { keyPath: 'id' });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  return openDatabasePromise;
}

// Resolves when the transaction is committed, so the data is really saved.
function waitForTransaction(transaction) {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error);
    transaction.onabort = () => reject(transaction.error);
  });
}

export async function getAllRecords(storeName) {
  const database = await openDatabase();
  return new Promise((resolve, reject) => {
    const request = database.transaction(storeName, 'readonly').objectStore(storeName).getAll();
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

export async function putRecord(storeName, record) {
  const database = await openDatabase();
  const transaction = database.transaction(storeName, 'readwrite');
  transaction.objectStore(storeName).put(record);
  await waitForTransaction(transaction);
}

export async function putRecords(storeName, records) {
  const database = await openDatabase();
  const transaction = database.transaction(storeName, 'readwrite');
  const store = transaction.objectStore(storeName);
  for (const record of records) {
    store.put(record);
  }
  await waitForTransaction(transaction);
}

export async function deleteRecord(storeName, id) {
  const database = await openDatabase();
  const transaction = database.transaction(storeName, 'readwrite');
  transaction.objectStore(storeName).delete(id);
  await waitForTransaction(transaction);
}

// Restore from backup: replaces everything in one transaction, so a failure
// leaves the old data untouched.
export async function replaceAllData(sessions, workouts) {
  const database = await openDatabase();
  const transaction = database.transaction([STORE_SESSIONS, STORE_WORKOUTS], 'readwrite');
  const sessionStore = transaction.objectStore(STORE_SESSIONS);
  const workoutStore = transaction.objectStore(STORE_WORKOUTS);
  sessionStore.clear();
  workoutStore.clear();
  for (const session of sessions) {
    sessionStore.put(session);
  }
  for (const workout of workouts) {
    workoutStore.put(workout);
  }
  await waitForTransaction(transaction);
}
