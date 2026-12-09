import type { FirebaseOptions } from 'firebase/app';

export class TableConfig {
	/**
	 * True when this build is the table build: a Firebase project is configured,
	 * players must sign in, and their data is kept in Firestore.
	 */
	static get enabled(): boolean {
		// Off in test runs, which load .env.local too: upstream's tests expect upstream's behaviour
		return !!import.meta.env.VITE_FIREBASE_API_KEY && import.meta.env.MODE !== 'test';
	}

	static get firebaseOptions(): FirebaseOptions {
		const env = import.meta.env;
		return {
			apiKey: env.VITE_FIREBASE_API_KEY,
			authDomain: env.VITE_FIREBASE_AUTH_DOMAIN || `${env.VITE_FIREBASE_PROJECT_ID}.firebaseapp.com`,
			projectId: env.VITE_FIREBASE_PROJECT_ID,
			appId: env.VITE_FIREBASE_APP_ID
		};
	}
};
