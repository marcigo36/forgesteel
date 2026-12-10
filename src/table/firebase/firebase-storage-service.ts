import { BLOB_FORMAT, BlobCodec } from '@/table/firebase/blob-codec';
import { FirebaseHandles, getFirebase } from '@/table/firebase/firebase';
import { TableAuth, TableUser } from '@/table/table-auth';
import { DataManager } from '@/contexts/data-context';
import { Hero } from '@/models/hero';
import { HeroOutbox } from '@/table/firebase/hero-outbox';
import { Session } from '@/models/session';
import { Sourcebook } from '@/models/sourcebook';
import { StorageService } from '@/services/storage/storage-service';
import { TableNotices } from '@/table/table-notices';
import { Utils } from '@/utils/utils';

/*
 * Firestore layout
 *
 *   members/{email}                          { role }                   - the allowlist, edited in the console
 *   heroes/{heroID}                          { owner, writeID, data, ... } - top level, so directors can reach them
 *   users/{uid}                              { email, name, lastSeen }
 *   users/{uid}/sourcebooks/{sourcebookID}   { data }
 *   users/{uid}/state/session                { data }
 *   users/{uid}/state/hidden-sourcebooks     { ids }
 *   users/{uid}/state/pins                   { ids }                    - other players' heroes a director has pinned
 *
 * Heroes are the data that gets edited on several devices, so their saves form a chain: every save gets a
 * new random writeID, and names the writeID of the version it was based on (baseWriteID). The security
 * rules accept a save only if its baseWriteID is the stored writeID, so a tab working from an out-of-date
 * copy can never overwrite a newer edit; that also holds for a whole series of edits queued while offline,
 * because none of them can link onto a version they never saw. When the server refuses a save, the
 * refused version is kept as a separate "conflict copy" hero, so nothing is lost silently.
 *
 * Changes made elsewhere (another device, or a director editing a player's hero) are shown at once,
 * through upstream's DataManager (a small FORK hook). Every hero object handed to the app carries the
 * version it came from (tableVersion). A save names that version, so an edit made on a copy from before
 * such a change (say, in the hero builder, which keeps its own copy) is recognised and kept as a conflict
 * copy, instead of overwriting the change it never saw.
 *
 * Directors and admins can read and save every hero, and pin other players' heroes to their own list.
 * A pinned hero keeps its owner, and is shown in a "Pinned: <owner>" folder; deleting it only unpins it.
 */

interface HeroDoc {
	owner: string;
	ownerEmail: string;
	ownerName: string;
	name: string;
	writeID: string;
	baseWriteID: string | null;
	editedBy?: string;
	editedByName?: string;
	tab: string;
	format: string;
	data: import('firebase/firestore').Bytes;
	// The last few writeIDs of the version chain, newest last: tells a later page whether a save it finds
	// left behind by a closed page was accepted (and since built on) or refused
	recentWrites?: string[];
	updatedAt: unknown;
}

// A hero as the app holds it: with the version (writeID) it was loaded or saved as. Never stored.
type VersionedHero = Hero & { tableVersion?: string };

const withoutVersion = (hero: Hero): Hero => {
	const copy = Utils.copy(hero) as VersionedHero;
	delete copy.tableVersion;
	return copy;
};

// How the app is told about heroes that changed in storage: upstream's DataManager, through the FORK hook
export interface HeroDisplay {
	showStoredHero(hero: Hero): void;
	forgetHero(hero: Hero): void;
}

interface PinnedHero {
	owner: string;
	ownerEmail: string;
	ownerName: string;
	// The hero's own folder; the app shows it in a "Pinned: <owner>" folder instead
	folder: string;
}

export interface TableHeroSummary {
	id: string;
	name: string;
	ownerName: string;
	ownerEmail: string;
	pinned: boolean;
}

export class FirebaseStorageService implements StorageService {
	private static singleton: FirebaseStorageService | null = null;

	// Upstream creates a storage service in more than one place; they must all share the write chain state
	static instance(): FirebaseStorageService {
		if (!FirebaseStorageService.singleton) {
			FirebaseStorageService.singleton = new FirebaseStorageService();
		}
		return FirebaseStorageService.singleton;
	}

	// Identifies this tab's own writes when they come back through the listeners
	private readonly tabID = Utils.guid();
	// The latest stored writeID of each hero this tab knows: the base of its next save
	private readonly heads = new Map<string, string>();
	// The versions a save may be based on: the one shown last, and this tab's own saves since
	private readonly lineages = new Map<string, Set<string>>();
	// The latest version of each hero, as shown in the app
	private readonly latest = new Map<string, Hero>();
	// Saves sent and not yet confirmed or refused, per hero
	private readonly pending = new Map<string, number>();
	// Changes from elsewhere that arrived while this tab had a save in flight (null: deleted)
	private readonly incoming = new Map<string, HeroDoc | null>();
	// For each hero whose save was refused: the conflict copy that holds this tab's version
	private readonly conflictCopies = new Map<string, Hero>();
	// Other players' heroes this user has pinned
	private readonly pinned = new Map<string, PinnedHero>();
	private readonly pinListeners = new Map<string, () => void>();
	// Pins asked for and not loaded yet; unpin() takes them out, so a quick on-then-off doesn't stick
	private readonly pinning = new Set<string>();
	// Heroes whose ID turned out to be another player's hero's (both imported the same file): old → new
	private readonly rekeyed = new Map<string, { id: string, writeID: string }>();
	// The version chain of each hero, as last seen (see HeroDoc.recentWrites)
	private readonly recentWrites = new Map<string, string[]>();
	private watching = false;
	private outbox: HeroOutbox | null = null;

	// Where changes from elsewhere are shown. Tests set it; the app uses upstream's DataManager.
	display: HeroDisplay | null = null;

	private fb: FirebaseHandles | null = null;
	private user: TableUser | null = null;

	private get handles(): FirebaseHandles {
		if (!this.fb) {
			throw new Error('Cloud storage is not initialized');
		}
		return this.fb;
	}

	private get uid(): string {
		return TableAuth.currentUser.uid;
	}

	private get app(): HeroDisplay | null {
		return this.display ?? DataManager.current;
	}

	/**
	 * Directors and admins see every hero, can save any of them, and can pin them.
	 */
	get isDirector(): boolean {
		const role = (this.user ?? TableAuth.currentUser).role;
		return role === 'director' || role === 'admin';
	}

	/**
	 * The new ID of a hero that was given one when first saved (the hero page follows it).
	 */
	newIDOf(heroID: string): string | null {
		return this.rekeyed.get(heroID)?.id ?? null;
	}

	/**
	 * The owner's name, if the hero is another player's hero that this user has pinned.
	 */
	pinnedOwner(heroID: string): string | null {
		return this.pinned.get(heroID)?.ownerName ?? null;
	}

	async initialize(): Promise<boolean> {
		this.fb = await getFirebase();
		this.user = TableAuth.currentUser;
		this.outbox = new HeroOutbox(this.user.uid, this.tabID);
		const { fsMod, db } = this.fb;
		// Not awaited: it's only bookkeeping, and must not hold up loading when offline
		fsMod.setDoc(
			fsMod.doc(db, 'users', this.user.uid),
			{ email: this.user.email, name: this.user.name, lastSeen: fsMod.serverTimestamp() },
			{ merge: true }
		).catch(err => console.warn('Could not update the user profile', err));
		return true;
	}

	// #region Heroes

	async getHeroes(): Promise<Hero[]> {
		const { fsMod, db } = this.handles;
		const q = fsMod.query(fsMod.collection(db, 'heroes'), fsMod.where('owner', '==', this.uid));
		const snap = await fsMod.getDocs(q);
		const heroes: Hero[] = [];
		snap.docs.forEach(d => {
			const hero = this.adopt(d.id, d.data() as HeroDoc);
			if (hero) {
				heroes.push(hero);
			}
		});

		if (this.isDirector) {
			for (const id of await this.getPinIDs()) {
				const doc = await fsMod.getDoc(fsMod.doc(db, 'heroes', id));
				const data = doc.exists() ? doc.data() as HeroDoc : null;
				if (data && data.owner !== this.uid) {
					this.pinned.set(id, { owner: data.owner, ownerEmail: data.ownerEmail, ownerName: data.ownerName, folder: '' });
					const hero = this.adopt(id, data);
					if (hero) {
						heroes.push(hero);
						this.watchPinned(id);
					}
				} else {
					// Deleted by its owner since it was pinned
					this.savePins(fsMod.arrayRemove(id));
				}
			}
		}

		this.watchHeroes();
		// Not awaited: it may have to wait for the connection
		this.checkSavesLeftBehind().catch(err => console.warn('Could not check saves left by a closed page', err));
		return heroes;
	}

	async getHero(id: string): Promise<Hero | null> {
		const { fsMod, db } = this.handles;
		const snap = await fsMod.getDoc(fsMod.doc(db, 'heroes', id));
		if (!snap.exists()) {
			return null;
		}
		return this.adopt(id, snap.data() as HeroDoc);
	}

	async putHero(hero: Hero): Promise<Hero> {
		const moved = this.rekeyed.get(hero.id);
		if (moved) {
			// A later save of a hero that was given a new ID: it carries on from the new one. A copy from before
			// the move counts as based on the first save under the new ID, so a change made since elsewhere
			// isn't overwritten.
			hero = { ...withoutVersion(hero), id: moved.id, tableVersion: (hero as VersionedHero).tableVersion ?? moved.writeID } as VersionedHero;
		} else if (this.isNewHero(hero.id) && await this.idTakenElsewhere(hero.id)) {
			return this.giveNewID(hero);
		}

		const version = (hero as VersionedHero).tableVersion;
		const lineage = this.lineages.get(hero.id);
		if (version && lineage && !lineage.has(version)) {
			// This edit was made on a version from before a change that came from elsewhere: saving it would
			// silently undo that change. Keep it as a copy, and keep showing the stored version.
			this.saveConflictCopy(hero);
			const stored = this.latest.get(hero.id);
			if (!stored) {
				// Deleted elsewhere: there's no stored version to go back to
				throw new Error(`${hero.name} was deleted on another device. Your changes were kept as "${hero.name} (conflict copy)".`);
			}
			return stored;
		}

		const writeID = this.writeHero(hero, err => this.onHeroRejected(hero, err));
		const ownLineage = this.lineages.get(hero.id) ?? new Set<string>();
		ownLineage.add(writeID);
		this.lineages.set(hero.id, ownLineage);
		const saved: VersionedHero = { ...hero, tableVersion: writeID };
		this.latest.set(hero.id, saved);
		return saved;
	}

	async deleteHero(id: string): Promise<void> {
		// A deleted conflict copy must not come back with the next conflict on its original
		for (const [ original, copy ] of this.conflictCopies) {
			if (copy.id === id) {
				this.conflictCopies.delete(original);
			}
		}
		if (this.pinned.has(id)) {
			// Someone else's hero: only take it off this user's list
			this.unpin(id);
			return;
		}

		const { fsMod, db } = this.handles;
		this.forget(id);
		// Not awaited, so deleting works offline; the delete is sent when the connection comes back
		fsMod.deleteDoc(fsMod.doc(db, 'heroes', id))
			.catch(err => TableNotices.saveFailed('the deletion', err));
	}

	/**
	 * Every hero at the table except this user's own, for a director to choose which to pin.
	 */
	async listTableHeroes(): Promise<TableHeroSummary[]> {
		const { fsMod, db } = this.handles;
		const snap = await fsMod.getDocs(fsMod.collection(db, 'heroes'));
		return snap.docs
			.map(d => ({ id: d.id, doc: d.data() as HeroDoc }))
			.filter(x => x.doc.owner !== this.uid)
			.map(x => ({ id: x.id, name: x.doc.name, ownerName: x.doc.ownerName, ownerEmail: x.doc.ownerEmail, pinned: this.pinned.has(x.id) }))
			.sort((a, b) => a.ownerName.localeCompare(b.ownerName) || a.name.localeCompare(b.name));
	}

	/**
	 * Returns false if the hero wasn't pinned after all: it no longer exists, or unpin() came first.
	 */
	async pin(id: string): Promise<boolean> {
		if (this.pinned.has(id)) {
			return true;
		}
		const { fsMod, db } = this.handles;
		this.pinning.add(id);
		const snap = await fsMod.getDoc(fsMod.doc(db, 'heroes', id));
		if (!this.pinning.delete(id) || !snap.exists()) {
			return false;
		}
		const data = snap.data() as HeroDoc;
		this.pinned.set(id, { owner: data.owner, ownerEmail: data.ownerEmail, ownerName: data.ownerName, folder: '' });
		const hero = this.adopt(id, data);
		this.savePins(fsMod.arrayUnion(id));
		this.watchPinned(id);
		if (hero) {
			this.app?.showStoredHero(hero);
		}
		return true;
	}

	unpin(id: string) {
		const { fsMod } = this.handles;
		this.pinning.delete(id);
		const hero = this.latest.get(id);
		this.pinListeners.get(id)?.();
		this.pinListeners.delete(id);
		this.pinned.delete(id);
		this.forget(id);
		this.savePins(fsMod.arrayRemove(id));
		if (hero) {
			this.app?.forgetHero(hero);
		}
	}

	private async getPinIDs(): Promise<string[]> {
		const { fsMod, db } = this.handles;
		const snap = await fsMod.getDoc(fsMod.doc(db, 'users', this.uid, 'state', 'pins'));
		return snap.exists() ? (snap.data().ids as string[] ?? []) : [];
	}

	private savePins(change: import('firebase/firestore').FieldValue) {
		const { fsMod, db } = this.handles;
		fsMod.setDoc(fsMod.doc(db, 'users', this.uid, 'state', 'pins'), { ids: change, updatedAt: fsMod.serverTimestamp() }, { merge: true })
			.catch(err => TableNotices.saveFailed('your pinned heroes', err));
	}

	/**
	 * Writes the hero without waiting for the server: Firestore applies it to the local cache at once and
	 * sends it when it can. Waiting would freeze the app whenever the connection drops. Returns the new writeID.
	 */
	private writeHero(hero: Hero, onRejected: (err: unknown) => void): string {
		const { fsMod, db } = this.handles;
		const user = this.user ?? TableAuth.currentUser;
		const pin = this.pinned.get(hero.id);
		// The app shows pinned heroes in a folder of their own; store the hero with its real folder
		const stored = { ...withoutVersion(hero), folder: pin ? pin.folder : hero.folder };
		const writeID = Utils.guid();
		const recent = [ ...(this.recentWrites.get(hero.id) ?? []), writeID ].slice(-50);
		this.recentWrites.set(hero.id, recent);
		const data: HeroDoc = {
			owner: pin ? pin.owner : user.uid,
			ownerEmail: pin ? pin.ownerEmail : user.email,
			ownerName: pin ? pin.ownerName : user.name,
			name: hero.name,
			writeID: writeID,
			baseWriteID: this.heads.get(hero.id) ?? null,
			editedBy: user.uid,
			editedByName: user.name,
			recentWrites: recent,
			tab: this.tabID,
			format: BLOB_FORMAT,
			data: fsMod.Bytes.fromUint8Array(BlobCodec.encode(stored)),
			updatedAt: fsMod.serverTimestamp()
		};
		this.heads.set(hero.id, writeID);
		this.pending.set(hero.id, (this.pending.get(hero.id) ?? 0) + 1);
		this.outbox?.add(hero.id, { writeID: writeID, baseWriteID: data.baseWriteID, hero: withoutVersion(hero) });
		// merge keeps fields this code doesn't own
		fsMod.setDoc(fsMod.doc(db, 'heroes', hero.id), data, { merge: true })
			.then(() => {
				this.outbox?.remove(hero.id, writeID);
				this.settled(hero.id);
			}, err => {
				this.outbox?.remove(hero.id, writeID);
				onRejected(err);
				this.settled(hero.id);
			});
		return writeID;
	}

	private settled(id: string) {
		const left = (this.pending.get(id) ?? 1) - 1;
		if (left > 0) {
			this.pending.set(id, left);
			return;
		}
		this.pending.delete(id);
		// A change from elsewhere that arrived while this save was in flight can be shown now
		if (this.incoming.has(id)) {
			this.showIncoming(id);
		}
	}

	private onHeroRejected(hero: Hero, err: unknown) {
		const code = (err as { code?: string }).code;
		if (code !== 'permission-denied') {
			TableNotices.saveFailed(hero.name, err);
			return;
		}
		if (!this.handles.auth.currentUser) {
			// Signed out (in another tab, say): not a clash, and a copy couldn't be saved either
			TableNotices.saveFailed(hero.name, new Error('You were signed out. Sign in again, then make the change again.'));
			return;
		}
		// Another device or person saved first (or deleted the hero). Keep this tab's version as a new hero.
		this.saveConflictCopy(hero);
	}

	private saveConflictCopy(hero: Hero) {
		let copy = this.conflictCopies.get(hero.id);
		if (!copy) {
			copy = { ...Utils.copy(hero), id: Utils.guid(), name: `${hero.name} (conflict copy)` };
			this.conflictCopies.set(hero.id, copy);
			TableNotices.conflictCopySaved(hero.name, copy.name);
		}
		// The copy is this user's own hero, in the original's real folder
		const pin = this.pinned.get(hero.id);
		// (unpinned meanwhile: the folder shown was only the pin's label)
		const folder = pin ? pin.folder : (hero.folder.startsWith('Pinned: ') ? '' : hero.folder);
		const version: Hero = { ...withoutVersion(hero), id: copy.id, name: copy.name, folder: folder };
		const name = copy.name;
		// Later refusals carry later edits, so the copy always ends up with this tab's latest version
		const writeID = this.writeHero(version, e => TableNotices.saveFailed(name, e));
		this.lineages.set(copy.id, new Set([ writeID ]));
		const shown: VersionedHero = { ...version, tableVersion: writeID };
		this.latest.set(copy.id, shown);
		this.app?.showStoredHero(shown);
	}

	private isNewHero(id: string): boolean {
		return !this.heads.has(id) && !this.lineages.has(id) && !this.latest.has(id);
	}

	/**
	 * Hero IDs come with the hero: two players who import the same hero file both have a hero with the
	 * same ID. Before the first save, check that no one else's hero already uses it.
	 */
	private async idTakenElsewhere(id: string): Promise<boolean> {
		const { fsMod, db } = this.handles;
		const check = fsMod.getDocFromServer(fsMod.doc(db, 'heroes', id))
			.then(snap => snap.exists() && (snap.data() as HeroDoc).owner !== this.uid)
			// Players may not read others' heroes, but may see that an ID is free: refused means taken
			.catch(err => (err as { code?: string }).code === 'permission-denied');
		// Offline or slow: go ahead; if the ID is taken after all, the save is refused and kept as a copy
		const wait = new Promise<boolean>(resolve => setTimeout(() => resolve(false), 3000));
		return Promise.race([ check, wait ]);
	}

	private giveNewID(hero: Hero): Hero {
		const newID = Utils.guid();
		const moved: Hero = { ...withoutVersion(hero), id: newID };
		const writeID = this.writeHero(moved, err => this.onHeroRejected(moved, err));
		this.rekeyed.set(hero.id, { id: newID, writeID: writeID });
		this.lineages.set(newID, new Set([ writeID ]));
		const saved: VersionedHero = { ...moved, tableVersion: writeID };
		this.latest.set(newID, saved);
		this.app?.forgetHero(hero);
		this.app?.showStoredHero(saved);
		return saved;
	}

	/**
	 * Saves made in a page that closed before the server answered (offline at the table, say). Firestore
	 * sends them when it can; any it refused because the hero changed elsewhere are kept as conflict copies.
	 */
	private async checkSavesLeftBehind() {
		const left = await this.outbox?.leftBehind() ?? [];
		if (left.length === 0) {
			return;
		}
		const { fsMod, db } = this.handles;
		// Resolves once the server has answered every save Firestore kept from the closed page
		await fsMod.waitForPendingWrites(db);
		for (const [ id, save ] of left) {
			let stored: HeroDoc | null;
			try {
				const snap = await fsMod.getDocFromServer(fsMod.doc(db, 'heroes', id));
				stored = snap.exists() ? snap.data() as HeroDoc : null;
			} catch (err) {
				if ((err as { code?: string }).code !== 'permission-denied') {
					// Offline again: try next time the app starts
					continue;
				}
				// Someone else's hero has this ID (a file both imported): this save can't have gone through
				stored = { owner: '', writeID: '' } as HeroDoc;
			}
			this.outbox?.remove(id, save.writeID);
			const accepted = stored?.writeID === save.writeID || !!stored?.recentWrites?.includes(save.writeID);
			if (accepted || stored?.tab === this.tabID || this.conflictCopies.has(id)) {
				// Accepted (and maybe built on since); or this page has saved the hero since, and dealt with any clash
				continue;
			}
			if (!stored && save.baseWriteID === null) {
				// A new hero that never reached the server: save it now
				const saved = await this.putHero(save.hero);
				this.app?.showStoredHero(saved);
				continue;
			}
			this.saveConflictCopy(save.hero);
		}
	}

	/**
	 * Takes in a hero as stored: from now on, saves are based on this version.
	 */
	private adopt(id: string, doc: HeroDoc): Hero | null {
		try {
			const hero = BlobCodec.decode<VersionedHero>(doc.data.toUint8Array());
			hero.id = id;
			hero.tableVersion = doc.writeID;
			const pin = this.pinned.get(id);
			if (pin) {
				// The owner's labels can change (a new Google name); saves must send them as stored
				pin.owner = doc.owner;
				pin.ownerEmail = doc.ownerEmail;
				pin.ownerName = doc.ownerName;
				pin.folder = hero.folder;
				hero.folder = `Pinned: ${doc.ownerName}`;
			}
			this.recentWrites.set(id, doc.recentWrites ?? [ doc.writeID ]);
			this.heads.set(id, doc.writeID);
			this.lineages.set(id, new Set([ doc.writeID ]));
			this.latest.set(id, hero);
			return hero;
		} catch (err) {
			console.error(`Could not read hero ${id}`, err);
			return null;
		}
	}

	private forget(id: string) {
		this.heads.delete(id);
		this.recentWrites.delete(id);
		this.lineages.delete(id);
		this.latest.delete(id);
		this.incoming.delete(id);
		this.conflictCopies.delete(id);
	}

	/**
	 * A hero changed (or was deleted: null) somewhere other than this tab.
	 */
	private onChangedElsewhere(id: string, doc: HeroDoc | null) {
		if (doc && (doc.tab === this.tabID || doc.writeID === this.heads.get(id))) {
			return;
		}
		if (!doc && !this.heads.has(id)) {
			// Already gone here
			return;
		}
		this.incoming.set(id, doc);
		// With a save of this tab's in flight, that save will be refused (it's based on an older version)
		// and become a conflict copy; the change is shown once that has happened
		if (!this.pending.has(id)) {
			this.showIncoming(id);
		}
	}

	private showIncoming(id: string) {
		const doc = this.incoming.get(id);
		this.incoming.delete(id);
		const app = this.app;

		if (doc === undefined) {
			return;
		}
		// This tab's refused saves have all settled into their conflict copy; a later clash gets a new one
		this.conflictCopies.delete(id);

		if (doc === null) {
			const hero = this.latest.get(id);
			if (this.pinned.has(id)) {
				this.unpin(id);
				if (hero) {
					TableNotices.pinnedHeroDeleted(hero.name);
				}
				return;
			}
			this.forget(id);
			// No version is current any more: a save from an old copy (say, an open hero builder) becomes a
			// conflict copy, rather than quietly bringing the hero back
			this.lineages.set(id, new Set());
			if (hero && app) {
				app.forgetHero(hero);
			} else if (hero) {
				TableNotices.changedElsewhere(hero.name);
			}
			return;
		}

		const hero = this.adopt(id, doc);
		if (!hero) {
			return;
		}
		if (!app) {
			// Without the app hook, the player has to reload; saves until then become conflict copies
			TableNotices.changedElsewhere(hero.name);
			return;
		}
		app.showStoredHero(hero);
		// Tell players when someone else (the director) changed their hero
		const user = this.user ?? TableAuth.currentUser;
		if (doc.owner === user.uid && doc.editedBy && doc.editedBy !== user.uid) {
			TableNotices.changedBy(hero.name, doc.editedByName || 'someone else');
		}
	}

	/**
	 * Listens for changes to this player's heroes made by other devices and tabs, or by a director.
	 */
	private watchHeroes() {
		if (this.watching) {
			return;
		}
		this.watching = true;

		const { fsMod, db } = this.handles;
		const q = fsMod.query(fsMod.collection(db, 'heroes'), fsMod.where('owner', '==', this.uid));
		let first = true;
		fsMod.onSnapshot(q, snap => {
			// The first snapshot repeats what getHeroes read, unless something changed in between: then it
			// matters. (One from this device's cache can only repeat it, or be older.)
			if (first) {
				first = false;
				if (snap.metadata.fromCache) {
					return;
				}
			}
			snap.docChanges().forEach(change => {
				if (change.doc.metadata.hasPendingWrites) {
					return;
				}
				this.onChangedElsewhere(change.doc.id, change.type === 'removed' ? null : change.doc.data() as HeroDoc);
			});
		}, err => console.warn('Stopped listening for hero changes', err));
	}

	private watchPinned(id: string) {
		if (this.pinListeners.has(id)) {
			return;
		}
		const { fsMod, db } = this.handles;
		let first = true;
		const stop = fsMod.onSnapshot(fsMod.doc(db, 'heroes', id), snap => {
			if (first) {
				first = false;
				if (snap.metadata.fromCache) {
					return;
				}
			}
			if (snap.metadata.hasPendingWrites) {
				return;
			}
			this.onChangedElsewhere(id, snap.exists() ? snap.data() as HeroDoc : null);
		}, err => console.warn(`Stopped listening for changes to hero ${id}`, err));
		this.pinListeners.set(id, stop);
	}

	// #endregion

	// #region Homebrew sourcebooks

	async getSourcebooks(): Promise<Sourcebook[]> {
		const { fsMod, db } = this.handles;
		const snap = await fsMod.getDocs(fsMod.collection(db, 'users', this.uid, 'sourcebooks'));
		return snap.docs
			.map(d => this.readBlob<Sourcebook>(d.data()))
			.filter(sb => !!sb);
	}

	async getSourcebook(id: string): Promise<Sourcebook | null> {
		const { fsMod, db } = this.handles;
		const snap = await fsMod.getDoc(fsMod.doc(db, 'users', this.uid, 'sourcebooks', id));
		return snap.exists() ? this.readBlob<Sourcebook>(snap.data()) : null;
	}

	async putSourcebook(sourcebook: Sourcebook): Promise<Sourcebook> {
		const { fsMod, db } = this.handles;
		fsMod.setDoc(fsMod.doc(db, 'users', this.uid, 'sourcebooks', sourcebook.id), this.blobDoc(sourcebook))
			.catch(err => TableNotices.saveFailed(sourcebook.name || 'the sourcebook', err));
		return sourcebook;
	}

	async deleteSourcebook(id: string): Promise<void> {
		const { fsMod, db } = this.handles;
		fsMod.deleteDoc(fsMod.doc(db, 'users', this.uid, 'sourcebooks', id))
			.catch(err => TableNotices.saveFailed('the deletion', err));
	}

	// #endregion

	// #region Session

	async getSession(): Promise<Session | null> {
		const { fsMod, db } = this.handles;
		const snap = await fsMod.getDoc(fsMod.doc(db, 'users', this.uid, 'state', 'session'));
		return snap.exists() ? this.readBlob<Session>(snap.data()) : null;
	}

	async putSession(session: Session): Promise<Session> {
		const { fsMod, db } = this.handles;
		fsMod.setDoc(fsMod.doc(db, 'users', this.uid, 'state', 'session'), this.blobDoc(session))
			.catch(err => TableNotices.saveFailed('the session', err));
		return session;
	}

	// #endregion

	// #region Hidden sourcebook IDs

	async getHiddenSourcebookIDs(): Promise<string[] | null> {
		const { fsMod, db } = this.handles;
		const snap = await fsMod.getDoc(fsMod.doc(db, 'users', this.uid, 'state', 'hidden-sourcebooks'));
		return snap.exists() ? (snap.data().ids as string[]) : null;
	}

	async putHiddenSourcebookIDs(ids: string[]): Promise<string[]> {
		const { fsMod, db } = this.handles;
		fsMod.setDoc(fsMod.doc(db, 'users', this.uid, 'state', 'hidden-sourcebooks'), { ids: ids, updatedAt: fsMod.serverTimestamp() })
			.catch(err => TableNotices.saveFailed('your sourcebook settings', err));
		return ids;
	}

	// #endregion

	private blobDoc(value: unknown) {
		const { fsMod } = this.handles;
		return {
			format: BLOB_FORMAT,
			data: fsMod.Bytes.fromUint8Array(BlobCodec.encode(value)),
			updatedAt: fsMod.serverTimestamp()
		};
	}

	private readBlob<T>(doc: import('firebase/firestore').DocumentData): T | null {
		try {
			return BlobCodec.decode<T>((doc.data as import('firebase/firestore').Bytes).toUint8Array());
		} catch (err) {
			console.error('Could not read stored data', err);
			return null;
		}
	}
};
