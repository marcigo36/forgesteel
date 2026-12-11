import { Feature } from '@/models/feature';
import { FeatureType } from '@/enums/feature-type';
import { HeaderText } from '@/components/controls/header-text/header-text';
import { Hero } from '@/models/hero';
import { HeroLogic } from '@/logic/hero-logic';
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

const getGroup = (hero: Hero, source: string) => {
	const subclasses = (hero.class?.subclasses || []).filter(sc => sc.selected).map(sc => sc.name);
	if (source === hero.class?.name || subclasses.includes(source)) {
		return 'Class';
	}
	if (HeroLogic.getKits(hero).some(k => k.name === source)) {
		return 'Kit';
	}
	if (source === hero.ancestry?.name) {
		return 'Ancestry';
	}
	if (source === hero.culture?.name || source === hero.career?.name) {
		return 'Culture & career';
	}
	if (source === hero.complication?.name) {
		return 'Complication';
	}
	if (hero.state.titles.some(t => t.name === source)) {
		return 'Titles';
	}
	if (hero.state.inventory.some(i => i.name === source)) {
		return 'Items';
	}
	return 'Other';
};

const plain = (text: string) => text
	.replace(/\*\*(.+?)\*\*/g, '$1')
	.replace(/\*(.+?)\*/g, '$1')
	.replace(/^#+\s*/gm, '')
	.replace(/\s+/g, ' ')
	.trim();

// The start of what a feature does, for a two-line preview. Item texts open with flavour (and sometimes
// an author credit or a bold heading), so for items the preview starts at the first rules paragraph.
const getPreview = (description: string, isItem: boolean) => {
	let paragraphs = description.split(/\n\s*\n/).map(p => p.trim()).filter(p => p.length > 0);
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
	const resources = entries
		.filter(e => e.feature.type === FeatureType.HeroicResource)
		.map(e => ({ entry: e, gains: HeroLogic.getHeroicResources(hero).find(r => r.id === e.feature.id)?.gains ?? [] }));
	const others = entries.filter(e => e.feature.type !== FeatureType.HeroicResource);

	const groups = groupOrder
		.map(name => ({
			name: name,
			entries: others
				.filter(e => getGroup(hero, e.source) === name)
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
						<div className='phone-feature-name'>{r.entry.feature.name}<span className='phone-feature-meta'>how you gain it</span></div>
						{
							r.gains.map((g, n) => (
								<div key={n} className='phone-resource-gain'>
									<span>{g.trigger}</span>
									<span className='phone-resource-amount'>
										<b>+{g.value}</b>
										{g.frequency !== ResourceGainFrequency.AtWill ? <small>{g.frequency.toLowerCase()}</small> : null}
									</span>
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
									const meta = [ showSource ? e.source : null, e.level && e.level > 1 ? `level ${e.level}` : null ].filter(m => m !== null).join(' · ');
									const preview = getPreview(e.feature.description, g.name === 'Items');
									return (
										<button type='button' key={e.feature.id} className='phone-feature-row' onClick={() => props.onSelectFeature(e.feature)}>
											<div className='phone-feature-name'>{e.feature.name}{meta ? <span className='phone-feature-meta'>{meta}</span> : null}</div>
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
