import { CultureData, EnvironmentData, OrganizationData, UpbringingData } from '@/data/culture-data';
import { JsonTree, PatchOp } from '@/fork/ai/json-tree';
import { Characteristic } from '@/enums/characteristic';
import { FactoryLogic } from '@/logic/factory-logic';
import { FeatureLogic } from '@/logic/feature-logic';
import { Hero } from '@/models/hero';
import { HeroLogic } from '@/logic/hero-logic';
import { HeroUpdateLogic } from '@/logic/update/hero-update-logic';
import { Options } from '@/models/options';
import { PregenLogic } from '@/logic/pregen-logic';
import { Sourcebook } from '@/models/sourcebook';
import { Utils } from '@/utils/utils';

// What the AI tools do, without the tools themselves (table-ai.tsx) or React, so they can be tested.
//
// The AI sees heroes as they are stored, the way upstream's app keeps them, and changes them with
// JSON Patch. After each change, the app's own load-time upgrade (HeroUpdateLogic) runs, as when a
// hero is opened, and the report says what the rules engine made of it. Nothing here knows the
// hero's fields beyond a few rules-engine calls for the summary sheet, so fields upstream adds
// later reach the AI as they are.

export interface HeroToolsContext {
	heroes: Hero[];
	sourcebooks: Sourcebook[];
	options: Options;
	ownerOf?: (heroID: string) => string | null; // a pinned hero's player
}

export interface EditArgs {
	id?: string;
	version?: string;
	changes: PatchOp[];
}

export interface EditResult {
	hero: Hero;
	report: Record<string, unknown>;
	saveable: boolean;
}

export const RESULT_BUDGET = 24000; // characters of JSON per read: well within what AI apps accept

// Fields the storage keeps on a hero for itself; the AI never sees or sets them
const PRIVATE_FIELDS = [ 'tableVersion' ];
const LOCKED_PATHS = [ '/id', ...PRIVATE_FIELDS.map(f => `/${f}`) ];

const stored = (hero: Hero) => {
	const copy = Utils.copy(hero) as unknown as Record<string, unknown>;
	PRIVATE_FIELDS.forEach(f => delete copy[f]);
	return copy as unknown as Hero;
};

// A short, stable fingerprint of a hero's content: the version an edit must be based on
export const versionOf = (hero: Hero) => {
	const text = JSON.stringify(stored(hero));
	let h1 = 0xdeadbeef;
	let h2 = 0x41c6ce57;
	for (let i = 0; i < text.length; i++) {
		const c = text.charCodeAt(i);
		h1 = Math.imul(h1 ^ c, 2654435761);
		h2 = Math.imul(h2 ^ c, 1597334677);
	}
	h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
	h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
	return (h2 >>> 0).toString(36) + (h1 >>> 0).toString(36);
};

// The library: every list in every sourcebook, merged by name ("kits", "perks"…), plus the culture
// parts that live outside sourcebooks. Built from whatever the sourcebooks hold.
const libraries = new WeakMap<Sourcebook[], Record<string, unknown[]>>();
export const buildLibrary = (sourcebooks: Sourcebook[]) => {
	const cached = libraries.get(sourcebooks);
	if (cached) {
		return cached;
	}
	const library: Record<string, unknown[]> = {};
	sourcebooks.forEach(sb => {
		Object.entries(sb).forEach(([ key, value ]) => {
			if (Array.isArray(value)) {
				library[key] = [ ...(library[key] ?? []), ...value ];
			}
		});
	});
	library.environments = EnvironmentData.getEnvironments();
	library.organizations = OrganizationData.getOrganizations();
	library.upbringings = UpbringingData.getUpbringings();
	library.cultures = [ ...(library.cultures ?? []), CultureData.bespoke ];
	libraries.set(sourcebooks, library);
	return library;
};

// Library paths use ids where elements have them: /library/kits/panther
const libraryGet = (library: Record<string, unknown[]>, path: string) => {
	const tokens = JsonTree.parse(path).slice(1);
	if (tokens.length === 0) {
		return library;
	}
	const list = library[tokens[0]];
	if (!list) {
		throw new Error(`The library has no "${tokens[0]}". It has: ${Object.keys(library).join(', ')}.`);
	}
	if (tokens.length === 1) {
		return list;
	}
	const element = list.find(e => (e as { id?: string }).id === tokens[1]) ?? (/^\d+$/.test(tokens[1]) ? list[Number(tokens[1])] : undefined);
	if (!element) {
		throw new Error(`No ${tokens[0]} with id "${tokens[1]}". Search the library for it.`);
	}
	return JsonTree.get(element, tokens.slice(2));
};

// Paths of the hero's objects by id, so a feature named by the rules engine can be found in the hero
const pathsByID = (hero: Hero) => {
	const paths = new Map<string, string>();
	const walk = (node: unknown, path: string) => {
		if (node === null || typeof node !== 'object') {
			return;
		}
		const id = (node as { id?: unknown }).id;
		if (!Array.isArray(node) && typeof id === 'string' && !paths.has(id)) {
			paths.set(id, path);
		}
		Object.entries(node).forEach(([ k, v ]) => walk(v, `${path}/${k.replace(/~/g, '~0').replace(/\//g, '~1')}`));
	};
	walk(hero, '');
	return paths;
};

const attempt = <T>(errors: string[], what: string, fn: () => T): T | null => {
	try {
		return fn();
	} catch (err) {
		errors.push(`${what}: ${err instanceof Error ? err.message : String(err)}`);
		return null;
	}
};

// What the rules engine computes from a hero, and the choices still to make
export const assess = (hero: Hero, context: HeroToolsContext) => {
	const errors: string[] = [];
	const sb = context.sourcebooks;
	const characteristics: Record<string, number> = {};
	Object.values(Characteristic).forEach(c => {
		const value = attempt(errors, `characteristic ${c}`, () => HeroLogic.getCharacteristic(hero, c));
		if (value !== null) {
			characteristics[c] = value;
		}
	});
	const sheet = {
		description: attempt(errors, 'description', () => HeroLogic.getHeroDescription(hero)),
		level: hero.class?.level ?? null,
		characteristics,
		stamina: attempt(errors, 'stamina', () => HeroLogic.getStamina(hero)),
		recoveries: attempt(errors, 'recoveries', () => HeroLogic.getRecoveries(hero)),
		recoveryValue: attempt(errors, 'recovery value', () => HeroLogic.getRecoveryValue(hero)),
		speed: attempt(errors, 'speed', () => HeroLogic.getSpeed(hero)),
		stability: attempt(errors, 'stability', () => HeroLogic.getStability(hero)),
		size: attempt(errors, 'size', () => HeroLogic.getSize(hero)),
		skills: attempt(errors, 'skills', () => HeroLogic.getSkills(hero, sb).map(s => typeof s === 'string' ? s : s.name)),
		languages: attempt(errors, 'languages', () => HeroLogic.getLanguages(hero, sb).map(l => typeof l === 'string' ? l : l.name)),
		heroicResources: attempt(errors, 'heroic resources', () => HeroLogic.getHeroicResources(hero).map(r => r.name)),
		abilities: attempt(errors, 'abilities', () => HeroLogic.getAbilities(hero, sb, context.options.shownStandardAbilities).map(a => a.ability.name))
	};

	const paths = pathsByID(hero);
	const openChoices = attempt(errors, 'choices', () => HeroLogic.getFeatures(hero)
		.map(f => f.feature)
		.filter(f => FeatureLogic.isChoice(f) && !FeatureLogic.isChosen(f, hero, sb))
		.map(f => ({
			path: paths.get(f.id) ?? null,
			name: f.name,
			type: f.type,
			data: JsonTree.view(f.data, `${paths.get(f.id) ?? ''}/data`, 1500)
		}))) ?? [];

	return { sheet, missing: attempt(errors, 'the builder\'s steps', () => missingSteps(hero)) ?? [], openChoices, errors };
};

// The builder's steps that aren't feature choices, as its pages count them (getPageState in
// upstream's hero-edit-page.tsx). Mirrored here, so the AI knows what a finished hero still needs.
const missingSteps = (hero: Hero) => {
	const missing: string[] = [];
	if (!hero.name) {
		missing.push('A name (/name).');
	}
	if (!hero.ancestry) {
		missing.push('An ancestry: copy one (/library/ancestries/<id>) to /ancestry.');
	}
	if (!hero.culture) {
		missing.push('A culture: copy one (/library/cultures/<id>) to /culture.');
	} else {
		([ [ 'environment', 'environments' ], [ 'organization', 'organizations' ], [ 'upbringing', 'upbringings' ] ] as const)
			.filter(([ field ]) => !hero.culture![field])
			.forEach(([ field, list ]) => missing.push(`The culture's ${field}: copy one (/library/${list}/<id>) to /culture/${field}.`));
	}
	if (!hero.career) {
		missing.push('A career: copy one (/library/careers/<id>) to /career.');
	} else if (!hero.career.incitingIncidents?.selected) {
		missing.push('An inciting incident: copy one of /career/incitingIncidents/options/<n> to /career/incitingIncidents/selected.');
	}
	if (!hero.class) {
		missing.push('A class: copy one (/library/classes/<id>) to /class.');
	} else {
		if ((hero.class.characteristics ?? []).every(ch => ch.value === 0)) {
			missing.push('Characteristics: set the values in /class/characteristics.');
		}
		const chosen = hero.class.subclasses.filter(sc => sc.selected).length;
		if (chosen < hero.class.subclassCount) {
			const options = hero.class.subclasses.map((sc, n) => `${n} ${sc.name}`).join(', ');
			missing.push(`${hero.class.subclassCount - chosen} more ${hero.class.subclassName || 'subclass'}: set /class/subclasses/<n>/selected to true (${options}).`);
		}
	}
	return missing;
};

export const HeroTools = {
	listHeroes: (context: HeroToolsContext) => context.heroes.map(h => ({
		id: h.id,
		name: h.name,
		description: attempt([], '', () => HeroLogic.getHeroDescription(h)),
		folder: h.folder,
		...(context.ownerOf?.(h.id) ? { pinnedFrom: context.ownerOf(h.id) } : {}),
		version: versionOf(h)
	})),

	findHero: (context: HeroToolsContext, id: string) => {
		const hero = context.heroes.find(h => h.id === id);
		if (!hero) {
			throw new Error(`No hero with id "${id}". Read /heroes for the list.`);
		}
		return hero;
	},

	// Reads anything in the tree: /heroes, /heroes/<id>, /heroes/<id>/<path in the hero>, /library…
	read: (context: HeroToolsContext, path: string, offset = 0, limit = 50) => {
		const tokens = JsonTree.parse(path);
		const budget = RESULT_BUDGET;
		if (tokens.length === 0) {
			return {
				heroes: `/heroes: the ${context.heroes.length} heroes in this app`,
				library: '/library: rules elements from the sourcebooks, to copy into heroes'
			};
		}
		if (tokens[0] === 'heroes') {
			if (tokens.length === 1) {
				return HeroTools.listHeroes(context);
			}
			const hero = stored(HeroTools.findHero(context, tokens[1]));
			const inner = JsonTree.join(tokens.slice(2));
			if (tokens.length === 2) {
				const { sheet, missing, openChoices, errors } = assess(hero, context);
				let build: unknown = null;
				try {
					build = PregenLogic.heroToPregen(hero);
				} catch {
					// Not every hero can be summarised this way
				}
				return {
					id: hero.id,
					version: versionOf(hero),
					...(context.ownerOf?.(hero.id) ? { pinnedFrom: context.ownerOf(hero.id) } : {}),
					sheet,
					...(missing.length > 0 ? { missing } : {}),
					openChoices,
					...(errors.length > 0 ? { errors } : {}),
					choicesMade: build,
					hero: JsonTree.view(hero, `/heroes/${JsonTree.escape(hero.id)}`, Math.floor(budget / 2))
				};
			}
			return JsonTree.view(JsonTree.get(hero, inner), path, budget, offset, limit);
		}
		if (tokens[0] === 'library') {
			const library = buildLibrary(context.sourcebooks);
			if (tokens.length === 1) {
				return Object.fromEntries(Object.entries(library).map(([ k, v ]) => [ k, `/library/${k}: ${v.length}` ]));
			}
			const value = libraryGet(library, path);
			if (tokens.length === 2 && Array.isArray(value)) {
				const list = value.map((e, n) => {
					const el = e as { id?: string; name?: string; description?: string };
					return { path: `/library/${JsonTree.escape(tokens[1])}/${el.id ? JsonTree.escape(el.id) : n}`, name: el.name, text: el.description?.slice(0, 120) };
				});
				return JsonTree.view(list, path, budget, offset, limit);
			}
			return JsonTree.view(value, path, budget, offset, limit);
		}
		throw new Error('Paths start with /heroes or /library.');
	},

	search: (context: HeroToolsContext, query: string, under = '/library') => {
		const tokens = JsonTree.parse(under);
		if (tokens[0] === 'heroes') {
			const heroes = tokens.length > 1 ? [ HeroTools.findHero(context, tokens[1]) ] : context.heroes;
			return heroes.flatMap(h => {
				const base = `/heroes/${JsonTree.escape(h.id)}`;
				const inner = JsonTree.join(tokens.slice(2));
				return JsonTree.find(JsonTree.get(stored(h), inner), query, base + inner, 40);
			}).slice(0, 40);
		}
		if (tokens[0] !== 'library') {
			throw new Error('Search under /library or /heroes.');
		}
		const library = buildLibrary(context.sourcebooks);
		return JsonTree.find(libraryGet(library, under), query, under === '/library' ? '/library' : under, 40)
			// Library paths name elements by id rather than position
			.map(f => ({ ...f, path: f.path.replace(/^\/library\/([^/]+)\/(\d+)/, (whole, list: string, index: string) => {
				const id = (library[list]?.[Number(index)] as { id?: string } | undefined)?.id;
				return id ? `/library/${list}/${JsonTree.escape(id)}` : whole;
			}) }));
	},

	// Applies the changes to a copy of the hero (or to a new hero) and reports what the rules engine
	// made of them. Doesn't save.
	edit: (context: HeroToolsContext, args: EditArgs): EditResult => {
		const current = args.id ? HeroTools.findHero(context, args.id) : null;
		const original = current ? stored(current) : null;
		if (original && args.version && args.version !== versionOf(original)) {
			throw new Error(`${original.name} has changed since version ${args.version} (now ${versionOf(original)}). Read it again and redo the changes.`);
		}
		const locked = (path?: string) => !!path && LOCKED_PATHS.some(p => path === p || path.startsWith(p + '/'));
		args.changes.forEach(c => {
			if (locked(c.path) || (c.op === 'move' && locked(c.from))) {
				throw new Error(`${c.op === 'move' && locked(c.from) ? c.from : c.path} can't be changed.`);
			}
		});

		const hero = original ? Utils.copy(original) : FactoryLogic.createHero();
		const library = buildLibrary(context.sourcebooks);
		JsonTree.applyPatch(hero, args.changes, from => from.startsWith('/library/') ? libraryGet(library, from) : undefined);

		// Values of the wrong kind (a number where the hero had text, a field every hero has removed):
		// the rules engine would take them without complaint and show a wrong sheet
		const errors: string[] = [];
		const blank = FactoryLogic.createHero() as unknown as Record<string, unknown>;
		const kind = (v: unknown) => v === null || v === undefined ? 'empty' : Array.isArray(v) ? 'list' : typeof v;
		const described = (k: string) => k === 'object' ? 'an object' : k === 'list' ? 'a list' : `a ${k}`;
		args.changes.forEach(c => {
			const targets = c.op === 'move' ? [ c.from!, c.path ] : [ c.path ];
			targets.forEach(path => {
				if (c.op === 'test' || !path) {
					return;
				}
				const before = attempt([], '', () => JsonTree.get(original ?? blank, path));
				const after = attempt([], '', () => JsonTree.get(hero, path));
				const tokens = JsonTree.parse(path);
				if (after === null && (c.op === 'remove' || c.op === 'move') && tokens.length === 1 && tokens[0] in blank) {
					errors.push(`${path}: every hero has this field; set it to null instead of removing it.`);
				} else if (kind(before) !== 'empty' && kind(after) !== 'empty' && kind(before) !== kind(after)) {
					errors.push(`${path}: was ${described(kind(before))}, now ${described(kind(after))}.`);
				}
			});
		});

		// What the changes set, before the rules engine has its say
		const intended = args.changes
			.filter(c => c.op !== 'remove' && c.op !== 'test')
			// An append ("/-") is followed to the item it added
			.map(c => c.path.endsWith('/-') ? { ...c, path: `${c.path.slice(0, -2)}/${((attempt([], '', () => JsonTree.get(hero, c.path.slice(0, -2))) as unknown[] | null)?.length ?? 1) - 1}` } : c)
			.map(c => ({ path: c.path, value: Utils.copy(attempt([], '', () => JsonTree.get(hero, c.path))) }));

		const level = hero.class?.level;
		if (hero.class && (!Number.isInteger(level) || level! < 1 || level! > 10)) {
			errors.push(`/class/level: levels run from 1 to 10, not ${JSON.stringify(level)}.`);
		}
		if (hero.class && level !== original?.class?.level) {
			attempt(errors, 'setting the level', () => HeroLogic.setLevel(hero, context.options, hero.class!.level));
		}
		attempt(errors, 'the app\'s hero upgrade', () => HeroUpdateLogic.updateHero(hero, context.sourcebooks));
		attempt(errors, 'kit damage bonuses', () => HeroLogic.updateKitDamageBonusSelections(hero));

		// Values the changes set that the app then changed or dropped. Values it only added (a field the
		// changes left out, filled in) don't count.
		const undone: string[] = [];
		const compare = (set: unknown, now: unknown, path: string) => {
			if (undone.length >= 20 || set === undefined || JSON.stringify(set) === JSON.stringify(now)) {
				return;
			}
			if (set !== null && now !== null && typeof set === 'object' && typeof now === 'object' && Array.isArray(set) === Array.isArray(now)) {
				Object.entries(set).forEach(([ k, v ]) => compare(v, (now as Record<string, unknown>)[k], `${path}/${k.replace(/~/g, '~0').replace(/\//g, '~1')}`));
				return;
			}
			undone.push(path);
		};
		intended.forEach(i => compare(i.value, attempt([], '', () => JsonTree.get(hero, i.path)) ?? undefined, i.path));

		const assessed = assess(hero, context);
		errors.push(...assessed.errors);

		// The storage's own fields go back on, so its checks apply to the save as to any other
		if (current) {
			PRIVATE_FIELDS.forEach(f => {
				if (f in current) {
					(hero as unknown as Record<string, unknown>)[f] = (current as unknown as Record<string, unknown>)[f];
				}
			});
		}

		return {
			hero,
			saveable: errors.length === 0,
			report: {
				...(errors.length > 0 ? { errors } : {}),
				...(assessed.missing.length > 0 ? { missing: assessed.missing } : {}),
				...(undone.length > 0
					? {
						undone,
						undoneNote: 'The app changed or dropped these after your changes, as it does when a hero is opened: usually rules text it fills in from the library, or a selection that isn\'t valid. Read them to see what they hold now.'
					}
					: {}),
				openChoices: assessed.openChoices,
				sheet: assessed.sheet
			}
		};
	}
};
