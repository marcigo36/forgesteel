// FORK: browser test of the table build. Two people (a player on a phone, a director), each in their own
// browser, use the real app in table mode against the Firebase emulators: sign-in, saving, pinning,
// live updates both ways, unpinning. Screenshots go to the folder given as the first argument.
// Needs Java 21 (for the emulators) and Chrome. Run from the repository root:
//   npx firebase-tools emulators:exec --only firestore,auth --project demo-table "node scripts/fork/browser-test.mjs /tmp/shots"
import { mkdirSync } from 'node:fs';
import { chromium } from 'playwright';
import { createServer } from 'vite';

const out = process.argv[2] || 'browser-test-shots';
mkdirSync(out, { recursive: true });
const results = [];
const check = (name, ok, detail = '') => { results.push(ok); console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ' - ' + detail : ''}`); };
const errors = [];

Object.assign(process.env, {
	VITE_FIREBASE_API_KEY: 'demo-key',
	VITE_FIREBASE_PROJECT_ID: 'demo-table',
	VITE_FIREBASE_APP_ID: 'demo-app',
	VITE_FIREBASE_EMULATORS: 'true'
});

const admin = (path, body) => fetch(`http://127.0.0.1:8080/v1/projects/demo-table/databases/(default)/documents/${path}`, {
	method: 'PATCH', headers: { 'Authorization': 'Bearer owner', 'Content-Type': 'application/json' }, body: JSON.stringify(body)
});
await admin('members/alice%40gmail.com', { fields: { role: { stringValue: 'player' } } });
await admin('members/dm%40gmail.com', { fields: { role: { stringValue: 'director' } } });

const server = await createServer({ root: process.cwd(), server: { port: 5188, strictPort: true }, logLevel: 'error' });
await server.listen();
const base = 'http://localhost:5188/';
const browser = await chromium.launch({ channel: process.env.PLAYWRIGHT_CHANNEL ?? 'chrome' });

const listen = (page, name) => {
	page.on('pageerror', e => errors.push(`${name}: ${e.message}`));
	page.on('console', m => {
		// Firestore logs a save the rules refused; the import step below expects exactly that
		if (m.type() === 'error' && !(expectRefusal && /PERMISSION_DENIED|permission/i.test(m.text()))) {
			errors.push(`${name}: ${m.text().slice(0, 200)}`);
		}
	});
};
let expectRefusal = false;

const openAs = async (email, name, viewport) => {
	const context = await browser.newContext({ viewport, deviceScaleFactor: 2, isMobile: viewport.width < 1000, hasTouch: viewport.width < 1000 });
	const page = await context.newPage();
	listen(page, name);
	await page.goto(base, { waitUntil: 'load' });
	const popupPromise = page.waitForEvent('popup');
	await page.getByRole('button', { name: /Google/ }).click();
	const popup = await popupPromise;
	await popup.waitForLoadState();
	await popup.getByText('Add new account').click();
	await popup.locator('#email-input').fill(email);
	await popup.locator('#display-name-input').fill(name);
	await popup.getByText(/Sign in with Google/).click();
	await page.waitForSelector('.app-footer, .app-header, .phone-hero-page, .hero-list-page', { timeout: 30000 });
	await page.waitForTimeout(1500);
	return page;
};

const shot = async (page, n) => { await page.waitForTimeout(300); await page.screenshot({ path: `${out}/${n}.png` }); };
const staminaText = page => page.locator('.phone-vital.stamina .phone-vital-value').innerText();
// An AI assistant's call through the Tabwire tools, run in the page as the relay would run it
const ai = (page, name, args) => page.evaluate(async ([ name, args ]) => {
	const { tabwire } = await import('/src/fork/ai/table-ai.tsx');
	const result = await tabwire.callTool(name, args, { asAgent: true, client: { id: 'https://claude.ai', name: 'Claude' } });
	const text = (result.content ?? []).map(c => c.text ?? '').join('\n');
	let json = null;
	try { json = JSON.parse(text); } catch { /* not JSON */ }
	return { error: !!result.isError, text, json };
}, [ name, args ]);
const waitForChange = async (page, before) => {
	let after = before;
	for (let n = 0; n < 40 && after === before; n++) { await page.waitForTimeout(250); after = await staminaText(page); }
	return after;
};

try {
	// Alice, a player, on her phone
	const alice = await openAs('alice@gmail.com', 'Alice', { width: 375, height: 667 });
	await shot(alice, 'e-01-alice-signed-in');

	// Alice makes a hero (through the app's own DataManager, as importing one would)
	const [ heroID, heroFile ] = await alice.evaluate(async () => {
		const { DataManager } = await import('/src/contexts/data-context.tsx');
		const { PregenData } = await import('/src/data/pregen-data.ts');
		const { PregenLogic } = await import('/src/logic/pregen-logic.ts');
		const { SourcebookData } = await import('/src/data/sourcebook-data.ts');
		const { SourcebookLogic } = await import('/src/logic/sourcebook-logic.ts');
		const { FactoryLogic } = await import('/src/logic/factory-logic.ts');
		const sourcebooks = SourcebookLogic.getSourcebooks(await SourcebookData.loadAll());
		const hero = PregenLogic.pregenToHero(PregenData.getPregens().find(p => p.name === 'Lliarion'), sourcebooks, FactoryLogic.createOptions());
		hero.folder = 'Our Party';
		await DataManager.current.saveHero(hero);
		return [ hero.id, JSON.stringify(hero) ];
	});
	await alice.goto(`${base}#/hero/view/${heroID}`);
	const opened = await alice.waitForSelector('.phone-hero-page', { timeout: 20000 }).then(() => true, () => false);
	check('Alice\'s hero saves and opens (the table build no longer crashes on save)', opened);
	await shot(alice, 'e-02-alice-hero');
	// A player's hero with nothing kept yet: the window says so (a player can't read a catalog that isn't there
	// unless the rules allow asking for it)
	await alice.getByRole('button', { name: 'Menu' }).click(); await alice.waitForTimeout(500);
	await alice.locator('.phone-menu').getByRole('button', { name: 'Restore' }).click(); await alice.waitForTimeout(1500);
	await shot(alice, 'e-02b-alice-restore-empty');
	check('a player\'s hero with nothing kept yet says so', await alice.getByText(/Nothing kept yet/).count() === 1 && await alice.getByText(/Couldn't load/).count() === 0);
	await alice.keyboard.press('Escape'); await alice.waitForTimeout(500);

	// Alice's AI assistant reads her hero and changes it
	const list = await ai(alice, 'read', { path: '/heroes' });
	const version = list.json?.find(h => h.id === heroID)?.version;
	check('the AI lists Alice\'s hero with its version', !!version, list.text.slice(0, 120));
	const overview = await ai(alice, 'read', { path: `/heroes/${heroID}` });
	check('the AI reads the hero\'s computed sheet', overview.json?.sheet?.stamina > 0 && overview.text.length < 90000, `${overview.text.length} chars`);
	const aiBefore = await staminaText(alice);
	const saved = await ai(alice, 'save_hero_changes', { id: heroID, version, changes: [ { op: 'replace', path: '/state/staminaDamage', value: 4 } ] });
	check('the AI saves a change', !saved.error && saved.json?.saved === true, saved.text.slice(0, 160));
	const aiAfter = await waitForChange(alice, aiBefore);
	check('the sheet shows the AI\'s change, with a note', aiAfter !== aiBefore && await alice.getByText('Claude changed Lliarion').count() > 0, `${aiBefore.replace(/\n/g, '')} -> ${aiAfter.replace(/\n/g, '')}`);
	const stale = await ai(alice, 'save_hero_changes', { id: heroID, version, changes: [ { op: 'replace', path: '/state/staminaDamage', value: 0 } ] });
	check('a save from an out-of-date version is refused', stale.error && /has changed/.test(stale.text), stale.text.slice(0, 120));
	await alice.goto(`${base}#/hero/edit/${heroID}`); await alice.waitForTimeout(1500);
	const blocked = await ai(alice, 'save_hero_changes', { id: heroID, version: saved.json?.version, changes: [ { op: 'replace', path: '/state/staminaDamage', value: 0 } ] });
	check('the AI can\'t save while the hero editor is open', blocked.error && /editor open/.test(blocked.text), blocked.text.slice(0, 120));
	await alice.goto(`${base}#/hero/view/${heroID}`); await alice.waitForSelector('.phone-hero-page', { timeout: 20000 });
	// A hero window keeps its own copy of the hero, so the AI waits while one is open
	await alice.locator('.phone-vital.stamina').click(); await alice.waitForTimeout(600);
	const windowBlocked = await ai(alice, 'save_hero_changes', { id: heroID, version: saved.json?.version, changes: [ { op: 'replace', path: '/state/staminaDamage', value: 0 } ] });
	check('the AI can\'t save while a hero window is open', windowBlocked.error && /window open/.test(windowBlocked.text), windowBlocked.text.slice(0, 120));
	await alice.getByRole('button', { name: 'Close' }).last().click(); await alice.waitForTimeout(600);
	const afterWindow = await ai(alice, 'check_hero_changes', { id: heroID, version: saved.json?.version, changes: [] });
	check('the hero is as the AI left it, and checks work with the window closed', !afterWindow.error && afterWindow.json?.sheet, afterWindow.text.slice(0, 120));
	// Two saves sent at once from the same version: the second must not silently overwrite the first
	const both = await alice.evaluate(async ([ id, version ]) => {
		const { tabwire } = await import('/src/fork/ai/table-ai.tsx');
		const call = value => tabwire.callTool('save_hero_changes', { id, version, changes: [ { op: 'replace', path: '/state/staminaDamage', value } ] }, { asAgent: true, client: { id: 'https://claude.ai', name: 'Claude' } });
		const results = await Promise.all([ call(1), call(2) ]);
		return results.map(r => ({ error: !!r.isError, text: (r.content ?? []).map(c => c.text).join('') }));
	}, [ heroID, saved.json?.version ]);
	check('of two saves sent at once from one version, the second is refused', !both[0].error && both[1].error && /has changed/.test(both[1].text), both.map(b => b.text.slice(0, 60)).join(' | '));

	// The DM, a director, on a laptop
	const dm = await openAs('dm@gmail.com', 'Dana DM', { width: 1280, height: 800 });
	await dm.goto(`${base}#/hero`); await dm.waitForSelector('.app-footer', { timeout: 20000 });
	await dm.getByRole('button', { name: /Add/ }).first().click(); await dm.waitForTimeout(600);
	await dm.getByRole('button', { name: 'Pin a Hero from the Table' }).click(); await dm.waitForTimeout(1500);
	await shot(dm, 'e-03-dm-pin-window');
	const sw = dm.getByRole('switch', { name: /Lliarion/ });
	check('the DM sees Alice\'s hero in the pin window, under her name', await sw.count() === 1 && await dm.locator('.table-pin-list').getByText('Alice', { exact: true }).count() === 1);
	check('the pin window shows the hero\'s class and level', await dm.locator('.table-pin-description', { hasText: /Level 1 .*Troubadour/ }).count() === 1);
	await sw.click(); await dm.waitForTimeout(1200);
	// (on a wide screen upstream's windows close from outside, or with Escape)
	await dm.keyboard.press('Escape'); await dm.waitForTimeout(800);
	check('the pin window closes', await dm.locator('.table-pin-list').isVisible().then(v => !v, () => true));
	check('the Add menu closes behind the pin window', await dm.locator('.ant-popover:not(.ant-popover-hidden)').count() === 0);
	await shot(dm, 'e-04-dm-hero-list');
	const card = dm.locator('.hero-overview-panel', { hasText: 'LLIARION' });
	check('the pinned hero joins the DM\'s list without a reload, tagged with its player', await card.count() === 1 && await card.locator('.ant-tag', { hasText: 'Alice' }).count() === 1);
	check('the pinned hero isn\'t in Alice\'s folder on the DM\'s side', await dm.getByText('Our Party').count() === 0);

	// The DM opens it and takes 5 stamina off, using the phone sheet in a phone-sized window
	await dm.setViewportSize({ width: 375, height: 667 });
	await dm.goto(`${base}#/hero/view/${heroID}`); await dm.waitForTimeout(1500);
	check('the DM\'s phone sheet names the owner', (await dm.locator('.phone-hero-description').innerText()).startsWith('Alice'));
	const before = await staminaText(alice);
	await dm.locator('.phone-vital.stamina').click(); await dm.waitForTimeout(600);
	await dm.locator('input.ant-input-number-input').first().fill('5');
	await dm.getByRole('button', { name: 'Take Damage' }).click(); await dm.waitForTimeout(300);
	await dm.getByRole('button', { name: 'Close' }).last().click(); await dm.waitForTimeout(500);
	await shot(dm, 'e-05-dm-after-damage');

	// Alice sees it without reloading
	let after = before;
	for (let n = 0; n < 40 && after === before; n++) { await alice.waitForTimeout(250); after = await staminaText(alice); }
	check('Alice sees the DM\'s change at once', after !== before, `${before.replace(/\n/g, '')} -> ${after.replace(/\n/g, '')}`);
	check('Alice is told who changed it', await alice.getByText('Dana DM changed Lliarion').count() > 0);
	const note = await alice.locator('.ant-message-notice').boundingBox();
	const tile = await alice.locator('.phone-vital.stamina').boundingBox();
	check('the note doesn\'t cover the stamina tile', !!note && !!tile && note.y + note.height <= tile.y, `note ends ${Math.round(note?.y + note?.height)}, tile starts ${Math.round(tile?.y)}`);
	await shot(alice, 'e-06-alice-sees-dm-change');

	// Alice heals herself; the DM sees it
	const dmBefore = await staminaText(dm);
	await alice.locator('.phone-vital.stamina').click(); await alice.waitForTimeout(600);
	await alice.locator('input.ant-input-number-input').first().fill('3');
	await alice.getByRole('button', { name: 'Regain Stamina' }).click(); await alice.waitForTimeout(300);
	await alice.getByRole('button', { name: 'Close' }).last().click();
	let dmAfter = dmBefore;
	for (let n = 0; n < 40 && dmAfter === dmBefore; n++) { await dm.waitForTimeout(250); dmAfter = await staminaText(dm); }
	check('the DM sees Alice\'s change at once', dmAfter !== dmBefore, `${dmBefore.replace(/\n/g, '')} -> ${dmAfter.replace(/\n/g, '')}`);
	await shot(dm, 'e-07-dm-sees-alice-change');

	// The DM's AI assistant changes the pinned hero, and Alice sees it
	const pinned = await ai(dm, 'read', { path: `/heroes/${heroID}` });
	check('the DM\'s AI sees the pinned hero and its player', pinned.json?.pinnedFrom === 'Alice', pinned.text.slice(0, 120));
	const aliceBeforeAi = await staminaText(alice);
	const dmSaved = await ai(dm, 'save_hero_changes', { id: heroID, version: pinned.json?.version, changes: [ { op: 'replace', path: '/state/staminaDamage', value: 7 } ] });
	check('the DM\'s AI saves a change to the pinned hero', !dmSaved.error, dmSaved.text.slice(0, 160));
	const aliceAfterAi = await waitForChange(alice, aliceBeforeAi);
	check('Alice sees the DM\'s AI change at once', aliceAfterAi !== aliceBeforeAi, `${aliceBeforeAi.replace(/\n/g, '')} -> ${aliceAfterAi.replace(/\n/g, '')}`);

	// The DM unpins it from the phone menu
	await dm.locator('.phone-top-bar button[aria-label="Menu"]').click(); await dm.waitForTimeout(600);
	await shot(dm, 'e-08-dm-menu-unpin');
	await dm.locator('.phone-menu button', { hasText: 'Unpin' }).click(); await dm.waitForTimeout(1200);
	await dm.goto(`${base}#/hero`); await dm.waitForTimeout(1200);
	check('Unpin takes it off the DM\'s list', await dm.locator('.hero-overview-panel', { hasText: 'LLIARION' }).count() === 0);
	await alice.reload({ waitUntil: 'load' });
	check('Unpin leaves Alice\'s hero alone', await alice.waitForSelector('.phone-hero-page', { timeout: 20000 }).then(() => true, () => false));

	// Alice can't pin (players don't)
	await alice.goto(`${base}#/hero`); await alice.waitForSelector('.app-footer', { timeout: 20000 });
	await alice.locator('.hero-list-page .app-header button:has(.anticon-plus)').first().click(); await alice.waitForTimeout(600);
	check('players don\'t get the pin button', await alice.getByRole('button', { name: 'Pin a Hero from the Table' }).count() === 0);
	await shot(alice, 'e-09-alice-add-menu');
	// The DM imports Alice's hero file (same hero ID as Alice's hero): it's kept as the DM's own copy
	await dm.setViewportSize({ width: 1280, height: 800 });
	await dm.goto(`${base}#/hero`); await dm.waitForSelector('.app-footer', { timeout: 20000 });
	await dm.getByRole('button', { name: /Add/ }).first().click(); await dm.waitForTimeout(600);
	expectRefusal = true;
	await dm.locator('input[type=file]').setInputFiles({ name: 'Lliarion.ds-hero', mimeType: 'application/json', buffer: Buffer.from(heroFile) });
	const told = await dm.getByText('Lliarion is already at the table').waitFor({ timeout: 20000 }).then(() => true, () => false);
	check('importing a hero file someone else imported too says so', told);
	await shot(dm, 'e-10-dm-imported-copy');
	expectRefusal = false;
	await dm.goto(`${base}#/hero`); await dm.waitForSelector('.app-footer', { timeout: 20000 });
	check('and keeps the DM\'s version as "Lliarion (copy)"', await dm.getByText('Lliarion (copy)').count() > 0);
	await alice.goto(`${base}#/hero/view/${heroID}`);
	const aliceStill = await alice.waitForSelector('.phone-hero-page', { timeout: 20000 }).then(() => true, () => false);
	check('Alice\'s hero is untouched', aliceStill && (await alice.locator('.phone-hero-name').innerText()).toLowerCase() === 'lliarion');

	// Kept versions: the hero was changed today (by the AIs and the DM), so its version from before is kept
	const stored = () => alice.evaluate(async id => {
		const { FirebaseStorageService } = await import('/src/fork/firebase/firebase-storage-service.ts');
		const s = FirebaseStorageService.instance();
		return (await s.getHeroHistory(id))?.entries ?? [];
	}, heroID);
	const stateNow = async () => (await ai(alice, 'read', { path: `/heroes/${heroID}/state` })).text;
	await alice.getByRole('button', { name: 'Menu' }).click(); await alice.waitForTimeout(500);
	await alice.locator('.phone-menu').getByRole('button', { name: 'Restore' }).click(); await alice.waitForTimeout(1500);
	await shot(alice, 'e-11-alice-restore-window');
	const rows = alice.locator('.table-history-row');
	check('the phone menu\'s Restore lists the kept versions', await rows.count() >= 1 && await rows.first().getByText(/Before the changes of/).count() === 1, `${await rows.count()} rows`);
	const entriesBefore = (await stored()).length;
	await rows.first().getByRole('button', { name: 'Restore' }).click(); await alice.waitForTimeout(400);
	await shot(alice, 'e-12-alice-restore-confirm');
	await alice.locator('.ant-popconfirm').getByRole('button', { name: 'Restore' }).click();
	const restoredNote = await alice.getByText(/is back as it was/).waitFor({ timeout: 15000 }).then(() => true, () => false);
	await shot(alice, 'e-12b-after-restore');
	check('restoring says so and closes the window', restoredNote && await alice.locator('.table-history-list').isVisible().then(v => !v, () => true));
	await alice.waitForTimeout(1500);
	const afterEntries = await stored();
	check('the version it replaced is kept first, so the restore can be undone', afterEntries.length === entriesBefore + 1 && afterEntries.some(e => e.kind === 'restore'), afterEntries.map(e => e.id).join(', '));
	await dm.goto(`${base}#/hero`); await dm.waitForSelector('.app-footer', { timeout: 20000 });

	// The desktop bar: Restore sits between Copy and Export
	const copyID = (await ai(dm, 'read', { path: '/heroes' })).json?.find(h => h.name === 'Lliarion (copy)')?.id ?? null;
	if (copyID) {
		await dm.goto(`${base}#/hero/view/${copyID}`); await dm.waitForTimeout(2000);
		const labels = (await dm.locator('.hero-view-page .app-header button').allInnerTexts()).map(t => t.trim()).filter(Boolean);
		const at = n => labels.indexOf(n);
		check('on desktop, Restore sits between Copy and Export', at('Copy') >= 0 && at('Restore') === at('Copy') + 1 && at('Export') === at('Restore') + 1, labels.join(' | '));
		// (The import step's notice may still be up, over the bar)
		for (const close of await dm.locator('.ant-notification-notice-close').all()) {
			await close.click().catch(() => {});
		}
		await dm.waitForTimeout(500);
		await dm.locator('.hero-view-page .app-header').getByRole('button', { name: 'Restore' }).click({ timeout: 8000 }); await dm.waitForTimeout(1500);
		await shot(dm, 'e-13-dm-restore-empty');
		check('a hero with nothing kept yet says so', await dm.getByText(/Nothing kept yet/).count() === 1);
		await dm.keyboard.press('Escape'); await dm.waitForTimeout(500);
	} else {
		check('on desktop, Restore sits between Copy and Export', false, 'the DM\'s copy is missing');
	}

	// Alice deletes her hero, then brings it back from the Add menu
	const stateBefore = await stateNow();
	await alice.goto(`${base}#/hero/view/${heroID}`); await alice.waitForSelector('.phone-hero-page', { timeout: 20000 });
	await alice.getByRole('button', { name: 'Menu' }).click(); await alice.waitForTimeout(500);
	await alice.locator('.phone-menu').getByRole('button', { name: /Delete hero/ }).click(); await alice.waitForTimeout(400);
	await alice.locator('.ant-popover:not(.ant-popover-hidden), .ant-popconfirm').getByRole('button', { name: /Delete/ }).last().click(); await alice.waitForTimeout(1000);
	await alice.goto(`${base}#/hero`); await alice.waitForSelector('.app-footer', { timeout: 20000 }); await alice.waitForTimeout(1500);
	check('the deleted hero is gone from Alice\'s list', await alice.locator('.hero-overview-panel', { hasText: 'LLIARION' }).count() === 0);
	await alice.locator('.hero-list-page .app-header button:has(.anticon-plus)').first().click(); await alice.waitForTimeout(600);
	await alice.getByRole('button', { name: 'Restore a Deleted Hero' }).click(); await alice.waitForTimeout(1500);
	await shot(alice, 'e-14-alice-deleted-heroes');
	const deletedRow = alice.locator('.table-history-row', { hasText: 'Lliarion' });
	check('the Add menu lists the deleted hero', await deletedRow.count() === 1 && await deletedRow.getByText(/Deleted on/).count() === 1);
	await deletedRow.getByRole('button', { name: 'Restore' }).click();
	const back = await alice.getByText(/Lliarion is back/).waitFor({ timeout: 15000 }).then(() => true, () => false);
	await alice.waitForTimeout(1500);
	check('the Add menu closes behind the window', await alice.locator('.ant-popover:not(.ant-popover-hidden)').count() === 0);
	check('restoring it brings it back as it was when deleted', back && await stateNow() === stateBefore, (await stateNow()).slice(0, 80));
	await alice.goto(`${base}#/hero`); await alice.waitForSelector('.app-footer', { timeout: 20000 }); await alice.waitForTimeout(800);
	await alice.locator('.hero-list-page .app-header button:has(.anticon-plus)').first().click(); await alice.waitForTimeout(600);
	await alice.getByRole('button', { name: 'Restore a Deleted Hero' }).click(); await alice.waitForTimeout(1500);
	check('a restored hero is no longer listed as deleted', await alice.getByText(/no deleted heroes/).count() === 1);
} catch (e) {
	check('script step', false, e.message.split('\n')[0]);
}

check('no console or page errors', errors.length === 0, [ ...new Set(errors) ].slice(0, 6).join(' | '));
console.log(`\n${results.filter(r => r).length}/${results.length} passed`);
await browser.close();
await server.close();
process.exit(results.every(r => r) ? 0 : 1);
