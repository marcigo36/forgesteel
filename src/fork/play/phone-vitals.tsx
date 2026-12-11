import { ConditionLogic } from '@/logic/condition-logic';
import { Hero } from '@/models/hero';
import { HeroLogic } from '@/logic/hero-logic';
import { HeroModalType } from '@/enums/hero-modal-type';
import { Tag } from 'antd';

interface Props {
	hero: Hero;
	onShowState: (type: HeroModalType) => void;
}

/**
 * What a player checks between every action: stamina, recoveries, heroic resource, surges, conditions.
 * Always on screen. Tapping opens upstream's Vitals or Resources window, where they're changed.
 */
export const PhoneVitals = (props: Props) => {
	const hero = props.hero;
	const staminaMax = HeroLogic.getStamina(hero);
	const stamina = staminaMax - hero.state.staminaDamage;
	const recoveriesMax = HeroLogic.getRecoveries(hero);
	const recoveries = recoveriesMax - hero.state.recoveriesUsed;
	const state = HeroLogic.getCombatState(hero);
	const resources = HeroLogic.getHeroicResources(hero);
	const conditions = hero.state.conditions;

	const showVitals = () => props.onShowState(HeroModalType.Vitals);
	// The same Vitals window, opened on its Recoveries side (HeroModalType.Recoveries is ours)
	const showRecoveries = () => props.onShowState(HeroModalType.Recoveries);
	const showResources = () => props.onShowState(HeroModalType.Resources);

	const staminaTone = (state === 'dying' || state === 'dead') ? 'danger' : (state === 'winded' ? 'warning' : '');
	const staminaPercent = staminaMax > 0 ? Math.max(0, Math.min(100, 100 * stamina / staminaMax)) : 0;

	const resourceTiles = [
		...resources.map(r => (
			<button type='button' key={r.id} className={r.value < 0 ? 'phone-vital warning' : 'phone-vital'} onClick={showResources}>
				<div className='phone-vital-label'>{r.name}</div>
				<div className='phone-vital-value'>{r.value}</div>
			</button>
		)),
		<button type='button' key='surges' className='phone-vital' onClick={showResources}>
			<div className='phone-vital-label'>Surges</div>
			<div className='phone-vital-value'>{hero.state.surges}</div>
		</button>
	];

	const conditionRow = (conditions.length > 0) || (state === 'dying') || (state === 'dead') ?
		<div className='phone-conditions' onClick={showVitals}>
			{state === 'dying' ? <Tag color='error'>Dying</Tag> : null}
			{state === 'dead' ? <Tag color='error'>Dead</Tag> : null}
			{conditions.map(c => <Tag key={c.id} color='warning'>{ConditionLogic.getName(c)}{c.ends ? <span className='phone-condition-ends'> · {c.ends}</span> : null}</Tag>)}
		</div>
		: null;

	return (
		<div className='phone-vitals'>
			<div className='phone-vitals-row'>
				<button type='button' className={`phone-vital stamina ${staminaTone}`} onClick={showVitals}>
					<div className='phone-vital-label'>Stamina{state === 'winded' ? ' · winded' : ''}</div>
					<div className='phone-vital-value'>
						{stamina}<span className='phone-vital-max'>/{staminaMax}</span>
						{hero.state.staminaTemp > 0 ? <span className='phone-vital-temp'>+{hero.state.staminaTemp}</span> : null}
					</div>
					<div className='phone-stamina-bar'><div style={{ width: `${staminaPercent}%` }} /></div>
				</button>
				<button type='button' className='phone-vital' onClick={showRecoveries}>
					<div className='phone-vital-label'>Recov.</div>
					<div className='phone-vital-value'>{recoveries}<span className='phone-vital-max'>/{recoveriesMax}</span></div>
				</button>
				{resourceTiles}
			</div>
			{conditionRow}
		</div>
	);
};
