import { initializeApp } from 'firebase/app';
import { getAuth, connectAuthEmulator } from 'firebase/auth';
import { initializeFirestore, connectFirestoreEmulator, persistentLocalCache, persistentMultipleTabManager } from 'firebase/firestore';
import { getStorage, connectStorageEmulator } from 'firebase/storage';
import { EMU, firebaseConfig } from './config';

export const app = initializeApp(firebaseConfig);
export const auth = getAuth(app);
// Saved on the phone (IndexedDB), so a cold start with no signal still knows the household and shows the last visits.
// Emulator runs only: long polling, because the phone sim intercepts every request and can't pass a streaming one.
const localCache = persistentLocalCache({ tabManager: persistentMultipleTabManager() });
export const db = initializeFirestore(app, EMU ? { localCache, experimentalForceLongPolling: true } : { localCache });
export const storage = getStorage(app);
// A clip or still that can't be fetched says so after 10 s instead of retrying silently for 2 min.
storage.maxOperationRetryTime = 10_000;
if (EMU) {
  connectAuthEmulator(auth, 'http://127.0.0.1:9119', { disableWarnings: true });
  connectFirestoreEmulator(db, '127.0.0.1', 8180);
  connectStorageEmulator(storage, '127.0.0.1', 9219);
}
