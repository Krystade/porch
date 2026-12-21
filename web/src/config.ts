// Public by design (Firebase web config + the VAPID *public* key). Security is in firestore.rules / storage.rules.
// Emulator wiring only exists in dev builds: a production bundle can never be pointed at 127.0.0.1.
export const EMU = import.meta.env.DEV && import.meta.env.VITE_EMU === '1';
export const firebaseConfig = EMU
  ? { apiKey: 'demo', authDomain: 'demo-porch.firebaseapp.com', projectId: 'demo-porch', storageBucket: 'demo-porch.appspot.com', appId: 'demo' }
  : { apiKey: 'AIzaSyBCStMys08F-FsHAzdnugbFO27BxhsenuY', authDomain: 'krystade-porch.firebaseapp.com', projectId: 'krystade-porch',
      storageBucket: 'krystade-porch.firebasestorage.app', messagingSenderId: '521621718932', appId: '1:521621718932:web:8f42844c3f16e4641af181' };
export const VAPID_PUBLIC_KEY = 'BO2MKNWH1DnZ3_zA71nIrFP1fepKVu5gqNoL9SAUXCv3S2bQi1oML8Asgzmvi9jKlW33co_ovkn6S5r6peMsLRc';
export const RECORDER_STALE_MS = 3 * 60_000;
/** Everyone signs in to one shared account with the household code as its password (set on the PC: npm -w recorder run code). */
export const HOUSEHOLD_EMAIL = 'household@krystade-porch.firebaseapp.com';
