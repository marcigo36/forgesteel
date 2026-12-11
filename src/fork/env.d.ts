// Firebase settings for the table build. Set them in .env.local for development, and as repository
// variables for the GitHub Pages build. When VITE_FIREBASE_API_KEY is missing, the table features are
// off and the app behaves exactly like upstream Forge Steel (local storage only).
interface ImportMetaEnv {
	readonly VITE_FIREBASE_API_KEY?: string;
	readonly VITE_FIREBASE_AUTH_DOMAIN?: string;
	readonly VITE_FIREBASE_PROJECT_ID?: string;
	readonly VITE_FIREBASE_APP_ID?: string;
	// 'true' only in browser tests: connect to the local Firebase emulators
	readonly VITE_FIREBASE_EMULATORS?: string;
}
