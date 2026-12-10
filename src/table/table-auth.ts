import { getFirebase } from '@/table/firebase/firebase';

export type TableRole = 'player' | 'director' | 'admin';

export interface TableUser {
	uid: string;
	email: string;
	name: string;
	photoURL: string | null;
	role: TableRole;
}

export type TableAuthState =
	| { status: 'loading' }
	| { status: 'signed-out' }
	| { status: 'denied', email: string }
	| { status: 'member', user: TableUser }
	| { status: 'error', message: string };

// Remembers the last confirmed membership, so a member can still open the app offline
const MEMBER_CACHE_KEY = 'forgesteel-table-member';

interface CachedMember {
	uid: string;
	role: TableRole;
}

/**
 * Google sign-in, plus the allowlist check: a signed-in Google account may use the app only if
 * members/{email} exists in Firestore. The security rules enforce the same thing on every read and write.
 */
export class TableAuth {
	private static followedUID: string | null = null;
	private static signingOut = false;

	private static user: TableUser | null = null;

	static get currentUser(): TableUser {
		if (!TableAuth.user) {
			throw new Error('Not signed in');
		}
		return TableAuth.user;
	}

	static watch(onChange: (state: TableAuthState) => void): () => void {
		let cancelled = false;
		let unsubscribe: (() => void) | null = null;

		getFirebase()
			.then(fb => {
				if (cancelled) {
					return;
				}
				unsubscribe = fb.authMod.onAuthStateChanged(fb.auth, async user => {
					if (!user) {
						TableAuth.user = null;
						onChange({ status: 'signed-out' });
						return;
					}
					onChange({ status: 'loading' });
					const state = await TableAuth.checkMembership(user);
					if (fb.auth.currentUser?.uid !== user.uid) {
						// Another account signed in while this one was being checked; its own check follows
						return;
					}
					TableAuth.user = state.status === 'member' ? state.user : null;
					if (!cancelled) {
						onChange(state);
					}
				});
			})
			.catch(err => {
				console.error(err);
				onChange({ status: 'error', message: err instanceof Error ? err.message : String(err) });
			});

		return () => {
			cancelled = true;
			if (unsubscribe) {
				unsubscribe();
			}
		};
	}

	static async signIn(): Promise<void> {
		const fb = await getFirebase();
		const provider = new fb.authMod.GoogleAuthProvider();
		provider.setCustomParameters({ prompt: 'select_account' });
		await fb.authMod.signInWithPopup(fb.auth, provider);
	}

	/**
	 * Once the app has loaded, the sign-in gate is gone; if this browser's account changes after that (signed
	 * out, or another account signed in, in another tab), reload so the gate checks the new one.
	 */
	static async reloadOnAccountChange(uid: string) {
		if (TableAuth.followedUID === uid) {
			return;
		}
		TableAuth.followedUID = uid;
		const fb = await getFirebase();
		fb.authMod.onAuthStateChanged(fb.auth, user => {
			// (not while signOut() is clearing the cache: it reloads itself once that's done)
			if ((user?.uid ?? null) !== uid && !TableAuth.signingOut && typeof location !== 'undefined') {
				location.reload();
			}
		});
	}

	/**
	 * Signs out and wipes this browser's copy of the cloud data (including saves that haven't reached the
	 * server yet), so the next person on a shared device starts clean, then reloads the page. Unless forced,
	 * first waits a moment for unsent saves, and returns 'unsent' (without signing out) if some are still
	 * waiting, so the player can be asked first. Returns 'not-cleared' (still signed in) if the cache couldn't
	 * be wiped; the page must then be reloaded.
	 */
	static async signOut(force = false): Promise<'unsent' | 'not-cleared' | void> {
		const fb = await getFirebase();
		if (!force) {
			const sent = await Promise.race([
				fb.fsMod.waitForPendingWrites(fb.db).then(() => true, () => true),
				new Promise<boolean>(resolve => setTimeout(() => resolve(false), 4000))
			]);
			if (!sent) {
				return 'unsent';
			}
		}
		TableAuth.signingOut = true;
		// The cache is wiped before signing out: signing out reloads this app's other tabs, which would open
		// it again
		await fb.fsMod.terminate(fb.db);
		const cleared = await Promise.race([
			fb.fsMod.clearIndexedDbPersistence(fb.db).then(() => true, err => {
				console.warn('Could not clear the offline cache', err);
				return false;
			}),
			new Promise<boolean>(resolve => setTimeout(() => resolve(false), 5000))
		]);
		if (!cleared) {
			// Still signed in; the page has to reload, as Firestore is shut down
			return 'not-cleared';
		}
		localStorage.removeItem(MEMBER_CACHE_KEY);
		await fb.authMod.signOut(fb.auth);
		location.reload();
	}

	private static async checkMembership(user: import('firebase/auth').User): Promise<TableAuthState> {
		const email = (user.email ?? '').toLowerCase();
		const isGoogle = user.providerData.some(p => p.providerId === 'google.com');
		if (!email || !user.emailVerified || !isGoogle) {
			return { status: 'denied', email: email || 'this account' };
		}

		const toUser = (role: TableRole): TableUser => ({
			uid: user.uid,
			email: email,
			name: user.displayName || email,
			photoURL: user.photoURL,
			role: role
		});

		try {
			const fb = await getFirebase();
			const snap = await fb.fsMod.getDoc(fb.fsMod.doc(fb.db, 'members', email));
			if (!snap.exists()) {
				localStorage.removeItem(MEMBER_CACHE_KEY);
				return { status: 'denied', email: email };
			}
			const role = TableAuth.parseRole(snap.data().role);
			const cached: CachedMember = { uid: user.uid, role: role };
			localStorage.setItem(MEMBER_CACHE_KEY, JSON.stringify(cached));
			return { status: 'member', user: toUser(role) };
		} catch (err) {
			// Offline: trust the last confirmed membership for this account
			const cached = TableAuth.readCachedMember();
			if (cached && cached.uid === user.uid) {
				return { status: 'member', user: toUser(cached.role) };
			}
			console.error(err);
			return { status: 'error', message: 'Could not check your membership. Are you online?' };
		}
	}

	private static parseRole(value: unknown): TableRole {
		return value === 'director' || value === 'admin' ? value : 'player';
	}

	private static readCachedMember(): CachedMember | null {
		try {
			const raw = localStorage.getItem(MEMBER_CACHE_KEY);
			return raw ? JSON.parse(raw) as CachedMember : null;
		} catch {
			return null;
		}
	}
};
