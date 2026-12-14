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
} catch (e) {
	check('script step', false, e.message.split('\n')[0]);
}

check('no console or page errors', errors.length === 0, [ ...new Set(errors) ].slice(0, 6).join(' | '));
console.log(`\n${results.filter(r => r).length}/${results.length} passed`);
await browser.close();
await server.close();
process.exit(results.every(r => r) ? 0 : 1);
