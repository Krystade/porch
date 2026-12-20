import { initializeApp } from 'firebase/app';
import { getAuth, connectAuthEmulator } from 'firebase/auth';
import { getFirestore, initializeFirestore, connectFirestoreEmulator } from 'firebase/firestore';
import { getStorage, connectStorageEmulator } from 'firebase/storage';
import { EMU, firebaseConfig } from './config';

export const app = initializeApp(firebaseConfig);
export const auth = getAuth(app);
// Emulator runs only: long polling, because the phone sim intercepts every request and can't pass a streaming one.
export const db = EMU ? initializeFirestore(app, { experimentalForceLongPolling: true }) : getFirestore(app);
export const storage = getStorage(app);
if (EMU) {
  connectAuthEmulator(auth, 'http://127.0.0.1:9119', { disableWarnings: true });
  connectFirestoreEmulator(db, '127.0.0.1', 8180);
  connectStorageEmulator(storage, '127.0.0.1', 9219);
}
