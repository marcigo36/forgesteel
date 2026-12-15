import { describe, expect, test } from 'vitest';
import { JsonTree } from '@/fork/ai/json-tree';

describe('JSON Patch', () => {
	const doc = () => ({ a: { 'b': [ 1, 2, 3 ], 'x/y': 'slash', 't~n': 'tilde' }, c: 'text' });

	test('add, replace, remove, move, copy and test, in order', () => {
		const d = doc();
		JsonTree.applyPatch(d, [
			{ op: 'add', path: '/a/b/1', value: 9 },
			{ op: 'add', path: '/a/b/-', value: 4 },
			{ op: 'replace', path: '/c', value: 'new' },
			{ op: 'remove', path: '/a/b/0' },
			{ op: 'copy', from: '/a/b', path: '/copied' },
			{ op: 'move', from: '/c', path: '/moved' },
			{ op: 'test', path: '/moved', value: 'new' }
		]);
		expect(d).toEqual({ a: { 'b': [ 9, 2, 3, 4 ], 'x/y': 'slash', 't~n': 'tilde' }, copied: [ 9, 2, 3, 4 ], moved: 'new' });
	});

	test('escaped keys (~1 for /, ~0 for ~)', () => {
		const d = doc();
		JsonTree.applyPatch(d, [ { op: 'replace', path: '/a/x~1y', value: 1 }, { op: 'replace', path: '/a/t~0n', value: 2 } ]);
		expect(d.a['x/y']).toBe(1);
		expect(d.a['t~n']).toBe(2);
	});

	test('copies aren\'t shared with their source', () => {
		const d = doc() as Record<string, unknown>;
		JsonTree.applyPatch(d, [ { op: 'copy', from: '/a/b', path: '/copied' }, { op: 'add', path: '/copied/-', value: 7 } ]);
		expect((d.a as { b: number[] }).b).toEqual([ 1, 2, 3 ]);
	});

	test('a copy can come from outside the document', () => {
		const d = doc() as Record<string, unknown>;
		JsonTree.applyPatch(d, [ { op: 'copy', from: '/library/x', path: '/c' } ], from => from === '/library/x' ? { id: 'x' } : undefined);
		expect(d.c).toEqual({ id: 'x' });
	});

	test('test ignores key order; list positions must be whole numbers', () => {
		expect(() => JsonTree.applyPatch({ a: { x: 1, y: 2 } }, [ { op: 'test', path: '/a', value: { y: 2, x: 1 } } ])).not.toThrow();
		expect(() => JsonTree.get({ a: [ 1 ] }, '/a/')).toThrow(/Nothing at/);
		expect(() => JsonTree.get({ a: [ 1 ] }, '/a/01')).toThrow(/Nothing at/);
		expect(() => JsonTree.applyPatch({ a: { b: 1 } }, [ { op: 'move', from: '/a', path: '/a/c' } ])).toThrow(/into itself/);
	});

	test('mistakes name the change and say what\'s wrong', () => {
		expect(() => JsonTree.applyPatch(doc(), [ { op: 'replace', path: '/nope', value: 1 } ])).toThrow(/Change 1 .*use add/);
		expect(() => JsonTree.applyPatch(doc(), [ { op: 'remove', path: '/a/b/5' } ])).toThrow(/no position 5/);
		expect(() => JsonTree.applyPatch(doc(), [ { op: 'replace', path: 'c', value: 1 } ])).toThrow(/start with "\/"/);
		expect(() => JsonTree.applyPatch(doc(), [ { op: 'test', path: '/c', value: 'other' } ])).toThrow(/isn't the one given/);
		expect(() => JsonTree.applyPatch(doc(), [ { op: 'remove', path: '' } ])).toThrow(/whole document/);
	});
});

describe('views', () => {
	test('small values come back whole, large ones as an outline', () => {
		expect(JsonTree.view({ a: 1 }, '/x', 100)).toEqual({ a: 1 });
		const big = { small: 1, large: 'x'.repeat(5000) };
		const view = JsonTree.view(big, '/x', 1000) as { fields: Record<string, unknown> };
		expect(view.fields.small).toBe(1);
		expect(view.fields.large).toMatch(/text, 5002 chars/);
	});

	test('long lists page', () => {
		const list = Array.from({ length: 300 }, (_, n) => ({ id: `i${n}`, name: `Item ${n}`, body: 'x'.repeat(200) }));
		const view = JsonTree.view(list, '/l', 2000, 100, 20) as { items: { path: string; id: string }[]; more: string };
		expect(view.items[0]).toMatchObject({ path: '/l/100', id: 'i100' });
		expect(view.items.length).toBe(20);
		expect(view.more).toMatch(/offset 120/);
	});

	test('find matches every word of the query against names and ids', () => {
		const tree = { kits: [ { id: 'panther', name: 'Panther' }, { id: 'raider', name: 'Raider' } ] };
		expect(JsonTree.find(tree, 'PANTH', '/library', 10).map(f => f.path)).toEqual([ '/library/kits/0' ]);
		expect(JsonTree.find(tree, 'panther raider', '/library', 10)).toEqual([]);
	});
});
