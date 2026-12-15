import { beforeAll, describe, expect, test, vi } from 'vitest';
import type { HeroToolsContext } from '@/fork/ai/hero-tools';

// Runs the AI tools' logic against upstream's real sourcebooks and sample heroes.
// Tests run in vitest's node environment, so localStorage is stubbed by hand
const store = new Map<string, string>();
vi.stubGlobal('localStorage', {
	getItem: (k: string) => store.get(k) ?? null,
	setItem: (k: string, v: string) => store.set(k, v),
	removeItem: (k: string) => store.delete(k)
});

let tools: typeof import('@/fork/ai/hero-tools');
let context: HeroToolsContext;
let heroID: string;

type Choice = { path: string | null; type: string; name: string };
type Report = { openChoices: Choice[]; undone?: string[]; errors?: string[]; sheet: Record<string, unknown> };

beforeAll(async () => {
	tools = await import('@/fork/ai/hero-tools');
	const { PregenData } = await import('@/data/pregen-data');
	const { PregenLogic } = await import('@/logic/pregen-logic');
	const { SourcebookData } = await import('@/data/sourcebook-data');
	const { FactoryLogic } = await import('@/logic/factory-logic');
	const sourcebooks = await SourcebookData.loadAll();
	const options = FactoryLogic.createOptions();
	const heroes = PregenData.getPregens().map(p => PregenLogic.pregenToHero(p, sourcebooks, options));
	heroID = heroes.find(h => h.class?.name === 'Fury')!.id;
	context = { heroes, sourcebooks, options };
}, 60000);

describe('reading', () => {
	test('lists heroes with versions', () => {
		const list = tools.HeroTools.read(context, '/heroes') as { id: string; version: string }[];
		expect(list.length).toBe(context.heroes.length);
		expect(list[0].version).toMatch(/^[0-9a-z]+$/);
	});

	test('every hero\'s overview fits in one result', () => {
		context.heroes.forEach(h => {
			const view = tools.HeroTools.read(context, `/heroes/${h.id}`) as { sheet: { stamina: number }; hero: unknown };
			expect(JSON.stringify(view).length).toBeLessThan(40000);
			expect(view.sheet.stamina).toBeGreaterThan(0);
		});
	});

	test('results stay under Tabwire\'s 40,000-character limit, even for a level 10 hero with every choice open', () => {
		context.heroes.forEach(h => {
			const result = tools.HeroTools.edit(context, { id: h.id, changes: [ { op: 'replace', path: '/class/level', value: 10 } ] });
			expect(JSON.stringify(result.report).length, h.name).toBeLessThan(40000);
			const raised = { ...context, heroes: [ result.hero ] };
			expect(JSON.stringify(tools.HeroTools.read(raised, `/heroes/${h.id}`)).length, h.name).toBeLessThan(40000);
		});
	});

	test('a large part comes back as an outline whose parts can be read', () => {
		const view = tools.HeroTools.read(context, `/heroes/${heroID}/class`) as { outline?: string; fields: Record<string, unknown> };
		expect(view.outline).toBeDefined();
		expect(String(view.fields.featuresByLevel)).toMatch(/list of 10/);
		const level1 = tools.HeroTools.read(context, `/heroes/${heroID}/class/featuresByLevel/0`);
		expect(JSON.stringify(level1)).toContain('"level":1');
	});

	test('search finds library elements by name, with id paths', () => {
		const found = tools.HeroTools.search(context, 'panther', '/library/kits');
		expect(found.length).toBeGreaterThan(0);
		expect(found[0].path).toMatch(/^\/library\/kits\/[^/]+$/);
		expect(() => tools.HeroTools.read(context, found[0].path)).not.toThrow();
	});
});

describe('changing', () => {
	const version = () => tools.versionOf(context.heroes.find(h => h.id === heroID)!);

	test('a state change is applied and checked', () => {
		const result = tools.HeroTools.edit(context, { id: heroID, version: version(), changes: [ { op: 'replace', path: '/state/staminaDamage', value: 5 } ] });
		expect(result.saveable).toBe(true);
		expect(result.hero.state.staminaDamage).toBe(5);
		expect((result.report as unknown as Report).undone).toBeUndefined();
	});

	test('rules text the app fills in itself is reported as undone', () => {
		const result = tools.HeroTools.edit(context, { id: heroID, changes: [ { op: 'replace', path: '/class/name', value: 'Not a Fury' } ] });
		expect((result.report as unknown as Report).undone).toContain('/class/name');
		expect(result.hero.class!.name).toBe('Fury');
	});

	test('a level change goes through the app\'s level-up', () => {
		const result = tools.HeroTools.edit(context, { id: heroID, changes: [ { op: 'replace', path: '/class/level', value: 3 } ] });
		expect(result.hero.class!.level).toBe(3);
		expect(result.hero.state.xp).toBeGreaterThan(0);
		expect((result.report as unknown as Report).openChoices.length).toBeGreaterThan(0);
	});

	test('an out-of-date version, the id and bad paths are refused', () => {
		expect(() => tools.HeroTools.edit(context, { id: heroID, version: 'old', changes: [] })).toThrow(/has changed/);
		expect(() => tools.HeroTools.edit(context, { id: heroID, changes: [ { op: 'replace', path: '/id', value: 'x' } ] })).toThrow(/can't be changed/);
		expect(() => tools.HeroTools.edit(context, { id: heroID, changes: [ { op: 'replace', path: '/nope/deeper', value: 1 } ] })).toThrow(/Change 1/);
	});

	test('values of the wrong kind, removed fields and impossible levels are errors, not saveable', () => {
		const errorsOf = (changes: import('@/fork/ai/json-tree').PatchOp[]) => {
			const result = tools.HeroTools.edit(context, { id: heroID, changes });
			return result.saveable ? [] : ((result.report as unknown as Report).errors ?? []);
		};
		expect(errorsOf([ { op: 'replace', path: '/state/staminaDamage', value: 'lots' } ]).join()).toMatch(/was a number, now a string/);
		expect(errorsOf([ { op: 'replace', path: '/name', value: 42 } ]).join()).toMatch(/was a string, now a number/);
		expect(errorsOf([ { op: 'remove', path: '/culture' } ]).join()).toMatch(/set it to null/);
		expect(errorsOf([ { op: 'replace', path: '/class/level', value: 99 } ]).join()).toMatch(/1 to 10/);
		expect(errorsOf([ { op: 'replace', path: '/class/level', value: '5' } ]).join()).toMatch(/now a string/);
		expect(errorsOf([ { op: 'replace', path: '/culture', value: null } ])).toEqual([]);
	});

	test('the id can\'t be moved away, and object internals can\'t be reached', () => {
		expect(() => tools.HeroTools.edit(context, { id: heroID, changes: [ { op: 'move', from: '/id', path: '/notes' } ] })).toThrow(/can't be changed/);
		expect(() => tools.HeroTools.edit(context, { id: heroID, changes: [ { op: 'add', path: '/__proto__/polluted', value: 1 } ] })).toThrow(/can't be used/);
		expect(({} as Record<string, unknown>).polluted).toBeUndefined();
		expect(() => tools.HeroTools.read(context, `/heroes/${heroID}/constructor`)).toThrow(/can't be used/);
		expect(() => tools.HeroTools.edit(context, { id: heroID, changes: [ { op: 'remove', path: '/toString' } ] })).toThrow(/nothing there/);
	});

	test('a new hero is built from the library, choice by choice', () => {
		const fury = tools.HeroTools.search(context, 'fury', '/library/classes').find(f => f.name === 'Fury')!;
		const human = tools.HeroTools.search(context, 'human', '/library/ancestries').find(f => f.name === 'Human')!;
		const changes = [
			{ op: 'replace' as const, path: '/name', value: 'Test' },
			{ op: 'copy' as const, from: human.path, path: '/ancestry' },
			{ op: 'copy' as const, from: fury.path, path: '/class' }
		];
		const first = tools.HeroTools.edit(context, { changes });
		const report = first.report as unknown as Report;
		expect(first.hero.ancestry?.name).toBe('Human');
		expect(report.errors).toBeUndefined();
		const missing = (first.report as { missing?: string[] }).missing ?? [];
		expect(missing.some(m => m.includes('subclasses'))).toBe(true);

		const subclass = [ ...changes, { op: 'replace' as const, path: '/class/subclasses/0/selected', value: true } ];
		const kit = (tools.HeroTools.edit(context, { changes: subclass }).report as unknown as Report).openChoices.find(c => c.type === 'Kit');
		expect(kit?.path).toBeTruthy();

		const panther = tools.HeroTools.search(context, 'panther', '/library/kits')[0];
		const second = tools.HeroTools.edit(context, { changes: [ ...subclass, { op: 'copy', from: panther.path, path: `${kit!.path}/data/selected/-` } ] });
		const after = second.report as unknown as Report;
		expect(after.openChoices.some(c => c.type === 'Kit')).toBe(false);
		expect(after.undone, JSON.stringify(after.undone)).toBeUndefined();
	});
});
