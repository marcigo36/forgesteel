// Generic JSON helpers for the AI tools: JSON Pointer paths (RFC 6901), JSON Patch (RFC 6902), and a
// size-aware view of any value. Nothing here knows what a hero is.

export type Json = null | boolean | number | string | Json[] | { [key: string]: Json };

export interface PatchOp {
	op: 'add' | 'remove' | 'replace' | 'move' | 'copy' | 'test';
	path: string;
	value?: unknown;
	from?: string;
}

const unescape = (token: string) => token.replace(/~1/g, '/').replace(/~0/g, '~');
const escape = (token: string) => token.replace(/~/g, '~0').replace(/\//g, '~1');
// Keys that reach JavaScript's object machinery instead of the data
const UNSAFE = new Set([ '__proto__', 'constructor', 'prototype' ]);
const has = (node: object, key: string) => Object.prototype.hasOwnProperty.call(node, key);
const isIndex = (token: string) => /^(0|[1-9][0-9]*)$/.test(token);
// JSON with object keys sorted, so equal values compare equal whatever their key order
const canonical = (value: unknown): string => JSON.stringify(value, (_, v) => v !== null && typeof v === 'object' && !Array.isArray(v)
	? Object.fromEntries(Object.keys(v).sort().map(k => [ k, (v as Record<string, unknown>)[k] ]))
	: v);

export const JsonTree = {
	parse: (path: string): string[] => {
		if (path === '' || path === '/') {
			return [];
		}
		if (!path.startsWith('/')) {
			throw new Error(`"${path}" isn't a path: paths start with "/", like "/state/staminaDamage".`);
		}
		const tokens = path.slice(1).split('/').map(unescape);
		const bad = tokens.find(t => UNSAFE.has(t));
		if (bad) {
			throw new Error(`"${bad}" can't be used in a path.`);
		}
		return tokens;
	},

	escape,
	canonical,

	join: (tokens: (string | number)[]) => tokens.map(t => '/' + escape(String(t))).join(''),

	get: (root: unknown, path: string | string[]): unknown => {
		const tokens = typeof path === 'string' ? JsonTree.parse(path) : path;
		let node = root;
		tokens.forEach((token, n) => {
			const at = JsonTree.join(tokens.slice(0, n + 1));
			if (Array.isArray(node)) {
				const index = isIndex(token) ? Number(token) : -1;
				if (index < 0 || index >= node.length) {
					throw new Error(`Nothing at ${at}: that list has ${node.length} items (0 to ${node.length - 1}).`);
				}
				node = node[index];
			} else if (node !== null && typeof node === 'object' && has(node, token)) {
				node = (node as Record<string, unknown>)[token];
			} else {
				throw new Error(`Nothing at ${at}.`);
			}
		});
		return node;
	},

	// Applies the operations in order, to `doc` itself (pass a copy). `source` resolves a `from` that
	// isn't inside the document (the library, say); it returns undefined for paths it doesn't handle.
	applyPatch: (doc: unknown, ops: PatchOp[], source?: (from: string) => unknown) => {
		const copyOf = (value: unknown) => value === undefined ? value : JSON.parse(JSON.stringify(value));

		ops.forEach((op, n) => {
			const fail = (why: string) => {
				throw new Error(`Change ${n + 1} (${op.op} ${op.path}): ${why}`);
			};
			try {
				const tokens = JsonTree.parse(op.path);
				if (tokens.length === 0 && op.op !== 'test') {
					fail('can\'t replace the whole document; change its fields instead.');
				}
				const parent = () => JsonTree.get(doc, tokens.slice(0, -1));
				const key = tokens[tokens.length - 1];

				const put = (value: unknown, insert: boolean) => {
					const target = parent();
					if (Array.isArray(target)) {
						const index = key === '-' ? target.length : isIndex(key) ? Number(key) : -1;
						if (index < 0 || index > target.length || (!insert && index === target.length)) {
							fail(`there's no position ${key} in that list of ${target.length}.`);
						}
						target.splice(index, insert ? 0 : 1, value);
					} else if (target !== null && typeof target === 'object') {
						if (!insert && !has(target, key)) {
							fail('there\'s nothing there to replace; use add.');
						}
						(target as Record<string, unknown>)[key] = value;
					} else {
						fail('its parent isn\'t an object or a list.');
					}
				};
				const take = () => {
					const target = parent();
					if (Array.isArray(target)) {
						const index = isIndex(key) ? Number(key) : -1;
						if (index < 0 || index >= target.length) {
							fail(`there's no position ${key} in that list of ${target.length}.`);
						}
						return target.splice(index, 1)[0];
					}
					if (target !== null && typeof target === 'object' && has(target, key)) {
						const value = (target as Record<string, unknown>)[key];
						delete (target as Record<string, unknown>)[key];
						return value;
					}
					return fail('there\'s nothing there to remove.');
				};
				const read = (from: string) => {
					const outside = source?.(from);
					return outside !== undefined ? outside : JsonTree.get(doc, from);
				};

				switch (op.op) {
					case 'add':
					case 'replace':
						if (op.value === undefined) {
							fail('it needs a value.');
						}
						put(copyOf(op.value), op.op === 'add');
						break;
					case 'remove':
						take();
						break;
					case 'copy':
						if (!op.from) {
							fail('it needs a from path.');
						}
						put(copyOf(read(op.from!)), true);
						break;
					case 'move': {
						if (!op.from) {
							fail('it needs a from path.');
						}
						const fromTokens = JsonTree.parse(op.from!);
						if (fromTokens.length === 0 || (op.path + '/').startsWith(op.from! + '/')) {
							fail('it can\'t move the whole document, or a value into itself.');
						}
						const value = JsonTree.get(doc, fromTokens);
						const holder = JsonTree.get(doc, fromTokens.slice(0, -1));
						const last = fromTokens[fromTokens.length - 1];
						if (Array.isArray(holder)) {
							holder.splice(Number(last), 1);
						} else {
							delete (holder as Record<string, unknown>)[last];
						}
						put(value, true);
						break;
					}
					case 'test':
						if (canonical(JsonTree.get(doc, tokens)) !== canonical(op.value)) {
							fail('the value there isn\'t the one given.');
						}
						break;
					default:
						fail('unknown op; use add, remove, replace, move, copy or test.');
				}
			} catch (err) {
				const message = err instanceof Error ? err.message : String(err);
				throw new Error(message.startsWith('Change ') ? message : `Change ${n + 1} (${op.op} ${op.path}): ${message}`, { cause: err });
			}
		});
	},

	size: (value: unknown) => JSON.stringify(value ?? null).length,

	// The value itself if it fits in `budget` characters of JSON; otherwise an outline: an object's
	// fields (small ones in full, large ones as a note of their size), or a list's items by id and
	// name, `limit` at a time from `offset`. Every outlined part can be read in full by its own path.
	view: (value: unknown, path: string, budget: number, offset = 0, limit = 50): unknown => {
		if (JsonTree.size(value) <= budget) {
			return value;
		}

		const note = (v: unknown) => {
			const size = JsonTree.size(v);
			if (Array.isArray(v)) {
				return `(list of ${v.length}, ${size} chars)`;
			}
			if (v !== null && typeof v === 'object') {
				const named = v as { id?: unknown; name?: unknown };
				const label = typeof named.name === 'string' ? ` "${named.name}"` : '';
				return `(object${label}, ${Object.keys(v).length} fields, ${size} chars)`;
			}
			return `(text, ${size} chars)`;
		};

		if (Array.isArray(value)) {
			const items = value.slice(offset, offset + limit).map((item, n) => {
				const entry: Record<string, unknown> = { path: `${path}/${offset + n}` };
				if (item !== null && typeof item === 'object' && !Array.isArray(item)) {
					const named = item as Record<string, unknown>;
					[ 'id', 'name', 'type' ].forEach(k => {
						if (typeof named[k] === 'string' || typeof named[k] === 'number') {
							entry[k] = named[k];
						}
					});
				} else if (JsonTree.size(item) <= 200) {
					entry.value = item;
				}
				entry.size = JsonTree.size(item);
				return entry;
			});
			return {
				outline: `${path || '/'} is a list of ${value.length} (${JsonTree.size(value)} chars of JSON), too big to show whole. Read an item by its path.`,
				showing: `${offset} to ${offset + items.length - 1}`,
				...(offset + limit < value.length ? { more: `read again with offset ${offset + limit}` } : {}),
				items
			};
		}

		if (value !== null && typeof value === 'object') {
			const fields: Record<string, unknown> = {};
			const entries = Object.entries(value);
			const share = Math.max(300, Math.floor(budget / Math.max(entries.length, 1) / 2));
			entries.forEach(([ k, v ]) => {
				fields[k] = JsonTree.size(v) <= share ? v : note(v);
			});
			return {
				outline: `${path || '/'} is ${JsonTree.size(value)} chars of JSON, too big to show whole. Fields in parentheses are summarised: read them by their path (${path}/<field>).`,
				fields
			};
		}

		return (value as string).slice(0, budget);
	},

	// Objects anywhere under `root` that have a string `name` (or `id`) matching every word of the
	// query, case ignored. Returns their paths.
	find: (root: unknown, query: string, basePath: string, max: number) => {
		const words = query.toLowerCase().split(/\s+/).filter(w => w.length > 0);
		const found: { path: string; name: string; id?: string; type?: string; text?: string }[] = [];
		const walk = (node: unknown, path: string) => {
			if (found.length >= max || node === null || typeof node !== 'object') {
				return;
			}
			if (!Array.isArray(node)) {
				const n = node as Record<string, unknown>;
				const name = typeof n.name === 'string' ? n.name : null;
				const id = typeof n.id === 'string' ? n.id : undefined;
				const haystack = `${name ?? ''} ${id ?? ''}`.toLowerCase();
				if ((name || id) && words.every(w => haystack.includes(w))) {
					found.push({
						path,
						name: name ?? id!,
						...(id ? { id } : {}),
						...(typeof n.type === 'string' ? { type: n.type } : {}),
						...(typeof n.description === 'string' && n.description ? { text: n.description.slice(0, 160) } : {})
					});
				}
			}
			Object.entries(node).forEach(([ k, v ]) => walk(v, `${path}/${escape(k)}`));
		};
		walk(root, basePath);
		return found;
	}
};
