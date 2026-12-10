import { TableConfig } from '@/table/table-config';

// The Firebase SDK is loaded on demand, so it stays out of the main bundle (and out of upstream's
// local-only build entirely). The web config is a public identifier, not a secret: access control lives
// in the Firestore security rules (src/table/firebase/firestore.rules).

export interface FirebaseHandles {
	auth: import('firebase/auth').Auth;
	db: import('firebase/firestore').Firestore;
	authMod: typeof import('firebase/auth');
	fsMod: typeof import('firebase/firestore');
}

let handles: Promise<FirebaseHandles> | null = null;

export const getFirebase = (): Promise<FirebaseHandles> => {
	if (!handles) {
		handles = (async () => {
			const [ appMod, authMod, fsMod ] = await Promise.all([
				import('firebase/app'),
				import('firebase/auth'),
				import('firebase/firestore')
			]);
			const app = appMod.getApps().length ? appMod.getApp() : appMod.initializeApp(TableConfig.firebaseOptions);
			// The local cache lets the app open and save at a table with bad wifi;
			// queued writes are sent when the connection comes back
			const db = fsMod.initializeFirestore(app, {
				localCache: fsMod.persistentLocalCache({ tabManager: fsMod.persistentMultipleTabManager() })
			});
			const auth = authMod.getAuth(app);
			// Browser tests run the app against the local Firebase emulators (never set in a real build)
			if (import.meta.env.VITE_FIREBASE_EMULATORS === 'true') {
				authMod.connectAuthEmulator(auth, 'http://127.0.0.1:9099', { disableWarnings: true });
				fsMod.connectFirestoreEmulator(db, '127.0.0.1', 8080);
			}
			return { auth: auth, db: db, authMod: authMod, fsMod: fsMod };
		})();
	}
	return handles;
};
