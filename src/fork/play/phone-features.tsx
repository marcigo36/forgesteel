import { Feature } from '@/models/feature';
import { FeatureLogic } from '@/logic/feature-logic';
import { FeatureType } from '@/enums/feature-type';
import { HeaderText } from '@/components/controls/header-text/header-text';
import { Hero } from '@/models/hero';
import { HeroLogic } from '@/logic/hero-logic';
import { Pill } from '@/components/controls/pill/pill';
import { ResourceGainFrequency } from '@/enums/resource-gain-frequency';

interface Props {
	hero: Hero;
	onSelectFeature: (feature: Feature) => void;
}

interface Entry {
	feature: Feature;
	source: string;
	level: number | undefined;
}

// The feature types upstream's FeaturesPanel lists by default (its "All features" switch off).
// Abilities, companions and the like have their own places on the sheet. Merge trap: see FORK.md
const listedTypes = [ FeatureType.Text, FeatureType.HeroicResource, FeatureType.Package, FeatureType.PotencyResistance, FeatureType.SummonFormation ];

const groupOrder = [ 'Class', 'Kit', 'Ancestry', 'Culture & career', 'Complication', 'Titles', 'Items', 'Other' ];

// Which group each feature belongs to, by asking upstream where it came from (the same per-source calls
// HeroLogic.getFeatures makes), not by its source label: an ancestral culture shares its ancestry's name
// ("Dwarf"), and kits, domains and chosen items reach the hero through the class. Merge trap: see FORK.md
const getGroups = (hero: Hero) => {
	const groups = new Map<string, string>();
	const level = hero.class?.level || 1;
	const tutorial = hero.state.tutorialMode;
	const kits = HeroLogic.getKits(hero).map(k => k.name);
	const items = HeroLogic.getItems(hero).map(i => i.name);
	const titles = HeroLogic.getTitles(hero).map(t => t.name);
	const complications = HeroLogic.getComplications(hero).map(c => c.name);
	const byName = (source: string, otherwise: string) => {
		if (kits.includes(source)) {
			return 'Kit';
		}
		if (items.includes(source)) {
			return 'Items';
		}
		if (titles.includes(source)) {
			return 'Titles';
		}
		if (complications.includes(source)) {
			return 'Complication';
		}
		return otherwise;
	};
	const add = (getList: () => Entry[], getGroup: (source: string) => string) => {
		try {
			getList().forEach(f => {
				if (!groups.has(f.feature.id)) {
					groups.set(f.feature.id, getGroup(f.source));
				}
			});
		} catch {
			// Upstream logs these itself (HeroLogic.getFeatures); the features just go under "Other"
		}
	};
	if (hero.ancestry) {
		const ancestry = hero.ancestry;
		add(() => FeatureLogic.getFeaturesFromAncestry(ancestry, level, tutorial), () => 'Ancestry');
	}
	if (hero.culture) {
		const culture = hero.culture;
		add(() => FeatureLogic.getFeaturesFromCulture(culture, level, tutorial), () => 'Culture & career');
	}
	if (hero.career) {
		const career = hero.career;
		add(() => FeatureLogic.getFeaturesFromCareer(career, level, tutorial), s => byName(s, 'Culture & career'));
	}
	if (hero.class) {
		const heroClass = hero.class;
		add(() => FeatureLogic.getFeaturesFromClass(heroClass, level, tutorial), s => byName(s, 'Class'));
	}
	if (hero.complication) {
		const complication = hero.complication;
		add(() => FeatureLogic.getFeaturesFromComplication(complication, level, tutorial), () => 'Complication');
	}
	add(() => FeatureLogic.getFeaturesFromCustomization(hero, tutorial), s => byName(s, 'Other'));
	hero.state.titles.forEach(t => add(() => FeatureLogic.getFeaturesFromTitle(t, level, tutorial), () => 'Titles'));
	hero.state.inventory.forEach(i => add(() => FeatureLogic.getFeaturesFromItem(i, level, tutorial), () => 'Items'));
	return groups;
};

const plain = (text: string) => text
	.replace(/\*\*(.+?)\*\*/g, '$1')
	.replace(/\*(.+?)\*/g, '$1')
	.replace(/^#+\s*/gm, '')
	.replace(/\s+/g, ' ')
	.trim();

// The start of what a feature does, for a two-line preview. Item texts open with flavour (and sometimes
// an author credit or a bold heading), so for items the preview starts at the first rules paragraph.
const getPreview = (feature: Feature, isItem: boolean) => {
	// A potency resistance has no text of its own: say what upstream's feature window says
	if (!feature.description && feature.type === FeatureType.PotencyResistance) {
		const characteristics = feature.data.characteristics.length > 0 ? feature.data.characteristics.join(', ') : 'All characteristics';
		return `Resisting potencies: ${characteristics} +${feature.data.value}`;
	}
	let paragraphs = feature.description.split(/\n\s*\n/).map(p => p.trim()).filter(p => p.length > 0);
	if (isItem) {
		const rules = paragraphs
			.filter(p => !/^\*[^*]+\*$/.test(p) && !/^\*\*[^*]+\*\*$/.test(p))
			.slice(1);
		if (rules.length > 0) {
			paragraphs = rules;
		}
	}
	return plain(paragraphs.join(' '));
};

/**
 * The Features tab: the hero's heroic resource (how it's gained) first, then features grouped by where
 * they come from, each with the start of its text. Tapping opens upstream's feature window.
 */
export const PhoneFeatures = (props: Props) => {
	const hero = props.hero;
	const all = HeroLogic.getFeatures(hero);
	const thresholdIDs = HeroLogic.getThresholdFeatures(hero, all.map(f => f.feature)).map(t => t.feature.id);
	const entries: Entry[] = all
		.filter(f => !thresholdIDs.includes(f.feature.id))
		.filter(f => listedTypes.includes(f.feature.type));

	// Upstream's own reckoning of the gains: it adds the ones later features and domains grant, and
	// drops the ones they replace, so a level 5 Fury's "you take damage" reads +2, not the base +1
	// The heroic resource before any epic one: it is the one used every turn
	const resources = entries
		.filter(e => e.feature.type === FeatureType.HeroicResource)
		.sort((a, b) => (a.feature.type === FeatureType.HeroicResource && a.feature.data.type === 'heroic' ? 0 : 1) - (b.feature.type === FeatureType.HeroicResource && b.feature.data.type === 'heroic' ? 0 : 1))
		.map(e => ({
			entry: e,
			gains: HeroLogic.getHeroicResources(hero).find(r => r.id === e.feature.id)?.gains ?? [],
			// Some resources (a Beastheart's rampage) have no gain list: their rule is in the details
			details: e.feature.type === FeatureType.HeroicResource ? plain(e.feature.data.details || '') : ''
		}));
	const others = entries.filter(e => e.feature.type !== FeatureType.HeroicResource);

	const featureGroups = getGroups(hero);
	const groups = groupOrder
		.map(name => ({
			name: name,
			entries: others
				.filter(e => (featureGroups.get(e.feature.id) ?? 'Other') === name)
				.sort((a, b) => (a.level || 1) - (b.level || 1) || a.feature.name.localeCompare(b.feature.name))
		}))
		.filter(g => g.entries.length > 0);

	if (entries.length === 0) {
		return <div className='ds-text dimmed-text phone-features-empty'>No features</div>;
	}

	return (
		<>
			{
				resources.map(r => (
					<button type='button' key={r.entry.feature.id} className='phone-resource-card' onClick={() => props.onSelectFeature(r.entry.feature)}>
						<div className='phone-feature-name'>{r.entry.feature.name}{r.gains.length > 0 ? <span className='phone-feature-meta'>how you gain it</span> : null}</div>
						{r.gains.length === 0 && r.details ? <div className='phone-feature-preview'>{r.details}</div> : null}
						{
							r.gains.map((g, n) => (
								<div key={n} className='phone-resource-gain'>
									<span>{g.trigger}</span>
									<Pill>+{g.value} {g.frequency !== ResourceGainFrequency.AtWill ? g.frequency : null}</Pill>
								</div>
							))
						}
					</button>
				))
			}
			{
				groups.map(g => (
					<section key={g.name} className='phone-section' data-section={g.name}>
						<HeaderText className='phone-section-title' extra={<span className='phone-feature-count'>{g.entries.length}</span>}>{g.name}</HeaderText>
						<div className='phone-feature-list'>
							{
								g.entries.map(e => {
									// The source, unless the name already says it ("Dwarf Culture" from Dwarf)
									const showSource = g.name !== 'Items' && !e.feature.name.startsWith(e.source);
									const level = e.level && e.level > 1 ? e.level : null;
									const preview = getPreview(e.feature, g.name === 'Items');
									return (
										<button type='button' key={e.feature.id} className='phone-feature-row' onClick={() => props.onSelectFeature(e.feature)}>
											<div className='phone-feature-name'>
												{e.feature.name}
												{showSource ? <span className='phone-feature-meta'>{e.source}</span> : null}
												{level ? <Pill>Level {level}</Pill> : null}
											</div>
											{preview ? <div className='phone-feature-preview'>{preview}</div> : null}
										</button>
									);
								})
							}
						</div>
					</section>
				))
			}
		</>
	);
};
