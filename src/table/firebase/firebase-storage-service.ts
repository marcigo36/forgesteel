import { BLOB_FORMAT, BlobCodec } from '@/table/firebase/blob-codec';
import { FirebaseHandles, getFirebase } from '@/table/firebase/firebase';
import { TableAuth, TableUser } from '@/table/table-auth';
import { Hero } from '@/models/hero';
import { Session } from '@/models/session';
import { Sourcebook } from '@/models/sourcebook';
import { StorageService } from '@/services/storage/storage-service';
import { TableNotices } from '@/table/table-notices';
import { Utils } from '@/utils/utils';

/*
 * Firestore layout
 *
 *   members/{email}                          { role }                   - the allowlist, edited in the console
 *   heroes/{heroID}                          { owner, writeID, data, ... } - top level, so they can be shared later
 *   users/{uid}                              { email, name, lastSeen }
 *   users/{uid}/sourcebooks/{sourcebookID}   { data }
 *   users/{uid}/state/session                { data }
 *   users/{uid}/state/hidden-sourcebooks     { ids }
 *
 * Heroes are the data that gets edited on several devices, so their saves form a chain: every save gets a
 * new random writeID, and names the writeID of the version it was based on (baseWriteID). The security
 * rules accept a save only if its baseWriteID is the stored writeID, so a tab working from an out-of-date
 * copy can never overwrite a newer edit; that also holds for a whole series of edits queued while offline,
 * because none of them can link onto a version they never saw. When the server refuses a save, the
 * refused version is kept as a separate "conflict copy" hero, so nothing is lost silently.
 */

interface HeroDoc {
	owner: string;
	ownerEmail: string;
	ownerName: string;
	name: string;
	writeID: string;
	baseWriteID: string | null;
	tab: string;
	format: string;
	data: import('firebase/firestore').Bytes;
	updatedAt: unknown;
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

	// Identifies this tab's own writes when they come back through the listener
	private readonly tabID = Utils.guid();
	// The latest writeID of each hero this tab has loaded or written: the base of its next save
	private readonly lastWriteIDs = new Map<string, string>();
	// Heroes another device has changed since this tab loaded them
	private readonly stale = new Set<string>();
	// For each hero whose save was refused: the conflict copy that holds this tab's version
	private readonly conflictCopies = new Map<string, Hero>();
	private watching = false;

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
		const q = fsMod.query(fsMod.collection(db, 'heroes'), fsMod.where('owner', '==', this.uid));
		const snap = await fsMod.getDocs(q);
		const heroes = snap.docs
			.map(d => this.readHeroDoc(d.id, d.data() as HeroDoc))
			.filter(h => !!h);
		this.watchHeroes();
		return heroes;
	}

	async getHero(id: string): Promise<Hero | null> {
		const { fsMod, db } = this.handles;
		const snap = await fsMod.getDoc(fsMod.doc(db, 'heroes', id));
		if (!snap.exists()) {
			return null;
		}
		return this.readHeroDoc(id, snap.data() as HeroDoc);
	}

	async putHero(hero: Hero): Promise<Hero> {
		// A hero whose save was already refused keeps saving into its conflict copy
		const copy = this.conflictCopies.get(hero.id);
		if (copy) {
			this.writeHero({ ...Utils.copy(hero), id: copy.id, name: copy.name }, e => TableNotices.saveFailed(copy.name, e));
			return hero;
		}

		if (this.stale.has(hero.id)) {
			TableNotices.changedElsewhere(hero.name);
			throw new Error(`${hero.name} was changed on another device. Reload to get the latest version; this change was not saved.`);
		}

		this.writeHero(hero, err => this.onHeroRejected(hero, err));
		return hero;
	}

	async deleteHero(id: string): Promise<void> {
		const { fsMod, db } = this.handles;
		this.lastWriteIDs.delete(id);
		this.stale.delete(id);
		this.conflictCopies.delete(id);
		// Not awaited, so deleting works offline; the delete is sent when the connection comes back
		fsMod.deleteDoc(fsMod.doc(db, 'heroes', id))
			.catch(err => TableNotices.saveFailed('the deletion', err));
	}

	/**
	 * Writes the hero without waiting for the server: Firestore applies it to the local cache at once and
	 * sends it when it can. Waiting would freeze the app whenever the connection drops.
	 */
	private writeHero(hero: Hero, onRejected: (err: unknown) => void) {
		const { fsMod, db } = this.handles;
		const user = this.user ?? TableAuth.currentUser;
		const writeID = Utils.guid();
		const data: HeroDoc = {
			owner: user.uid,
			ownerEmail: user.email,
			ownerName: user.name,
			name: hero.name,
			writeID: writeID,
			baseWriteID: this.lastWriteIDs.get(hero.id) ?? null,
			tab: this.tabID,
			format: BLOB_FORMAT,
			data: fsMod.Bytes.fromUint8Array(BlobCodec.encode(hero)),
			updatedAt: fsMod.serverTimestamp()
		};
		this.lastWriteIDs.set(hero.id, writeID);
		// merge keeps fields this code doesn't own, such as the sharing settings to come
		fsMod.setDoc(fsMod.doc(db, 'heroes', hero.id), data, { merge: true })
			.catch(onRejected);
	}

	private onHeroRejected(hero: Hero, err: unknown) {
		const code = (err as { code?: string }).code;
		if (code !== 'permission-denied') {
			TableNotices.saveFailed(hero.name, err);
			return;
		}

		// Another device saved first (or deleted the hero). Keep this tab's version as a new hero.
		this.stale.add(hero.id);
		let copy = this.conflictCopies.get(hero.id);
		if (!copy) {
			copy = { ...Utils.copy(hero), id: Utils.guid(), name: `${hero.name} (conflict copy)` };
			this.conflictCopies.set(hero.id, copy);
			TableNotices.conflictCopySaved(hero.name, copy.name);
		}
		// Later refusals carry later edits, so the copy always ends up with this tab's latest version
		this.writeHero({ ...Utils.copy(hero), id: copy.id, name: copy.name }, e => TableNotices.saveFailed(copy.name, e));
	}

	private readHeroDoc(id: string, doc: HeroDoc): Hero | null {
		try {
			const hero = BlobCodec.decode<Hero>(doc.data.toUint8Array());
			hero.id = id;
			this.lastWriteIDs.set(id, doc.writeID);
			return hero;
		} catch (err) {
			console.error(`Could not read hero ${id}`, err);
			return null;
		}
	}

	/**
	 * Listens for changes made to this player's heroes by other devices and tabs, so the player hears
	 * about them straight away rather than when a save is refused.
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
			if (first) {
				first = false;
				return;
			}
			snap.docChanges().forEach(change => {
				if (change.doc.metadata.hasPendingWrites) {
					return;
				}
				const id = change.doc.id;
				const doc = change.doc.data() as HeroDoc;
				const known = this.lastWriteIDs.get(id);
				// Unknown heroes are new elsewhere, or deleted by this tab
				if (known === undefined) {
					return;
				}
				const changed = (change.type === 'modified' && doc.tab !== this.tabID && doc.writeID !== known)
					|| (change.type === 'removed');
				if (changed && !this.stale.has(id)) {
					this.stale.add(id);
					TableNotices.changedElsewhere(doc.name);
				}
			});
		}, err => console.warn('Stopped listening for hero changes', err));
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
