import { EllipsisOutlined, LeftOutlined } from '@ant-design/icons';
import { Button } from 'antd';
import { Hero } from '@/models/hero';
import { HeroLogic } from '@/logic/hero-logic';
import { HeroToken } from '@/components/panels/token/token';
import { getPinnedOwner } from '@/table/play/phone-layout';

interface Props {
	hero: Hero;
	onBack: () => void;
	onMenu: () => void;
}

/**
 * Back, who this is, and the menu that holds everything the upstream page keeps in its bars.
 */
export const PhoneTopBar = (props: Props) => {
	const owner = getPinnedOwner(props.hero.id);
	const description = HeroLogic.getHeroDescription(props.hero);

	return (
		<div className='phone-top-bar'>
			<Button className='phone-icon-button' type='text' icon={<LeftOutlined />} aria-label='All heroes' onClick={props.onBack} />
			<HeroToken hero={props.hero} size={30} />
			<div className='phone-top-bar-name'>
				<div className='phone-hero-name'>{props.hero.name || 'Unnamed Hero'}</div>
				<div className='phone-hero-description'>{owner ? `${owner} · ${description}` : description}</div>
			</div>
			<Button className='phone-icon-button' type='text' icon={<EllipsisOutlined />} aria-label='Menu' onClick={props.onMenu} />
		</div>
	);
};
