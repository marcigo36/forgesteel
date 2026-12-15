import type { FirebaseStorageService, HeroDisplay } from '@/fork/firebase/firebase-storage-service';
import type { TableRole, TableUser } from '@/fork/table-auth';
import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import { BlobCodec } from '@/fork/firebase/blob-codec';
import { FactoryLogic } from '@/logic/factory-logic';
import type { FirebaseHandles } from '@/fork/firebase/firebase';
import type { Hero } from '@/models/hero';

// End-to-end tests of the storage service against the real security rules, on the Firebase emulators.
// Skipped in a normal test run. Run them with:
//   npx firebase-tools emulators:exec --only firestore,auth --project demo-table "npx vitest run src/fork"

const FIRESTORE_HOST = process.env.FIRESTORE_EMULATOR_HOST;
const AUTH_HOST = process.env.FIREBASE_AUTH_EMULATOR_HOST;
const PROJECT = 'demo-table';

const notices = vi.hoisted(() => ({
	changedElsewhere: [] as string[],
	conflictCopySaved: [] as string[],
	saveFailed: [] as string[],
	changedBy: [] as string[],
	pinnedHeroDeleted: [] as string[],
	heroFileAlreadyAtTable: [] as string[]
}));
const current = vi.hoisted(() => ({ handles: null as unknown, user: null as unknown }));

vi.mock('@/fork/table-notices', () => ({
	TableNotices: {
		changedElsewhere: (name: string) => notices.changedElsewhere.push(name),
		conflictCopySaved: (name: string) => notices.conflictCopySaved.push(name),
		saveFailed: (what: string) => notices.saveFailed.push(what),
		changedBy: (name: string, by: string) => notices.changedBy.push(`${name} by ${by}`),
		pinnedHeroDeleted: (name: string) => notices.pinnedHeroDeleted.push(name),
		heroFileAlreadyAtTable: (_heroName: string, copyName: string) => notices.heroFileAlreadyAtTable.push(copyName)
	}
}));
// The service shows outside changes through upstream's DataManager; each test device gets its own display
vi.mock('@/contexts/data-context', () => ({ DataManager: { current: null } }));
vi.mock('@/fork/firebase/firebase', () => ({ getFirebase: async () => current.handles }));
vi.mock('@/fork/table-auth', () => ({ TableAuth: { get currentUser() { return current.user; } } }));

const adminFetch = (path: string, init: RequestInit = {}) =>
	fetch(`http://${FIRESTORE_HOST}/v1/projects/${PROJECT}/databases/(default)/documents/${path}`, {
		...init,
		headers: { 'Authorization': 'Bearer owner', 'Content-Type': 'application/json' }
	});

const addMember = (email: string, role: TableRole = 'player') =>
	adminFetch(`members/${encodeURIComponent(email)}`, { method: 'PATCH', body: JSON.stringify({ fields: { role: { stringValue: role } } }) });

const readStored = async (id: string) => {
	const doc = await (await adminFetch(`heroes/${id}`)).json() as { fields?: Record<string, { stringValue?: string }> };
	return doc.fields ?? null;
};

// The hero as stored (its gzipped blob, decoded)
const readStoredHero = async (id: string) => {
	const doc = await (await adminFetch(`heroes/${id}`)).json() as { fields?: { data?: { bytesValue?: string } } };
	const bytes = doc.fields?.data?.bytesValue;
	return bytes ? BlobCodec.decode<Hero>(Uint8Array.from(Buffer.from(bytes, 'base64'))) : null;
};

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

/** What a device's app is showing: upstream's hero list, as the DataManager hook would update it. */
const makeDisplay = (heroes: Hero[]) => {
	const display = {
		heroes: heroes,
		showStoredHero: (hero: Hero) => {
			display.heroes = [ ...display.heroes.filter(h => h.id !== hero.id), hero ];
		},
		forgetHero: (hero: Hero) => {
			display.heroes = display.heroes.filter(h => h.id !== hero.id);
		},
		find: (id: string) => display.heroes.find(h => h.id === id)
	};
	return display;
};

/** One browser tab: its own Firebase app, signed in to the auth emulator with a Google identity. */
const openDevice = async (email: string, role: TableRole = 'player', name: string = email) => {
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
	const tableUser: TableUser = { uid: user.uid, email: email, name: name, photoURL: null, role: role };
	current.handles = handles;
	current.user = tableUser;

	const { FirebaseStorageService } = await import('@/fork/firebase/firebase-storage-service');
	const service: FirebaseStorageService = new FirebaseStorageService();
	await service.initialize();
	const display = makeDisplay([]);
	service.display = display as HeroDisplay;
	// The service is used by one user at a time; make sure this device's user is the current one
	const select = () => {
		current.handles = handles;
		current.user = tableUser;
		return service;
	};
	// Loads the heroes as the app does at start, into this device's display
	const load = async () => {
		display.heroes = await select().getHeroes();
		return display.heroes;
	};
	return { service: select, load: load, display: display, handles: handles, user: tableUser, settle: () => fsMod.waitForPendingWrites(db) };
};

const withNote = (hero: Hero, note: string): Hero => {
	const copy = structuredClone(hero);
	copy.state.notes = note;
	return copy;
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
		await addMember('dm@gmail.com', 'director');
		await addMember('admin@gmail.com', 'admin');
	});

	beforeEach(() => {
		Object.values(notices).forEach(list => list.length = 0);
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

	test('a device with an old copy of the session or settings can\'t overwrite a newer one', async () => {
		const laptop = await openDevice('bob@gmail.com');
		const phone = await openDevice('bob@gmail.com');
		expect(await laptop.service().getSession()).toBeNull();
		expect(await phone.service().getSession()).toBeNull();
		expect(await phone.service().getHiddenSourcebookIDs()).toBeNull();

		// The laptop runs an encounter, saving the session twice
		const session = { ...FactoryLogic.createSession(), playerViewID: 'laptop' };
		await laptop.service().putSession(session);
		await laptop.service().putSession(session);
		await laptop.service().putHiddenSourcebookIDs([ 'laptop' ]);
		await laptop.settle();

		// The phone, still on the session it loaded, saves: refused, and told to reload
		await phone.service().putSession(FactoryLogic.createSession());
		await phone.service().putHiddenSourcebookIDs([ 'phone' ]);
		await phone.settle();
		await until(() => notices.changedElsewhere.length === 2, 'the phone to be told');
		expect(new Set(notices.changedElsewhere)).toEqual(new Set([ 'Your session', 'Your sourcebook settings' ]));

		const fresh = await openDevice('bob@gmail.com');
		expect((await fresh.service().getSession())?.playerViewID).toBe('laptop');
		expect(await fresh.service().getHiddenSourcebookIDs()).toEqual([ 'laptop' ]);

		// The laptop carries on as normal, and so does the phone once reloaded
		await laptop.service().putSession(session);
		await fresh.service().putHiddenSourcebookIDs([ 'reloaded' ]);
		await laptop.settle();
		await fresh.settle();
		expect(notices.saveFailed).toEqual([]);
		expect(notices.changedElsewhere.length).toBe(2);
	});

	test('a change on another device shows up at once; an edit on an older copy is kept apart', async () => {
		const a = await openDevice('alice@gmail.com');
		const hero = makeHero('Bellamy');
		await a.service().putHero(hero);
		await a.settle();

		const b = await openDevice('alice@gmail.com');
		await b.load();
		// The hero builder keeps its own copy, from before A's change
		const builderCopy = structuredClone(b.display.find(hero.id)!);

		hero.state.notes = 'edited on A';
		await a.service().putHero(hero);
		await a.settle();

		// B shows A's change without a reload
		await until(() => b.display.find(hero.id)?.state.notes === 'edited on A', 'A\'s change to show on B');

		// Saving the old copy would undo A's change: it becomes a conflict copy instead
		builderCopy.state.notes = 'edited in B\'s builder';
		const shown = await b.service().putHero(builderCopy);
		expect(shown.state.notes).toBe('edited on A');
		expect(notices.conflictCopySaved).toEqual([ 'Bellamy' ]);

		// An edit on the version B now shows saves normally
		const current = structuredClone(b.display.find(hero.id)!);
		current.state.notes = 'edited on B, after A';
		await b.service().putHero(current);
		await b.settle();

		const c = await openDevice('alice@gmail.com');
		const all = await c.load();
		expect(all.find(h => h.id === hero.id)!.state.notes).toBe('edited on B, after A');
		expect(all.find(h => h.name === 'Bellamy (conflict copy)')?.state.notes).toBe('edited in B\'s builder');
		expect(notices.saveFailed).toEqual([]);
		expect(notices.changedBy).toEqual([]);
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

	test('a hero deleted on another device disappears here too, and an old copy can\'t bring it back', async () => {
		const a = await openDevice('alice@gmail.com');
		const hero = makeHero('Jennet');
		await a.service().putHero(hero);
		await a.settle();

		const b = await openDevice('alice@gmail.com');
		await b.load();
		const builderCopy = structuredClone(b.display.find(hero.id)!);

		await a.service().deleteHero(hero.id);
		await a.settle();

		await until(() => !b.display.find(hero.id), 'the deletion to show on B');
		builderCopy.state.notes = 'edited after the deletion';
		await expect(b.service().putHero(builderCopy)).rejects.toThrow(/deleted on another device/);
		await b.settle();

		const c = await openDevice('alice@gmail.com');
		const all = await c.load();
		expect(all.some(h => h.id === hero.id)).toBe(false);
		expect(all.find(h => h.name === 'Jennet (conflict copy)')?.state.notes).toBe('edited after the deletion');
	});

	test('players only see their own heroes, and outsiders see nothing', async () => {
		const alice = await openDevice('alice@gmail.com');
		const hero = makeHero('Private');
		await alice.service().putHero(hero);
		await alice.settle();

		const bob = await openDevice('bob@gmail.com');
		expect((await bob.service().getHeroes()).some(h => h.id === hero.id)).toBe(false);
		await expect(bob.service().getHero(hero.id)).rejects.toThrow();

		await expect(bob.service().listTableHeroes()).rejects.toThrow();

		const outsider = await openDevice('mallory@gmail.com');
		await expect(outsider.service().getHeroes()).rejects.toThrow();
		await expect(outsider.service().getSession()).rejects.toThrow();
	});

	test('a director sees every hero, pins one, and edits it; the player sees the edit at once', async () => {
		const alice = await openDevice('alice@gmail.com');
		const hero = makeHero('Khettovek');
		hero.folder = 'Party';
		await alice.service().putHero(hero);
		await alice.settle();
		await alice.load();

		const dm = await openDevice('dm@gmail.com', 'director');
		await dm.load();
		const own = makeHero('DM\'s own');
		await dm.service().putHero(own);
		await dm.settle();

		const table = await dm.service().listTableHeroes();
		expect(table.some(h => h.id === hero.id && h.ownerEmail === 'alice@gmail.com' && !h.pinned)).toBe(true);
		// (a test hero has no class or ancestry yet)
		expect(table.find(h => h.id === hero.id)?.description).toBe('Hero');
		expect(table.find(h => h.id === hero.id)?.overview?.name).toBe('Khettovek');
		expect(table.some(h => h.id === own.id)).toBe(false);

		// Pinning shows it in the DM's list at once, in the folder the DM pinned it from
		await dm.service().pin(hero.id, 'Table');
		await dm.settle();
		expect(dm.display.find(hero.id)?.folder).toBe('Table');
		expect(dm.service().pinnedOwner(hero.id)).toBe('alice@gmail.com');

		// The DM changes it (say, damage in an encounter)
		const pinned = structuredClone(dm.display.find(hero.id)!);
		pinned.state.staminaDamage = 7;
		const shown = await dm.service().putHero(pinned);
		dm.display.showStoredHero(shown);
		await dm.settle();

		// Alice sees it straight away, and is told who changed it
		await until(() => alice.display.find(hero.id)?.state.staminaDamage === 7, 'the DM\'s change to show for Alice');
		// (every open device of Alice's says so; earlier tests' devices are still open)
		expect(new Set(notices.changedBy)).toEqual(new Set([ 'Khettovek by dm@gmail.com' ]));
		expect(alice.display.find(hero.id)?.folder).toBe('Party');

		// Stored: still Alice's, in Alice's folder, and active
		const stored = await readStored(hero.id);
		expect(stored?.owner.stringValue).toBe(alice.user.uid);
		expect(stored?.editedBy.stringValue).toBe(dm.user.uid);
		const storedHero = await readStoredHero(hero.id);
		expect(storedHero?.folder).toBe('Party');
		expect(storedHero?.isActive).toBe(true);

		// Moving it to another folder, or hiding it, is the DM's own: the hero itself isn't saved
		const writeID = stored?.writeID.stringValue;
		const moved = { ...structuredClone(dm.display.find(hero.id)!), folder: 'Encounter', isActive: false };
		dm.display.showStoredHero(await dm.service().putHero(moved));
		await dm.settle();
		expect(dm.display.find(hero.id)?.folder).toBe('Encounter');
		expect(dm.display.find(hero.id)?.isActive).toBe(false);
		expect((await readStored(hero.id))?.writeID.stringValue).toBe(writeID);
		expect(alice.display.find(hero.id)?.folder).toBe('Party');
		expect(alice.display.find(hero.id)?.isActive).toBe(true);

		// Alice's next edit shows on the DM's list at once
		const onAlice = structuredClone(alice.display.find(hero.id)!);
		onAlice.state.notes = 'Alice again';
		await alice.service().putHero(onAlice);
		await alice.settle();
		await until(() => dm.display.find(hero.id)?.state.notes === 'Alice again', 'Alice\'s change to show for the DM');
		expect(dm.display.find(hero.id)?.folder).toBe('Encounter');
		expect(dm.display.find(hero.id)?.isActive).toBe(false);

		// A real change from the DM still keeps Alice's folder and active flag
		dm.display.showStoredHero(await dm.service().putHero(withNote(dm.display.find(hero.id)!, 'DM again')));
		await dm.settle();
		await until(() => alice.display.find(hero.id)?.state.notes === 'DM again', 'the DM\'s second change to show for Alice');
		expect(alice.display.find(hero.id)?.folder).toBe('Party');
		expect(alice.display.find(hero.id)?.isActive).toBe(true);

		// Pins are kept, with where the DM put them: the DM's other device loads the pinned hero too
		const dm2 = await openDevice('dm@gmail.com', 'director');
		const onDm2 = await dm2.load();
		expect(onDm2.find(h => h.id === hero.id)?.folder).toBe('Encounter');
		expect(onDm2.find(h => h.id === hero.id)?.isActive).toBe(false);

		// Deleting it on the DM's side only unpins it
		await dm.service().deleteHero(hero.id);
		await dm.settle();
		expect(await readStored(hero.id)).not.toBeNull();
		const dm3 = await openDevice('dm@gmail.com', 'director');
		expect((await dm3.load()).some(h => h.id === hero.id)).toBe(false);
		expect(notices.saveFailed).toEqual([]);
	});

	test('a pinned hero stored in an older format is brought up to date', async () => {
		const alice = await openDevice('alice@gmail.com');
		const hero = makeHero('Old Format');
		// Saved before upstream added this field; the app fills it in when it loads the hero
		delete (hero as Partial<Hero>).picture;
		await alice.service().putHero(hero);
		await alice.settle();

		const dm = await openDevice('dm@gmail.com', 'director');
		await dm.load();
		await dm.service().pin(hero.id, '');
		expect(dm.display.find(hero.id)?.picture).toBeNull();
		await dm.service().unpin(hero.id);
		await dm.settle();
	});

	test('admins can do what directors can', async () => {
		const bob = await openDevice('bob@gmail.com');
		const hero = makeHero('Ashley');
		await bob.service().putHero(hero);
		await bob.settle();

		const admin = await openDevice('admin@gmail.com', 'admin');
		await admin.load();
		await admin.service().pin(hero.id, '');
		const pinned = structuredClone(admin.display.find(hero.id)!);
		pinned.state.notes = 'from the admin';
		await admin.service().putHero(pinned);
		await admin.settle();

		const check = await openDevice('bob@gmail.com');
		expect((await check.load()).find(h => h.id === hero.id)?.state.notes).toBe('from the admin');
		expect(notices.saveFailed).toEqual([]);
	});

	test('when a player deletes a pinned hero, it leaves the director\'s list', async () => {
		const alice = await openDevice('alice@gmail.com');
		const hero = makeHero('Garrick II');
		await alice.service().putHero(hero);
		await alice.settle();

		const dm = await openDevice('dm@gmail.com', 'director');
		await dm.load();
		await dm.service().pin(hero.id, '');
		await dm.settle();

		await alice.service().deleteHero(hero.id);
		await alice.settle();

		await until(() => !dm.display.find(hero.id), 'the hero to leave the DM\'s list');
		expect(notices.pinnedHeroDeleted).toEqual([ 'Garrick II' ]);
		const dm2 = await openDevice('dm@gmail.com', 'director');
		expect((await dm2.load()).some(h => h.id === hero.id)).toBe(false);
	});

	test('the rules: players can\'t touch others\' heroes; nobody can take a hero or delete someone else\'s', async () => {
		const alice = await openDevice('alice@gmail.com');
		const hero = makeHero('Locked');
		await alice.service().putHero(hero);
		await alice.settle();
		const stored = await readStored(hero.id);
		const writeID = stored!.writeID.stringValue!;

		const attempt = async (device: Awaited<ReturnType<typeof openDevice>>, change: Record<string, unknown>) => {
			const { fsMod, db } = device.handles;
			const ref = fsMod.doc(db, 'heroes', hero.id);
			const base = { owner: alice.user.uid, writeID: `w-${Math.random()}`, baseWriteID: writeID, data: fsMod.Bytes.fromUint8Array(new Uint8Array([ 1 ])) };
			return fsMod.setDoc(ref, { ...base, ...change }, { merge: true });
		};

		const bob = await openDevice('bob@gmail.com');
		await expect(attempt(bob, {})).rejects.toThrow();
		await expect(bob.handles.fsMod.getDoc(bob.handles.fsMod.doc(bob.handles.db, 'heroes', hero.id))).rejects.toThrow();

		const dm = await openDevice('dm@gmail.com', 'director');
		await expect(attempt(dm, { owner: dm.user.uid })).rejects.toThrow();
		await expect(dm.handles.fsMod.deleteDoc(dm.handles.fsMod.doc(dm.handles.db, 'heroes', hero.id))).rejects.toThrow();
		expect(await readStored(hero.id)).not.toBeNull();

		// Nobody can put their hero under someone else's name either
		const fake = makeHero('Fake');
		const { fsMod, db } = bob.handles;
		await expect(fsMod.setDoc(fsMod.doc(db, 'heroes', fake.id), {
			owner: bob.user.uid,
			ownerEmail: 'alice@gmail.com',
			ownerName: 'Alice',
			writeID: 'w1',
			baseWriteID: null,
			data: fsMod.Bytes.fromUint8Array(new Uint8Array([ 1 ]))
		})).rejects.toThrow();
	});

	test('two players who import the same hero file each keep their own hero', async () => {
		const file = structuredClone(makeHero('Pregen Pip'));

		const alice = await openDevice('alice@gmail.com');
		await alice.load();
		await alice.service().putHero(structuredClone(file));
		await alice.settle();

		// Bob, and the DM (who could read Alice's), import the same file: same hero ID
		for (const [ email, role ] of [ [ 'bob@gmail.com', 'player' ], [ 'dm@gmail.com', 'director' ] ] as const) {
			const device = await openDevice(email, role);
			await device.load();
			// (shown as the app would, as soon as it's saved)
			device.display.showStoredHero(await device.service().putHero(withNote(file, `${email}'s import`)));
			await until(() => !!device.display.heroes.find(h => h.name === 'Pregen Pip (copy)'), `${email}'s copy`);
			await device.settle();
			// Only the copy is left: the import itself was never stored
			expect(device.display.find(file.id)).toBeUndefined();

			const again = await openDevice(email, role);
			const theirs = await again.load();
			expect(theirs.find(h => h.name === 'Pregen Pip (copy)')?.state.notes).toBe(`${email}'s import`);
			expect(theirs.some(h => h.id === file.id)).toBe(false);
		}

		const check = await openDevice('alice@gmail.com');
		expect((await check.load()).find(h => h.id === file.id)?.name).toBe('Pregen Pip');
		expect(notices.heroFileAlreadyAtTable).toEqual([ 'Pregen Pip (copy)', 'Pregen Pip (copy)' ]);
		expect(notices.conflictCopySaved).toEqual([]);
		expect(notices.saveFailed).toEqual([]);
	});

	test('a second clash gets a conflict copy of its own; the first one is left alone', async () => {
		const a = await openDevice('alice@gmail.com');
		const hero = makeHero('Twice');
		await a.service().putHero(hero);
		await a.settle();

		const b = await openDevice('alice@gmail.com');
		await b.load();
		const stale = (note: string) => withNote(b.display.find(hero.id)!, note);

		const firstStale = stale('first clash');
		hero.state.notes = 'A one';
		await a.service().putHero(hero);
		await a.settle();
		await until(() => b.display.find(hero.id)?.state.notes === 'A one', 'A\'s first change on B');
		await b.service().putHero(firstStale);
		await b.settle();

		const secondStale = stale('second clash');
		hero.state.notes = 'A two';
		await a.service().putHero(hero);
		await a.settle();
		await until(() => b.display.find(hero.id)?.state.notes === 'A two', 'A\'s second change on B');
		await b.service().putHero(secondStale);
		await b.settle();

		const c = await openDevice('alice@gmail.com');
		const copies = (await c.load()).filter(h => h.name === 'Twice (conflict copy)').map(h => h.state.notes).sort();
		expect(copies).toEqual([ 'first clash', 'second clash' ]);
	});

	test('a later clash never writes over an earlier conflict copy', async () => {
		const a = await openDevice('alice@gmail.com');
		const hero = makeHero('Keeper');
		await a.service().putHero(hero);
		await a.settle();

		const b = await openDevice('alice@gmail.com');
		await b.load();
		const builderCopy = withNote(b.display.find(hero.id)!, 'level-up in the builder');

		// A's change arrives; B's builder then saves its old copy: kept as a conflict copy
		hero.state.notes = 'A one';
		await a.service().putHero(hero);
		await a.settle();
		await until(() => b.display.find(hero.id)?.state.notes === 'A one', 'A\'s change on B');
		await b.service().putHero(builderCopy);
		await b.settle();

		// B, offline, taps the sheet while A changes the hero again: that clash gets a copy of its own
		await b.handles.fsMod.disableNetwork(b.handles.db);
		const tap = b.service().putHero(withNote(b.display.find(hero.id)!, 'stamina tap'));
		hero.state.notes = 'A two';
		await a.service().putHero(hero);
		await a.settle();
		await tap;
		await b.handles.fsMod.enableNetwork(b.handles.db);
		await until(() => notices.conflictCopySaved.length === 2, 'the second clash');
		await b.settle();

		const c = await openDevice('alice@gmail.com');
		const copies = (await c.load()).filter(h => h.name === 'Keeper (conflict copy)').map(h => h.state.notes).sort();
		expect(copies).toEqual([ 'level-up in the builder', 'stamina tap' ]);
	});

	test('a pin switched off again before it loaded doesn\'t stick', async () => {
		const alice = await openDevice('alice@gmail.com');
		const hero = makeHero('Flicker');
		await alice.service().putHero(hero);
		await alice.settle();

		const dm = await openDevice('dm@gmail.com', 'director');
		await dm.load();
		const pinning = dm.service().pin(hero.id, '');
		dm.service().unpin(hero.id);
		expect(await pinning).toBe(false);
		await dm.settle();
		expect(dm.display.find(hero.id)).toBeUndefined();

		const dm2 = await openDevice('dm@gmail.com', 'director');
		expect((await dm2.load()).some(h => h.id === hero.id)).toBe(false);
		expect(await dm.service().pin('no-such-hero', '')).toBe(false);
	});

	test('a director keeps editing a pinned hero after its owner changes their name', async () => {
		const alice = await openDevice('alice@gmail.com', 'player', 'Alice A');
		const hero = makeHero('Renamed');
		await alice.service().putHero(hero);
		await alice.settle();

		const dm = await openDevice('dm@gmail.com', 'director');
		await dm.load();
		await dm.service().pin(hero.id, '');

		// Alice's Google name changes; her next save carries it
		const renamed = await openDevice('alice@gmail.com', 'player', 'Alice B');
		await renamed.load();
		await renamed.service().putHero(withNote(renamed.display.find(hero.id)!, 'as Alice B'));
		await renamed.settle();
		await until(() => dm.display.find(hero.id)?.state.notes === 'as Alice B', 'Alice\'s save to show for the DM');
		expect(dm.service().pinnedOwner(hero.id)).toBe('Alice B');

		await dm.service().putHero(withNote(dm.display.find(hero.id)!, 'from the DM'));
		await dm.settle();
		expect(notices.conflictCopySaved).toEqual([]);
		const check = await openDevice('alice@gmail.com');
		expect((await check.load()).find(h => h.id === hero.id)?.state.notes).toBe('from the DM');
	});

	test('each day, a hero\'s version from before its first change is kept, once; nobody can change or delete it', async () => {
		const alice = await openDevice('alice@gmail.com');
		await alice.load();
		const hero = makeHero('Kept');
		await alice.service().putHero(hero);
		await alice.settle();
		// Nothing kept yet: the player is told so, instead of being refused
		expect(await alice.service().getHeroHistory(hero.id)).toBeNull();
		await alice.service().putHero(withNote(hero, 'two'));
		await alice.service().putHero(withNote(hero, 'three'));
		await alice.settle();
		const history = () => alice.service().getHeroHistory(hero.id);
		await until(async () => ((await history())?.entries.length ?? 0) === 1, 'today\'s version');
		const today = (await history())!.entries[0];
		expect(today.kind).toBe('daily');
		// The version from before the day's first change: the first save, without a note
		expect((await alice.service().getHistoryVersion(hero.id, today.id)).state.notes).toBe('');

		// Another device's first change of the same day keeps nothing more
		const phone = await openDevice('alice@gmail.com');
		await phone.load();
		await phone.service().putHero(withNote(phone.display.find(hero.id)!, 'four'));
		await phone.settle();
		await new Promise(resolve => setTimeout(resolve, 500));
		expect((await history())!.entries.length).toBe(1);
		expect((await alice.service().getHistoryVersion(hero.id, today.id)).state.notes).toBe('');

		// The next day's first change keeps that day's starting version
		await phone.load();
		phone.service().now = () => new Date(Date.now() + 24 * 60 * 60 * 1000);
		await phone.service().putHero(withNote(phone.display.find(hero.id)!, 'five'));
		await phone.settle();
		await until(async () => ((await history())?.entries.length ?? 0) === 2, 'the next day\'s version');
		const next = (await history())!.entries[0];
		expect((await alice.service().getHistoryVersion(hero.id, next.id)).state.notes).toBe('four');

		// The rules: kept versions can't be changed or deleted, by anyone
		const { fsMod, db } = alice.handles;
		const entryRef = fsMod.doc(db, 'heroHistory', hero.id, 'entries', today.id);
		await expect(fsMod.setDoc(entryRef, { data: fsMod.Bytes.fromUint8Array(new Uint8Array([ 1 ])), kind: 'daily' })).rejects.toThrow();
		await expect(fsMod.deleteDoc(entryRef)).rejects.toThrow();
		await expect(fsMod.deleteDoc(fsMod.doc(db, 'heroHistory', hero.id))).rejects.toThrow();
		await expect(fsMod.setDoc(fsMod.doc(db, 'heroHistory', hero.id), { entries: [] }, { merge: true })).rejects.toThrow();
		const dm = await openDevice('dm@gmail.com', 'director');
		await expect(dm.handles.fsMod.deleteDoc(dm.handles.fsMod.doc(dm.handles.db, 'heroHistory', hero.id, 'entries', today.id))).rejects.toThrow();
		expect((await dm.service().getHeroHistory(hero.id))?.entries.length).toBe(2);

		// Other players can't read it, or keep versions of someone else's hero
		const bob = await openDevice('bob@gmail.com');
		await expect(bob.service().getHeroHistory(hero.id)).rejects.toThrow();
		await expect(bob.handles.fsMod.setDoc(bob.handles.fsMod.doc(bob.handles.db, 'heroHistory', hero.id, 'entries', '2030-01-01'), {
			data: bob.handles.fsMod.Bytes.fromUint8Array(new Uint8Array([ 1 ])),
			kind: 'daily'
		})).rejects.toThrow();
	});

	test('a deleted hero keeps its last version, and its owner can restore it', async () => {
		const alice = await openDevice('alice@gmail.com');
		await alice.load();
		const hero = makeHero('Gone');
		await alice.service().putHero(hero);
		await alice.service().putHero(withNote(hero, 'last words'));
		await alice.settle();
		await alice.service().deleteHero(hero.id);
		await alice.settle();

		await until(async () => (await alice.service().getDeletedHeroes()).some(h => h.heroID === hero.id), 'the deleted hero');
		const deleted = (await alice.service().getDeletedHeroes()).find(h => h.heroID === hero.id)!;
		expect(deleted.entries[0].kind).toBe('deleted');
		const restored = await alice.service().getHistoryVersion(hero.id, deleted.entries[0].id);
		expect(restored.state.notes).toBe('last words');

		const bob = await openDevice('bob@gmail.com');
		expect((await bob.service().getDeletedHeroes()).some(h => h.heroID === hero.id)).toBe(false);

		// Someone who then stores a hero with the same ID can't touch the old owner's kept versions
		await bob.load();
		await bob.service().putHero({ ...makeHero('Same file'), id: hero.id });
		await bob.settle();
		const { fsMod: bf, db: bdb } = bob.handles;
		await expect(bf.setDoc(bf.doc(bdb, 'heroHistory', hero.id), { owner: alice.user.uid, deleted: false }, { merge: true })).rejects.toThrow();
		await expect(bf.setDoc(bf.doc(bdb, 'heroHistory', hero.id, 'entries', '2030-01-01'), {
			data: bf.Bytes.fromUint8Array(new Uint8Array([ 1 ])),
			kind: 'daily'
		})).rejects.toThrow();
		expect((await alice.service().getDeletedHeroes()).some(h => h.heroID === hero.id)).toBe(true);
		await bf.deleteDoc(bf.doc(bdb, 'heroes', hero.id));
		await bob.settle();

		// Its newest deletion comes first, even after a restore earlier the same day
		const later = makeHero('Twice');
		await alice.service().putHero(later);
		await alice.service().putHero(withNote(later, 'v2'));
		await alice.settle();
		await alice.load();
		const kept = await until(async () => ((await alice.service().getHeroHistory(later.id))?.entries.length ?? 0) === 1, 'the kept version')
			.then(() => alice.service().getHeroHistory(later.id));
		await alice.service().putHero(await alice.service().prepareRestore(later.id, kept!.entries[0].id));
		await alice.settle();
		await new Promise(resolve => setTimeout(resolve, 1100));
		await alice.service().deleteHero(later.id);
		await alice.settle();
		await until(async () => (await alice.service().getDeletedHeroes()).some(h => h.heroID === later.id), 'the second deleted hero');
		const twice = (await alice.service().getDeletedHeroes()).find(h => h.heroID === later.id)!;
		expect(twice.entries.map(e => e.kind)).toEqual([ 'deleted', 'restore', 'daily' ]);
		expect((await alice.service().getHistoryVersion(later.id, twice.entries[0].id)).state.notes).toBe('');

		// Restored with its own ID, it's no longer listed as deleted
		alice.service();
		await alice.service().putHero(restored);
		alice.service().markRestored(hero.id);
		await alice.settle();
		expect((await alice.service().getDeletedHeroes()).some(h => h.heroID === hero.id)).toBe(false);
		const laptop = await openDevice('alice@gmail.com');
		expect((await laptop.load()).find(h => h.id === hero.id)?.state.notes).toBe('last words');
		expect(notices.saveFailed).toEqual([]);
	});

	test('restoring an older version keeps the current one first, so the restore can be undone', async () => {
		const alice = await openDevice('alice@gmail.com');
		await alice.load();
		const hero = makeHero('Undo');
		hero.folder = 'Party';
		await alice.service().putHero(hero);
		await alice.service().putHero(withNote(hero, 'good'));
		await alice.settle();
		await alice.load();
		await alice.service().putHero(withNote(alice.display.find(hero.id)!, 'bad AI change'));
		await alice.settle();
		await until(async () => ((await alice.service().getHeroHistory(hero.id))?.entries.length ?? 0) === 1, 'the kept version');
		await alice.load();

		// Today's kept version is from before the day's first change; restore it
		const kept = (await alice.service().getHeroHistory(hero.id))!.entries[0];
		const restored = await alice.service().prepareRestore(hero.id, kept.id);
		expect(restored.folder).toBe('Party');
		await alice.service().putHero(restored);
		await alice.settle();
		expect(notices.conflictCopySaved).toEqual([]);
		expect(notices.saveFailed).toEqual([]);
		expect((await readStoredHero(hero.id))?.state.notes).toBe('');

		// The version it replaced is kept, and can itself be restored
		await until(async () => (await alice.service().getHeroHistory(hero.id))!.entries.some(e => e.kind === 'restore'), 'the version before the restore');
		const before = (await alice.service().getHeroHistory(hero.id))!.entries.find(e => e.kind === 'restore')!;
		expect((await alice.service().getHistoryVersion(hero.id, before.id)).state.notes).toBe('bad AI change');
		expect(before.description).toBe('Hero');

		// Another device sees the restored version
		const phone = await openDevice('alice@gmail.com');
		expect((await phone.load()).find(h => h.id === hero.id)?.state.notes).toBe('');
	});

	test('a director\'s change to a pinned hero keeps its version too, for its owner to see', async () => {
		const alice = await openDevice('alice@gmail.com');
		const hero = makeHero('Shared');
		await alice.service().putHero(hero);
		await alice.settle();

		const dm = await openDevice('dm@gmail.com', 'director');
		await dm.load();
		await dm.service().pin(hero.id, '');
		await dm.settle();
		await dm.load();
		await dm.service().putHero(withNote(dm.display.find(hero.id)!, 'from the DM'));
		await dm.settle();

		alice.service();
		await until(async () => ((await alice.service().getHeroHistory(hero.id))?.entries.length ?? 0) === 1, 'the kept version');
		const history = (await alice.service().getHeroHistory(hero.id))!;
		expect(history.ownerName).toBe('alice@gmail.com');
		expect((await alice.service().getHistoryVersion(hero.id, history.entries[0].id)).state.notes).toBe('');
	});

	test('a save refused because the player was signed out says so, instead of making a conflict copy', async () => {
		const a = await openDevice('alice@gmail.com');
		const hero = makeHero('Signed out');
		await a.service().putHero(hero);
		await a.settle();
		await a.load();

		await a.handles.authMod.signOut(a.handles.auth);
		await a.service().putHero(withNote(a.display.find(hero.id)!, 'after sign-out'));
		await until(() => notices.saveFailed.length > 0, 'the save to fail');
		expect(notices.saveFailed).toEqual([ 'Signed out' ]);
		expect(notices.conflictCopySaved).toEqual([]);
	});
});
