import { BLOB_FORMAT, BlobCodec } from '@/fork/firebase/blob-codec';
import { FirebaseHandles, getFirebase } from '@/fork/firebase/firebase';
import { Hero, HeroOverview } from '@/models/hero';
import { TableAuth, TableUser } from '@/fork/table-auth';
import { DataManager } from '@/contexts/data-context';
import { HeroLogic } from '@/logic/hero-logic';
import { HeroUpdateLogic } from '@/logic/update/hero-update-logic';
import { Session } from '@/models/session';
import { Sourcebook } from '@/models/sourcebook';
import { SourcebookData } from '@/data/sourcebook-data';
import { SourcebookLogic } from '@/logic/sourcebook-logic';
import { StorageService } from '@/services/storage/storage-service';
import { TableNotices } from '@/fork/table-notices';
import { UpdateLogic } from '@/logic/update/update-logic';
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
 *   users/{uid}/state/pins                   { ids, view }              - other players' heroes a director has pinned,
 *                                                                          and the folder and visibility each has in their list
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
 * History: the first time a stored hero is changed on a day, its version from before the change is kept
 * as heroHistory/{heroID}/entries/{date}; its last version is kept when it's deleted, and its current
 * version when an older one is restored over it. The rules
 * let these be created and never changed or deleted; heroHistory/{heroID} lists them (and whether the
 * hero is deleted), so the app can offer to restore one.
 *
 * Directors and admins can read and save every hero, and pin other players' heroes to their own list.
 * A pinned hero keeps its owner; where the director files it, and whether it's shown as active, is the
 * director's own (kept with their pins, not in the hero). Deleting it only unpins it.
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
	updatedAt: unknown;
}

// A hero as the app holds it: with the version (writeID) it was loaded or saved as. Never stored.
type VersionedHero = Hero & { tableVersion?: string };

const withoutVersion = (hero: Hero): Hero => {
	const copy = Utils.copy(hero) as VersionedHero;
	delete copy.tableVersion;
	return copy;
};

// Whether two versions of a hero differ only in folder and active flag (and stored version)
const sameApartFromView = (a: Hero, b: Hero) => {
	const strip = (h: Hero) => JSON.stringify({ ...withoutVersion(h), folder: '', isActive: true });
	return strip(a) === strip(b);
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
	// The hero's own folder and active flag, as its owner set them: saves keep them
	folder: string;
	active: boolean;
	// The folder and active flag the director sees it with
	view: PinView;
}

interface PinView {
	folder: string;
	active: boolean;
}

export interface TableHeroSummary {
	id: string;
	name: string;
	// null if the hero couldn't be read
	overview: HeroOverview | null;
	description: string;
	ownerName: string;
	ownerEmail: string;
	pinned: boolean;
}

// A kept version of a hero: before its first change of a day ("2026-12-14"), its last version when it
// was deleted ("2026-12-14-deleted-150212"), or the version an older one was restored over
// ("2026-12-14-restore-150212")
export interface HistoryEntry {
	id: string;
	name: string;
	kind: 'daily' | 'deleted' | 'restore';
	// "Level 3 Dwarf Fury", as it was
	description?: string;
}

export interface HeroHistory {
	heroID: string;
	name: string;
	ownerName: string;
	deleted: boolean;
	entries: HistoryEntry[];
}

const pad = (n: number) => String(n).padStart(2, '0');
const localDay = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
// When an entry was kept, as text that sorts: a day's version is from before that day's changes
const entryTime = (id: string) => {
	const time = id.slice(-6);
	return `${id.slice(0, 10)} ${id.length > 10 && /^\d{6}$/.test(time) ? time : '000000'}`;
};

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
	private readonly conflictCopies = new Map<string, { copy: Hero, writeID: string }>();
	// Heroes deleted in this tab: a refused save still in flight mustn't bring one back as a conflict copy
	private readonly deletedHere = new Set<string>();
	// Heroes whose version from before today's first change this tab has kept (or found kept): "id:day"
	private readonly keptToday = new Set<string>();
	// The current time; tests move it to another day
	now = () => new Date();
	// Other players' heroes this user has pinned
	private readonly pinned = new Map<string, PinnedHero>();
	private readonly pinListeners = new Map<string, () => void>();
	// Pins asked for and not loaded yet; unpin() takes them out, so a quick on-then-off doesn't stick
	private readonly pinning = new Set<string>();
	private watching = false;
	// Built-in and homebrew sourcebooks, to bring heroes stored in an older format up to date
	private sourcebooks: Sourcebook[] = [];
	private sourcebooksLoaded: Promise<void> = Promise.resolve();
	// The stored version (writeID) of each session, homebrew and settings document, by path
	private readonly storedVersions = new Map<string, string | null>();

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
	 * The owner's name, if the hero is another player's hero that this user has pinned.
	 */
	pinnedOwner(heroID: string): string | null {
		return this.pinned.get(heroID)?.ownerName ?? null;
	}

	async initialize(): Promise<boolean> {
		this.fb = await getFirebase();
		this.user = TableAuth.currentUser;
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
		// Heroes loaded now are brought up to date by the app; ones that arrive later (pins, live changes) here,
		// against these sourcebooks (made ready as the app does). Loaded first, so changes can be watched for
		// straight after the heroes are read. (This never fails: a failure here mustn't stop heroes loading.)
		this.sourcebooksLoaded = Promise.all([ Promise.resolve().then(SourcebookData.loadAll), this.getSourcebooks().catch(() => []) ])
			.then(([ builtIn, homebrew ]) => {
				homebrew.forEach(sourcebook => {
					try {
						UpdateLogic.updateSourcebook(sourcebook);
					} catch (err) {
						console.error(`Error while updating sourcebook [${sourcebook.name} - ${sourcebook.id}]`, err);
					}
				});
				this.sourcebooks = SourcebookLogic.getSourcebooks(builtIn, homebrew);
			})
			.catch(err => console.warn('Could not load sourcebooks to update heroes with', err));
		await this.sourcebooksLoaded;

		const q = fsMod.query(fsMod.collection(db, 'heroes'), fsMod.where('owner', '==', this.uid));
		const snap = await fsMod.getDocs(q);
		const heroes: Hero[] = [];
		snap.docs.forEach(d => {
			const hero = this.adopt(d.id, d.data() as HeroDoc);
			if (hero) {
				heroes.push(hero);
			}
		});
		// Straight away: a change that arrives from now on isn't missed
		this.watchHeroes();

		if (this.isDirector) {
			const pins = await this.getPins();
			for (const id of pins.ids) {
				let data: HeroDoc | null;
				try {
					const doc = await fsMod.getDoc(fsMod.doc(db, 'heroes', id));
					data = doc.exists() ? doc.data() as HeroDoc : null;
				} catch (err) {
					// Offline, and not in this device's cache: leave it out this time, but keep the pin
					console.warn(`Could not load pinned hero ${id}`, err);
					continue;
				}
				if (data && data.owner !== this.uid) {
					this.pinned.set(id, { owner: data.owner, ownerEmail: data.ownerEmail, ownerName: data.ownerName, folder: '', active: true, view: pins.view[id] ?? { folder: '', active: true } });
					const hero = this.adopt(id, data);
					if (hero) {
						heroes.push(hero);
						this.watchPinned(id);
					}
				} else {
					// Deleted by its owner since it was pinned
					this.savePins({ ids: fsMod.arrayRemove(id), view: { [id]: fsMod.deleteField() } });
				}
			}
		}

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
		const pin = this.pinned.get(hero.id);
		if (pin && (hero.folder !== pin.view.folder || hero.isActive !== pin.view.active)) {
			// A pinned hero's folder and active flag are the director's own: kept with the pins
			pin.view = { folder: hero.folder, active: hero.isActive };
			this.savePinView(hero.id, pin.view);
			const shown = this.latest.get(hero.id);
			if (shown && sameApartFromView(hero, shown)) {
				// Nothing else changed: the hero itself isn't saved again
				const updated: VersionedHero = { ...shown, folder: hero.folder, isActive: hero.isActive };
				this.latest.set(hero.id, updated);
				return updated;
			}
		}

		const version = (hero as VersionedHero).tableVersion;
		const lineage = this.lineages.get(hero.id);
		if (version && lineage && !lineage.has(version)) {
			// This edit was made on a version from before a change that came from elsewhere: saving it would
			// silently undo that change. Keep it as a copy, and keep showing the stored version.
			const stored = this.latest.get(hero.id);
			// (Deleted elsewhere: the error below says so, instead of the clash notice)
			this.saveConflictCopy(hero, stored ? 'clash' : 'deleted', `${hero.id}:${version}`);
			if (!stored) {
				// Deleted elsewhere: there's no stored version to go back to
				throw new Error(`${hero.name} was deleted on another device. Your changes were kept as "${hero.name} (conflict copy)".`);
			}
			return stored;
		}

		// The version this save replaces is kept, if it's the first change of the day
		this.keepVersion(hero.id, 'daily');

		// (Saved again after being deleted here: an imported hero file, say)
		this.deletedHere.delete(hero.id);
		// A first save is refused only if the ID is taken: hero IDs come from hero files, so two players who
		// import the same file have heroes with the same ID
		const firstSave = !this.heads.has(hero.id);
		const writeID = this.writeHero(hero, err => this.onHeroRejected(hero, err, firstSave));
		const ownLineage = this.lineages.get(hero.id) ?? new Set<string>();
		ownLineage.add(writeID);
		this.lineages.set(hero.id, ownLineage);
		const saved: VersionedHero = { ...hero, tableVersion: writeID };
		this.latest.set(hero.id, saved);
		return saved;
	}

	async deleteHero(id: string): Promise<void> {
		// A deleted conflict copy must not come back with the next conflict on its original
		for (const [ key, entry ] of this.conflictCopies) {
			if (entry.copy.id === id) {
				this.conflictCopies.delete(key);
			}
		}
		if (this.pinned.has(id)) {
			// Someone else's hero: only take it off this user's list
			this.unpin(id);
			return;
		}

		const { fsMod, db } = this.handles;
		// Its last version is kept, sent before the deletion
		this.keepVersion(id, 'deleted');
		this.forget(id);
		this.deletedHere.add(id);
		// Not awaited, so deleting works offline; the delete is sent when the connection comes back
		fsMod.deleteDoc(fsMod.doc(db, 'heroes', id))
			.catch(err => TableNotices.saveFailed('the deletion', err));
	}

	// #region History

	/**
	 * Keeps the stored version of a hero: before its first change of the day ('daily'), or as it's deleted.
	 * Never awaited, so saving and deleting still work offline. A day's version that another tab or
	 * device already kept is left as it is (the rules refuse a second one).
	 */
	private keepVersion(id: string, kind: HistoryEntry['kind']) {
		const previous = this.latest.get(id);
		if (!previous || !this.heads.has(id)) {
			// Never stored: there's nothing to keep
			return;
		}
		const now = this.now();
		const day = localDay(now);
		if (kind === 'daily') {
			if (this.keptToday.has(`${id}:${day}`)) {
				return;
			}
			this.keptToday.add(`${id}:${day}`);
		}

		const { fsMod, db } = this.handles;
		const user = this.user ?? TableAuth.currentUser;
		const pin = this.pinned.get(id);
		const stored = pin ? { ...withoutVersion(previous), folder: pin.folder, isActive: pin.active } : withoutVersion(previous);
		let description = '';
		try {
			description = HeroLogic.getHeroDescription(previous);
		} catch {
			// Only a label
		}
		const entry: HistoryEntry = {
			id: kind === 'daily' ? day : `${day}-${kind}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`,
			name: previous.name,
			kind: kind,
			description: description
		};
		const catalogRef = fsMod.doc(db, 'heroHistory', id);
		const entryRef = fsMod.doc(db, 'heroHistory', id, 'entries', entry.id);
		const write = () => {
			const batch = fsMod.writeBatch(db);
			batch.set(catalogRef, {
				owner: pin ? pin.owner : user.uid,
				ownerEmail: pin ? pin.ownerEmail : user.email,
				ownerName: pin ? pin.ownerName : user.name,
				name: previous.name,
				deleted: kind === 'deleted',
				entries: fsMod.arrayUnion(entry),
				updatedAt: fsMod.serverTimestamp()
			}, { merge: true });
			batch.set(entryRef, {
				name: previous.name,
				kind: kind,
				writeID: (previous as VersionedHero).tableVersion ?? null,
				format: BLOB_FORMAT,
				data: fsMod.Bytes.fromUint8Array(BlobCodec.encode(stored)),
				by: user.uid,
				byName: user.name,
				savedAt: fsMod.serverTimestamp()
			});
			return batch.commit();
		};
		const quiet = () => {
			// Refused: today's version was already kept (by another tab or device), which is the one to keep
		};

		if (kind !== 'daily') {
			// Queued now, so it reaches the server before the deletion or the restored version
			write().catch(quiet);
			return;
		}
		fsMod.getDoc(entryRef)
			.then(d => d.exists(), () => false)
			.then(exists => exists ? undefined : write())
			.catch(quiet);
	}

	/** The versions kept of a hero, newest first; null if none were. */
	async getHeroHistory(id: string): Promise<HeroHistory | null> {
		const { fsMod, db } = this.handles;
		const snap = await fsMod.getDoc(fsMod.doc(db, 'heroHistory', id));
		return snap.exists() ? this.toHistory(id, snap.data()) : null;
	}

	/** This user's deleted heroes that have a kept version; each one's newest deletion comes first. */
	async getDeletedHeroes(): Promise<HeroHistory[]> {
		const { fsMod, db } = this.handles;
		const snap = await fsMod.getDocs(fsMod.query(
			fsMod.collection(db, 'heroHistory'),
			fsMod.where('owner', '==', this.uid),
			fsMod.where('deleted', '==', true)
		));
		return snap.docs
			.map(d => this.toHistory(d.id, d.data()))
			// One restored on another device (and not marked yet) isn't deleted
			.filter(h => !this.latest.has(h.heroID))
			.map(h => ({ ...h, entries: [ ...h.entries.filter(e => e.kind === 'deleted'), ...h.entries.filter(e => e.kind !== 'deleted') ] }))
			.filter(h => h.entries[0]?.kind === 'deleted');
	}

	/** A kept version of a hero, brought up to date as a hero loaded from storage is. */
	async getHistoryVersion(id: string, entryID: string): Promise<Hero> {
		const { fsMod, db } = this.handles;
		const snap = await fsMod.getDoc(fsMod.doc(db, 'heroHistory', id, 'entries', entryID));
		if (!snap.exists()) {
			throw new Error('That version isn\'t there any more.');
		}
		const hero = BlobCodec.decode<Hero>((snap.data().data as import('firebase/firestore').Bytes).toUint8Array());
		HeroUpdateLogic.updateHero(hero, this.sourcebooks);
		return hero;
	}

	/**
	 * A kept version of a hero in its list, ready to be saved over the current one: it keeps the hero's
	 * folder and visibility as they are now. The current version is kept first, so a restore can be undone.
	 */
	async prepareRestore(id: string, entryID: string): Promise<Hero> {
		const current = this.latest.get(id);
		if (!current) {
			throw new Error('That hero isn\'t in your list.');
		}
		const restored = await this.getHistoryVersion(id, entryID) as VersionedHero;
		this.keepVersion(id, 'restore');
		// Today's first change is this restore, and its version was just kept
		this.keptToday.add(`${id}:${localDay(this.now())}`);
		const shown = this.latest.get(id) ?? current;
		restored.id = id;
		restored.folder = shown.folder;
		restored.isActive = shown.isActive;
		restored.tableVersion = (shown as VersionedHero).tableVersion;
		return restored;
	}

	/** Whether this user's list has a hero with this ID */
	hasHero(id: string) {
		return this.latest.has(id);
	}

	/** Marks a deleted hero as restored (call after saving it again). */
	markRestored(id: string) {
		const { fsMod, db } = this.handles;
		fsMod.setDoc(fsMod.doc(db, 'heroHistory', id), { deleted: false, updatedAt: fsMod.serverTimestamp() }, { merge: true })
			.catch(() => {
				// Only the list of deleted heroes is affected: it filters out heroes that are back anyway
			});
	}

	private toHistory(id: string, data: Record<string, unknown>): HeroHistory {
		const entries = (Array.isArray(data.entries) ? data.entries : []) as HistoryEntry[];
		return {
			heroID: id,
			name: String(data.name ?? ''),
			ownerName: String(data.ownerName ?? ''),
			deleted: data.deleted === true,
			entries: [ ...entries ].sort((a, b) => entryTime(b.id).localeCompare(entryTime(a.id)))
		};
	}

	// #endregion

	/**
	 * Every hero at the table except this user's own, for a director to choose which to pin.
	 */
	async listTableHeroes(): Promise<TableHeroSummary[]> {
		const { fsMod, db } = this.handles;
		const snap = await fsMod.getDocs(fsMod.collection(db, 'heroes'));
		return snap.docs
			.map(d => ({ id: d.id, doc: d.data() as HeroDoc }))
			.filter(x => x.doc.owner !== this.uid)
			.map(x => {
				let hero: Hero | null = null;
				try {
					hero = BlobCodec.decode<Hero>(x.doc.data.toUint8Array());
					hero.id = x.id;
				} catch (err) {
					console.warn(`Could not read hero ${x.id}`, err);
				}
				return {
					id: x.id,
					name: x.doc.name,
					overview: hero ? HeroLogic.createOverview(hero) : null,
					description: hero ? HeroLogic.getHeroDescription(hero) : '',
					ownerName: x.doc.ownerName,
					ownerEmail: x.doc.ownerEmail,
					pinned: this.pinned.has(x.id)
				};
			})
			.sort((a, b) => a.ownerName.localeCompare(b.ownerName) || a.name.localeCompare(b.name));
	}

	/**
	 * Pins the hero into this user's list, in the given folder.
	 * Returns false if the hero wasn't pinned after all: it no longer exists, or unpin() came first.
	 */
	async pin(id: string, folder: string): Promise<boolean> {
		if (this.pinned.has(id)) {
			return true;
		}
		const { fsMod, db } = this.handles;
		this.pinning.add(id);
		let snap;
		try {
			await this.sourcebooksLoaded;
			snap = await fsMod.getDoc(fsMod.doc(db, 'heroes', id));
		} catch (err) {
			this.pinning.delete(id);
			throw err;
		}
		if (!this.pinning.delete(id) || !snap.exists()) {
			return false;
		}
		const data = snap.data() as HeroDoc;
		const view = { folder: folder, active: true };
		this.pinned.set(id, { owner: data.owner, ownerEmail: data.ownerEmail, ownerName: data.ownerName, folder: '', active: true, view: view });
		const hero = this.adopt(id, data);
		this.savePins({ ids: fsMod.arrayUnion(id), view: { [id]: view } });
		this.watchPinned(id);
		if (hero) {
			this.upgrade(hero);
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
		this.savePins({ ids: fsMod.arrayRemove(id), view: { [id]: fsMod.deleteField() } });
		if (hero) {
			this.app?.forgetHero(hero);
		}
	}

	private async getPins(): Promise<{ ids: string[], view: Record<string, PinView> }> {
		const { fsMod, db } = this.handles;
		const snap = await fsMod.getDoc(fsMod.doc(db, 'users', this.uid, 'state', 'pins'));
		const data = snap.exists() ? snap.data() : {};
		return { ids: data.ids ?? [], view: data.view ?? {} };
	}

	private savePinView(id: string, view: PinView) {
		this.savePins({ view: { [id]: view } });
	}

	// Merged into the stored pins: fields (and keys of view) left out stay as they are
	private savePins(change: Record<string, unknown>) {
		const { fsMod, db } = this.handles;
		fsMod.setDoc(fsMod.doc(db, 'users', this.uid, 'state', 'pins'), { ...change, updatedAt: fsMod.serverTimestamp() }, { merge: true })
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
		// A pinned hero is shown with the director's folder and active flag; it's stored with its owner's
		const stored = pin ? { ...withoutVersion(hero), folder: pin.folder, isActive: pin.active } : withoutVersion(hero);
		const writeID = Utils.guid();
		const data: HeroDoc = {
			owner: pin ? pin.owner : user.uid,
			ownerEmail: pin ? pin.ownerEmail : user.email,
			ownerName: pin ? pin.ownerName : user.name,
			name: hero.name,
			writeID: writeID,
			baseWriteID: this.heads.get(hero.id) ?? null,
			editedBy: user.uid,
			editedByName: user.name,
			tab: this.tabID,
			format: BLOB_FORMAT,
			data: fsMod.Bytes.fromUint8Array(BlobCodec.encode(stored)),
			updatedAt: fsMod.serverTimestamp()
		};
		this.heads.set(hero.id, writeID);
		this.pending.set(hero.id, (this.pending.get(hero.id) ?? 0) + 1);
		// merge keeps fields this code doesn't own
		fsMod.setDoc(fsMod.doc(db, 'heroes', hero.id), data, { merge: true })
			.then(() => this.settled(hero.id), err => {
				if ((err as { code?: string }).code !== 'permission-denied' && this.heads.get(hero.id) === writeID) {
					// Not stored (and not because of a clash): the next save is based on what is stored
					if (data.baseWriteID) {
						this.heads.set(hero.id, data.baseWriteID);
					} else {
						this.heads.delete(hero.id);
					}
				}
				onRejected(err);
				this.settled(hero.id);
			});
		return writeID;
	}

	private upgrade(hero: Hero) {
		try {
			HeroUpdateLogic.updateHero(hero, this.sourcebooks);
		} catch (err) {
			console.error(`Error while updating hero [${hero.name} - ${hero.id}]`, err);
		}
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

	private onHeroRejected(hero: Hero, err: unknown, firstSave: boolean) {
		const code = (err as { code?: string }).code;
		if (code !== 'permission-denied') {
			TableNotices.saveFailed(hero.name, err);
			return;
		}
		if (this.deletedHere.has(hero.id)) {
			// Deleted in this tab since: nothing to keep
			return;
		}
		if (!this.handles.auth.currentUser) {
			// Signed out (in another tab, say): not a clash, and a copy couldn't be saved either
			TableNotices.saveFailed(hero.name, new Error('You were signed out. Sign in again, then make the change again.'));
			return;
		}
		// Another device or person saved first (or deleted the hero), or, for a first save, someone else's
		// hero already has this ID. Keep this tab's version as a new hero.
		this.saveConflictCopy(hero, firstSave ? 'id-taken' : 'clash');
	}

	/**
	 * Saves the hero as a new copy. Saves refused one after another (taps on a sheet that's behind, say) go
	 * into the same copy, keyed by `series`; a copy that has been changed since is never written over.
	 */
	private saveConflictCopy(hero: Hero, reason: 'clash' | 'id-taken' | 'deleted' = 'clash', series = hero.id) {
		const known = this.conflictCopies.get(series);
		let copy = known && this.heads.get(known.copy.id) === known.writeID ? known.copy : null;
		if (!copy) {
			const name = reason === 'id-taken' ? `${hero.name} (copy)` : `${hero.name} (conflict copy)`;
			copy = { ...Utils.copy(hero), id: Utils.guid(), name: name };
			if (reason === 'clash') {
				TableNotices.conflictCopySaved(hero.name, copy.name, hero.id);
			} else if (reason === 'id-taken') {
				TableNotices.heroFileAlreadyAtTable(hero.name, copy.name, hero.id);
			}
		}
		// The copy is this user's own hero, in the folder the original is shown in
		const version: Hero = { ...withoutVersion(hero), id: copy.id, name: copy.name };
		const name = copy.name;
		// Later refusals carry later edits, so the copy always ends up with this tab's latest version
		const writeID = this.writeHero(version, e => TableNotices.saveFailed(name, e));
		this.conflictCopies.set(series, { copy: copy, writeID: writeID });
		this.lineages.set(copy.id, new Set([ writeID ]));
		const shown: VersionedHero = { ...version, tableVersion: writeID };
		this.latest.set(copy.id, shown);
		this.app?.showStoredHero(shown);
		if (reason === 'id-taken') {
			// The imported hero was never stored (the ID is someone else's hero): only the copy remains
			const original = this.latest.get(hero.id);
			this.forget(hero.id);
			this.deletedHere.add(hero.id);
			if (original) {
				this.app?.forgetHero(original);
			}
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
				pin.active = hero.isActive;
				hero.folder = pin.view.folder;
				hero.isActive = pin.view.active;
			}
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
					TableNotices.pinnedHeroDeleted(hero.name, id);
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
				TableNotices.changedElsewhere(hero.name, id);
			}
			return;
		}

		const hero = this.adopt(id, doc);
		if (!hero) {
			return;
		}
		if (!app) {
			// Without the app hook, the player has to reload; saves until then become conflict copies
			TableNotices.changedElsewhere(hero.name, id);
			return;
		}
		this.upgrade(hero);
		app.showStoredHero(hero);
		// Tell players when someone else (the director) changed their hero
		const user = this.user ?? TableAuth.currentUser;
		if (doc.owner === user.uid && doc.editedBy && doc.editedBy !== user.uid) {
			TableNotices.changedBy(hero.name, doc.editedByName || 'someone else', id);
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
		snap.docs.forEach(d => this.storedVersions.set(d.ref.path, d.data().writeID ?? null));
		return snap.docs
			.map(d => this.readBlob<Sourcebook>(d.data()))
			.filter(sb => !!sb);
	}

	async getSourcebook(id: string): Promise<Sourcebook | null> {
		const data = await this.readVersioned([ 'sourcebooks', id ]);
		return data ? this.readBlob<Sourcebook>(data) : null;
	}

	async putSourcebook(sourcebook: Sourcebook): Promise<Sourcebook> {
		this.writeVersioned([ 'sourcebooks', sourcebook.id ], this.blobFields(sourcebook), sourcebook.name || 'A homebrew sourcebook');
		return sourcebook;
	}

	async deleteSourcebook(id: string): Promise<void> {
		const { fsMod, db } = this.handles;
		const ref = fsMod.doc(db, 'users', this.uid, 'sourcebooks', id);
		this.storedVersions.delete(ref.path);
		fsMod.deleteDoc(ref).catch(err => TableNotices.saveFailed('the deletion', err));
	}

	// #endregion

	// #region Session

	async getSession(): Promise<Session | null> {
		const data = await this.readVersioned([ 'state', 'session' ]);
		return data ? this.readBlob<Session>(data) : null;
	}

	async putSession(session: Session): Promise<Session> {
		this.writeVersioned([ 'state', 'session' ], this.blobFields(session), 'Your session');
		return session;
	}

	// #endregion

	// #region Hidden sourcebook IDs

	async getHiddenSourcebookIDs(): Promise<string[] | null> {
		const data = await this.readVersioned([ 'state', 'hidden-sourcebooks' ]);
		return data ? (data.ids as string[]) : null;
	}

	async putHiddenSourcebookIDs(ids: string[]): Promise<string[]> {
		this.writeVersioned([ 'state', 'hidden-sourcebooks' ], { ids: ids }, 'Your sourcebook settings');
		return ids;
	}

	// #endregion

	/*
	 * Session, homebrew and settings are saved whole, like heroes, and get the same check: each save names the
	 * version it replaces, and the rules refuse it if that's no longer the stored one (changed on another
	 * device since). Unlike heroes there's no conflict copy: the player is told to reload.
	 */

	private async readVersioned(path: string[]): Promise<import('firebase/firestore').DocumentData | null> {
		const { fsMod, db } = this.handles;
		const snap = await fsMod.getDoc(fsMod.doc(db, 'users', this.uid, ...path));
		this.storedVersions.set(snap.ref.path, snap.exists() ? snap.data().writeID ?? null : null);
		return snap.exists() ? snap.data() : null;
	}

	private writeVersioned(path: string[], fields: Record<string, unknown>, what: string) {
		const { fsMod, db } = this.handles;
		const ref = fsMod.doc(db, 'users', this.uid, ...path);
		const base = this.storedVersions.get(ref.path) ?? null;
		const writeID = Utils.guid();
		this.storedVersions.set(ref.path, writeID);
		fsMod.setDoc(ref, { ...fields, writeID: writeID, baseWriteID: base, updatedAt: fsMod.serverTimestamp() })
			.catch(err => {
				if ((err as { code?: string }).code === 'permission-denied' && this.handles.auth.currentUser) {
					TableNotices.changedElsewhere(what, ref.path);
					return;
				}
				if (this.storedVersions.get(ref.path) === writeID) {
					// Not stored: the next save replaces what is
					this.storedVersions.set(ref.path, base);
				}
				TableNotices.saveFailed(what.charAt(0).toLowerCase() + what.slice(1), err);
			});
	}

	private blobFields(value: unknown) {
		const { fsMod } = this.handles;
		return {
			format: BLOB_FORMAT,
			data: fsMod.Bytes.fromUint8Array(BlobCodec.encode(value))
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
