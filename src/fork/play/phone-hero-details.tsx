import { Flex, Statistic, Tag } from 'antd';
import { Characteristic } from '@/enums/characteristic';
import { DamageModifierType } from '@/enums/damage-modifier-type';
import { FormatLogic } from '@/logic/format-logic';
import { HeaderText } from '@/components/controls/header-text/header-text';
import { Hero } from '@/models/hero';
import { HeroLogic } from '@/logic/hero-logic';
import { HeroModalType } from '@/enums/hero-modal-type';
import { RollModifierMarker } from '@/components/controls/roll-modifier-marker/roll-modifier-marker';
import { RollModifierPanel } from '@/components/panels/roll-modifier-panel/roll-modifier-panel';
import { RollType } from '@/enums/roll-type';
import { RulesPage } from '@/enums/rules-page';
import { Sourcebook } from '@/models/sourcebook';
import { StatsRow } from '@/components/panels/stats-row/stats-row';

interface Props {
	hero: Hero;
	sourcebooks: Sourcebook[];
	onSelectCharacteristic: (characteristic: Characteristic) => void;
	onShowState: (type: HeroModalType) => void;
	onShowReference: (page: RulesPage) => void;
}

const characteristics = [ Characteristic.Might, Characteristic.Agility, Characteristic.Reason, Characteristic.Intuition, Characteristic.Presence ];

/**
 * Characteristics (tap to roll a test), then what tests and the rules ask about: statistics, skills,
 * languages, immunities. Built from upstream's StatsRow and antd Statistic, as on the desktop sheet.
 */
export const PhoneCharacteristics = (props: Props) => {
	const potencyResistances = HeroLogic.getPotencyResistances(props.hero);
	const getRollModifiers = (ch: Characteristic) => HeroLogic.getRollModifiers(props.hero)
		.filter(f => f.data.rollType === RollType.Test)
		.filter(f => f.data.characteristics.includes(ch))
		.map(m => m.data.modifier);

	return (
		<Flex gap={6} className='phone-characteristics'>
			{
				characteristics.map(ch => {
					const rollModifiers = getRollModifiers(ch);
					const potencyResistance = potencyResistances.get(ch) || 0;
					return (
						<StatsRow
							key={ch}
							onClick={() => props.onSelectCharacteristic(ch)}
							style={{ flex: '1 1 0' }}
						>
							<Statistic
								title={<>{ch.substring(0, 3)}{rollModifiers.length > 0 ? <RollModifierMarker modifier={rollModifiers[0]} multiple={rollModifiers.length > 1} /> : null}</>}
								value={HeroLogic.getCharacteristic(props.hero, ch)}
								suffix={potencyResistance ? `+${potencyResistance}` : undefined}
							/>
						</StatsRow>
					);
				})
			}
		</Flex>
	);
};

export const PhoneHeroDetails = (props: Props) => {
	const hero = props.hero;
	const size = HeroLogic.getSize(hero);
	const speed = HeroLogic.getSpeed(hero);
	const saveBonus = HeroLogic.getSaveBonus(hero);
	const skills = HeroLogic.getSkills(hero, props.sourcebooks);
	const languages = HeroLogic.getLanguages(hero, props.sourcebooks);
	const damageModifiers = HeroLogic.getDamageModifiers(hero);
	const immunities = damageModifiers.filter(dm => dm.modifierType === DamageModifierType.Immunity);
	const weaknesses = damageModifiers.filter(dm => dm.modifierType === DamageModifierType.Weakness);
	const conditionImmunities = HeroLogic.getConditionImmunities(hero);
	const rollModifiers = HeroLogic.getRollModifiers(hero);

	const skillGroups = new Map<string, string[]>();
	skills.forEach(s => skillGroups.set(s.list, [ ...(skillGroups.get(s.list) || []), s.name ]));

	return (
		<>
			<section className='phone-section' data-section='stats'>
				<HeaderText className='phone-section-title'>Characteristics</HeaderText>
				<PhoneCharacteristics {...props} />
				<div className='phone-hint'>Tap a characteristic to roll a test</div>
				<StatsRow caption='Statistics'>
					<Statistic title='Size' value={size.value} suffix={size.mod || undefined} />
					<Statistic title='Speed' value={speed.value} />
					<Statistic title='Disengage' value={HeroLogic.getDisengage(hero)} />
					<Statistic title='Stability' value={HeroLogic.getStability(hero)} />
					<Statistic title='Save' value={HeroLogic.getSaveThreshold(hero)} suffix={saveBonus > 0 ? `+${saveBonus}` : (saveBonus < 0 ? `${saveBonus}` : '+')} />
				</StatsRow>
				<StatsRow caption='Progress ›' onClick={() => props.onShowState(HeroModalType.Resources)}>
					<Statistic title='Victories' value={hero.state.victories} />
					<Statistic title='XP' value={hero.state.xp} />
					<Statistic title='Renown' value={HeroLogic.getRenown(hero)} />
					<Statistic title='Wealth' value={HeroLogic.getWealth(hero)} />
				</StatsRow>
				{speed.modes.length > 0 ? <div className='ds-text dimmed-text'>Speed: {FormatLogic.getSpeedModes(speed.modes).toLowerCase()}</div> : null}
			</section>
			<section className='phone-section' data-section='skills'>
				<div className='clickable' onClick={() => props.onShowReference(RulesPage.Skills)}>
					<HeaderText className='phone-section-title'>Skills ›</HeaderText>
					{
						skills.length === 0 ?
							<div className='ds-text dimmed-text'>None</div>
							:
							[ ...skillGroups.entries() ].map(([ list, names ]) => (
								<div key={list} className='phone-tag-group'>
									<div className='phone-tag-group-label'>{list}</div>
									<Flex wrap={true} gap={4}>{names.map(n => <Tag key={n} variant='filled'>{n}</Tag>)}</Flex>
								</div>
							))
					}
				</div>
				<div className='phone-tag-group clickable' onClick={() => props.onShowReference(RulesPage.Languages)}>
					<div className='phone-tag-group-label'>Languages ›</div>
					<Flex wrap={true} gap={4}>{languages.length > 0 ? languages.map(l => <Tag key={l.name} variant='filled'>{l.name}</Tag>) : <span className='ds-text dimmed-text'>None</span>}</Flex>
				</div>
				{
					(immunities.length + weaknesses.length + conditionImmunities.length) > 0 ?
						<div className='phone-tag-group'>
							<div className='phone-tag-group-label'>Immunities &amp; weaknesses</div>
							<Flex wrap={true} gap={4}>
								{immunities.map(dm => <Tag key={`i-${dm.damageType}`} color='success'>{dm.damageType} immunity {dm.value}</Tag>)}
								{weaknesses.map(dm => <Tag key={`w-${dm.damageType}`} color='error'>{dm.damageType} weakness {dm.value}</Tag>)}
								{conditionImmunities.map(c => <Tag key={`c-${c}`} color='success'>Can't be {c.toLowerCase()}</Tag>)}
							</Flex>
						</div>
						: null
				}
				{
					rollModifiers.length > 0 ?
						<div className='phone-tag-group'>
							<div className='phone-tag-group-label'>Roll modifiers</div>
							{rollModifiers.map(f => <RollModifierPanel key={f.id} modifier={f} />)}
						</div>
						: null
				}
			</section>
		</>
	);
};
