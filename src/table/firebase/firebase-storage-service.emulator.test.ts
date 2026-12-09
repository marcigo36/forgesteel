import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import { FactoryLogic } from '@/logic/factory-logic';
import type { FirebaseHandles } from '@/table/firebase/firebase';
import type { FirebaseStorageService } from '@/table/firebase/firebase-storage-service';
import type { Hero } from '@/models/hero';
import type { TableUser } from '@/table/table-auth';

// End-to-end tests of the storage service against the real security rules, on the Firebase emulators.
// Skipped in a normal test run. Run them with:
//   npx firebase-tools emulators:exec --only firestore,auth --project demo-table "npx vitest run src/table"

const FIRESTORE_HOST = process.env.FIRESTORE_EMULATOR_HOST;
const AUTH_HOST = process.env.FIREBASE_AUTH_EMULATOR_HOST;
const PROJECT = 'demo-table';

const notices = vi.hoisted(() => ({ changedElsewhere: [] as string[], conflictCopySaved: [] as string[], saveFailed: [] as string[] }));
const current = vi.hoisted(() => ({ handles: null as unknown, user: null as unknown }));

vi.mock('@/table/table-notices', () => ({
	TableNotices: {
		changedElsewhere: (name: string) => notices.changedElsewhere.push(name),
		conflictCopySaved: (name: string) => notices.conflictCopySaved.push(name),
		saveFailed: (what: string) => notices.saveFailed.push(what)
	}
}));
vi.mock('@/table/firebase/firebase', () => ({ getFirebase: async () => current.handles }));
vi.mock('@/table/table-auth', () => ({ TableAuth: { get currentUser() { return current.user; } } }));

const adminFetch = (path: string, init: RequestInit = {}) =>
	fetch(`http://${FIRESTORE_HOST}/v1/projects/${PROJECT}/databases/(default)/documents/${path}`, {
		...init,
		headers: { 'Authorization': 'Bearer owner', 'Content-Type': 'application/json' }
	});

const addMember = (email: string) =>
	adminFetch(`members/${encodeURIComponent(email)}`, { method: 'PATCH', body: JSON.stringify({ fields: { role: { stringValue: 'player' } } }) });

const until = async (check: () => boolean | Promise<boolean>, what: string) => {
	for (let n = 0; n < 100; n++) {
		if (await check()) {
			return;
		}
		await new Promise(resolve => setTimeout(resolve, 100));
	}
	throw new Error(`Timed out waiting for ${what}`);
};

let deviceCount = 0;

/** One browser tab: its own Firebase app, signed in to the auth emulator with a Google identity. */
const openDevice = async (email: string) => {
	const [ appMod, authMod, fsMod ] = await Promise.all([ import('firebase/app'), import('firebase/auth'), import('firebase/firestore') ]);
	const app = appMod.initializeApp({ apiKey: 'demo-key', projectId: PROJECT, authDomain: `${PROJECT}.firebaseapp.com` }, `device-${++deviceCount}`);
	const auth = authMod.getAuth(app);
	authMod.connectAuthEmulator(auth, `http://${AUTH_HOST}`, { disableWarnings: true });
	const sub = email.replace(/\W/g, '');
	const cred = authMod.GoogleAuthProvider.credential(JSON.stringify({ sub: sub, email: email, email_verified: true }));
	const { user } = await authMod.signInWithCredential(auth, cred);
	const db = fsMod.initializeFirestore(app, {});
	const [ host, port ] = FIRESTORE_HOST!.split(':');
	fsMod.connectFirestoreEmulator(db, host, Number(port));

	const handles: FirebaseHandles = { auth: auth, db: db, authMod: authMod, fsMod: fsMod };
	const tableUser: TableUser = { uid: user.uid, email: email, name: email, photoURL: null, role: 'player' };
	current.handles = handles;
	current.user = tableUser;

	const { FirebaseStorageService } = await import('@/table/firebase/firebase-storage-service');
	const service: FirebaseStorageService = new FirebaseStorageService();
	await service.initialize();
	// The service is used by one user at a time; make sure this device's user is the current one
	const use = () => {
		current.handles = handles;
		current.user = tableUser;
		return service;
	};
	return { service: use, handles: handles, user: tableUser, settle: () => fsMod.waitForPendingWrites(db) };
};

const makeHero = (name: string): Hero => {
	const hero = FactoryLogic.createHero();
	hero.name = name;
	return hero;
};

describe.skipIf(!FIRESTORE_HOST || !AUTH_HOST)('FirebaseStorageService on the emulators', () => {
	beforeAll(async () => {
		await addMember('alice@gmail.com');
		await addMember('bob@gmail.com');
	});

	beforeEach(() => {
		notices.changedElsewhere.length = 0;
		notices.conflictCopySaved.length = 0;
		notices.saveFailed.length = 0;
	});

	afterAll(async () => {
		await fetch(`http://${FIRESTORE_HOST}/emulator/v1/projects/${PROJECT}/databases/(default)/documents`, { method: 'DELETE' });
	});

	test('saves and loads heroes, homebrew, session and settings', async () => {
		const a = await openDevice('alice@gmail.com');
		const hero = makeHero('Keth');
		await a.service().putHero(hero);
		hero.state.notes = 'second save';
		await a.service().putHero(hero);
		await a.service().putSession(FactoryLogic.createSession());
		await a.service().putHiddenSourcebookIDs([ 'x' ]);
		await a.settle();
		expect(notices.saveFailed).toEqual([]);

		const b = await openDevice('alice@gmail.com');
		const heroes = await b.service().getHeroes();
		expect(heroes.map(h => h.name)).toEqual([ 'Keth' ]);
		expect(heroes[0].state.notes).toBe('second save');
		expect(await b.service().getSession()).not.toBeNull();
		expect(await b.service().getHiddenSourcebookIDs()).toEqual([ 'x' ]);
	});

	test('a device with an out-of-date copy is warned, and can\'t overwrite', async () => {
		const a = await openDevice('alice@gmail.com');
		const hero = makeHero('Bellamy');
		await a.service().putHero(hero);
		await a.settle();

		const b = await openDevice('alice@gmail.com');
		const [ onB ] = (await b.service().getHeroes()).filter(h => h.id === hero.id);

		hero.state.notes = 'edited on A';
		await a.service().putHero(hero);
		await a.settle();

		await until(() => notices.changedElsewhere.includes('Bellamy'), 'the change notice on B');
		onB.state.notes = 'edited on B';
		await expect(b.service().putHero(onB)).rejects.toThrow(/changed on another device/);

		const c = await openDevice('alice@gmail.com');
		const stored = (await c.service().getHeroes()).find(h => h.id === hero.id)!;
		expect(stored.state.notes).toBe('edited on A');
	});

	test('edits queued offline never overwrite a newer edit; they become a conflict copy', async () => {
		const a = await openDevice('alice@gmail.com');
		const hero = makeHero('Garrick');
		await a.service().putHero(hero);
		await a.settle();

		const b = await openDevice('alice@gmail.com');
		const onB = (await b.service().getHeroes()).find(h => h.id === hero.id)!;

		// B loses its connection and keeps playing
		await b.handles.fsMod.disableNetwork(b.handles.db);
		for (const note of [ 'B 1', 'B 2', 'B 3' ]) {
			onB.state.notes = note;
			await b.service().putHero(onB);
		}

		// Meanwhile A saves
		hero.state.notes = 'A, online';
		await a.service().putHero(hero);
		await a.settle();

		// B reconnects: all three of its saves are refused, and its last version is kept as a copy
		await b.handles.fsMod.enableNetwork(b.handles.db);
		await b.settle();
		await until(() => notices.conflictCopySaved.includes('Garrick'), 'the conflict notice on B');
		await b.settle();

		const c = await openDevice('alice@gmail.com');
		const all = await c.service().getHeroes();
		expect(all.find(h => h.id === hero.id)!.state.notes).toBe('A, online');
		const copy = all.find(h => h.name === 'Garrick (conflict copy)');
		expect(copy?.state.notes).toBe('B 3');
		expect(notices.saveFailed).toEqual([]);
	});

	test('a hero deleted on another device is noticed, and doesn\'t come back silently', async () => {
		const a = await openDevice('alice@gmail.com');
		const hero = makeHero('Jennet');
		await a.service().putHero(hero);
		await a.settle();

		const b = await openDevice('alice@gmail.com');
		const onB = (await b.service().getHeroes()).find(h => h.id === hero.id)!;

		await a.service().deleteHero(hero.id);
		await a.settle();

		await until(() => notices.changedElsewhere.includes('Jennet'), 'the deletion notice on B');
		await expect(b.service().putHero(onB)).rejects.toThrow(/changed on another device/);

		const c = await openDevice('alice@gmail.com');
		expect((await c.service().getHeroes()).some(h => h.id === hero.id)).toBe(false);
	});

	test('players only see their own heroes, and outsiders see nothing', async () => {
		const alice = await openDevice('alice@gmail.com');
		const hero = makeHero('Private');
		await alice.service().putHero(hero);
		await alice.settle();

		const bob = await openDevice('bob@gmail.com');
		expect((await bob.service().getHeroes()).some(h => h.id === hero.id)).toBe(false);
		await expect(bob.service().getHero(hero.id)).rejects.toThrow();

		const outsider = await openDevice('mallory@gmail.com');
		await expect(outsider.service().getHeroes()).rejects.toThrow();
		await expect(outsider.service().getSession()).rejects.toThrow();
	});
});
