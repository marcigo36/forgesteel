import { Hero } from '@/models/hero';

/**
 * Hero saves that may still be waiting for the server, noted in this browser per user.
 *
 * Firestore keeps unsent saves across a reload, and sends them when the connection comes back. But if one
 * of them is then refused (because the hero was changed elsewhere in the meantime), only the page that
 * made the save would have heard about it, and that page is gone. This list is how a later page finds
 * those saves: it checks each against the server, and keeps any refused one as a conflict copy.
 *
 * Each open tab holds a Web Lock while it lives, so a later page can tell which tab's saves were left
 * behind (the tab's lock is gone) and which belong to a tab that is still open and will handle them itself.
 */
export interface UnsentSave {
	tab: string;
	writeID: string;
	// The version the save was based on (null: the save creates the hero)
	baseWriteID: string | null;
	hero: Hero;
}

const lockName = (tabID: string) => `forgesteel-table-tab-${tabID}`;

const available = () => typeof localStorage !== 'undefined' && typeof navigator !== 'undefined' && !!navigator.locks;

export class HeroOutbox {
	private static readonly lockedTabs = new Set<string>();
	private readonly key: string;
	private readonly tabID: string;

	constructor(uid: string, tabID: string) {
		this.key = `forgesteel-table-unsent-${uid}`;
		this.tabID = tabID;
		if (available() && !HeroOutbox.lockedTabs.has(tabID)) {
			HeroOutbox.lockedTabs.add(tabID);
			// Held until the tab closes
			navigator.locks.request(lockName(tabID), () => new Promise<void>(() => {}));
		}
	}

	/**
	 * Forgets this user's unsent saves in this browser (on sign-out: the next person mustn't find them).
	 */
	static clear(uid: string) {
		if (typeof localStorage !== 'undefined') {
			localStorage.removeItem(`forgesteel-table-unsent-${uid}`);
		}
	}

	add(id: string, save: Omit<UnsentSave, 'tab'>) {
		if (!available()) {
			return;
		}
		const all = this.read();
		all[id] = { ...save, tab: this.tabID };
		this.write(all);
	}

	/**
	 * The server has answered this save (either way), or a later page has dealt with it.
	 */
	remove(id: string, writeID: string) {
		if (!available()) {
			return;
		}
		const all = this.read();
		if (all[id]?.writeID === writeID) {
			delete all[id];
			this.write(all);
		}
	}

	/**
	 * Saves made by tabs that have closed since, with no answer from the server.
	 */
	async leftBehind(): Promise<[ string, UnsentSave ][]> {
		if (!available()) {
			return [];
		}
		const all = Object.entries(this.read()).filter(([ , save ]) => save.tab !== this.tabID);
		if (all.length === 0) {
			return [];
		}
		const held = new Set(((await navigator.locks.query()).held ?? []).map(lock => lock.name));
		return all.filter(([ , save ]) => !held.has(lockName(save.tab)));
	}

	private read(): Record<string, UnsentSave> {
		try {
			return JSON.parse(localStorage.getItem(this.key) ?? '{}') as Record<string, UnsentSave>;
		} catch {
			return {};
		}
	}

	private write(all: Record<string, UnsentSave>) {
		try {
			localStorage.setItem(this.key, JSON.stringify(all));
		} catch (err) {
			console.warn('Could not note an unsent save', err);
		}
	}
}
