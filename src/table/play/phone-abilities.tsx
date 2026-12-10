import { Pill, ResourcePill } from '@/components/controls/pill/pill';
import { Ability } from '@/models/ability';
import { AbilityData } from '@/data/ability-data';
import { AbilityLogic } from '@/logic/ability-logic';
import { AbilityUsage } from '@/enums/ability-usage';
import { Collections } from '@/utils/collections';
import { FeatureType } from '@/enums/feature-type';
import { HeaderText } from '@/components/controls/header-text/header-text';
import { Hero } from '@/models/hero';
import { HeroLogic } from '@/logic/hero-logic';
import { Sourcebook } from '@/models/sourcebook';
import { useOptions } from '@/contexts/data-context';

export interface AbilityGroup {
	key: string;
	title: string;
	short: string;
	abilities: Ability[];
}

/**
 * The hero's abilities in turn order: what you can do with your main action, maneuver, move,
 * then what you can do off your turn.
 */
export const useAbilityGroups = (hero: Hero | undefined, sourcebooks: Sourcebook[]): AbilityGroup[] => {
	const options = useOptions();
	if (!hero) {
		return [];
	}
	const all = HeroLogic.getAbilities(hero, sourcebooks, options.shownStandardAbilities).map(a => a.ability);
	const byUsage = (...usages: AbilityUsage[]) => all.filter(a => usages.includes(a.type.usage));

	const groups: AbilityGroup[] = [
		{ key: 'main', title: 'Main Actions', short: 'Main', abilities: byUsage(AbilityUsage.MainAction) },
		{ key: 'maneuver', title: 'Maneuvers', short: 'Maneuver', abilities: byUsage(AbilityUsage.Maneuver) },
		{ key: 'move', title: 'Move Actions', short: 'Move', abilities: byUsage(AbilityUsage.Move) },
		{ key: 'trigger', title: 'Triggered Actions', short: 'Triggered', abilities: byUsage(AbilityUsage.Trigger) },
		{
			key: 'free',
			title: 'Free Strikes',
			short: 'Free strike',
			abilities: [
				HeroLogic.applyAbilityCustomization(hero, AbilityData.freeStrikeMelee),
				HeroLogic.applyAbilityCustomization(hero, AbilityData.freeStrikeRanged),
				...all.filter(a => a.type.freeStrike)
			]
		},
		{ key: 'other', title: 'Other Abilities', short: 'Other', abilities: byUsage(AbilityUsage.Other, AbilityUsage.NoAction) }
	];

	return groups.filter(g => g.abilities.length > 0);
};

// As upstream's ability card works it out: cost modifiers from features apply to matching keywords
const getCost = (ability: Ability, hero: Hero): number | 'signature' => {
	if (ability.cost === 'signature') {
		return 'signature';
	}
	if (ability.cost <= 0) {
		return ability.cost;
	}
	const keywords = AbilityLogic.getKeywords(ability, hero);
	const modifier = HeroLogic.getFeatures(hero)
		.map(f => f.feature)
		.filter(f => f.type === FeatureType.AbilityCost)
		.filter(f => f.data.keywords.every(k => keywords.includes(k)))
		.reduce((sum, f) => sum + f.data.modifier, 0);
	return Math.max(ability.cost + modifier, 1);
};

interface ItemProps {
	ability: Ability;
	hero: Hero;
	onSelect: (ability: Ability) => void;
}

export const PhoneAbility = (props: ItemProps) => {
	const cost = getCost(props.ability, props.hero);
	const resource = Collections.sum(HeroLogic.getHeroicResources(props.hero), r => r.value);
	const distance = props.ability.distance.map(d => AbilityLogic.getDistance(d, props.ability, props.hero)).join(' or ');
	// Distance and target, once each ("Self · Self" reads as a mistake)
	const meta = [ ...new Set([ distance, props.ability.target ].filter(x => !!x)) ].join(' · ');

	return (
		<button type='button' className='phone-ability' onClick={() => props.onSelect(props.ability)}>
			<div className='phone-ability-head'>
				<div className='phone-ability-name'>{props.ability.name}</div>
				{
					cost === 'signature' ?
						<Pill>Signature</Pill>
						:
						cost > 0 ? <ResourcePill value={cost} repeatable={props.ability.repeatable} satisfied={cost <= resource} /> : null
				}
			</div>
			{meta ? <div className='phone-ability-meta'>{meta}</div> : null}
			{props.ability.type.trigger ? <div className='phone-ability-trigger'>{props.ability.type.trigger}</div> : null}
		</button>
	);
};

interface GroupProps {
	group: AbilityGroup;
	hero: Hero;
	onSelect: (ability: Ability) => void;
}

export const PhoneAbilityGroup = (props: GroupProps) => {
	return (
		<section className='phone-section' data-section={props.group.key}>
			<HeaderText className='phone-section-title'>{props.group.title}</HeaderText>
			<div className='phone-ability-list'>
				{props.group.abilities.map(a => <PhoneAbility key={a.id} ability={a} hero={props.hero} onSelect={props.onSelect} />)}
			</div>
		</section>
	);
};
