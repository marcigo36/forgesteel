import { Navigate, useLocation, useParams } from 'react-router';
import { useFullSheet, usePhoneLayout } from '@/table/play/phone-layout';
import { ComponentProps } from 'react';
import { FloatButton } from 'antd';
import { HeroViewPage } from '@/components/pages/heroes/hero-view/hero-view-page';
import { MobileOutlined } from '@ant-design/icons';
import { PhoneHeroPage } from '@/table/play/phone-hero-page';
import { getNewHeroID } from '@/table/play/phone-layout';

type Props = ComponentProps<typeof HeroViewPage>;

/**
 * The hero sheet route: the table's phone sheet on phones, upstream's page everywhere else
 * (and on a phone, when the player asks for the full sheet).
 */
export const TableHeroViewPage = (props: Props) => {
	const isPhone = usePhoneLayout();
	const [ fullSheet, setFullSheet ] = useFullSheet();
	const { heroID } = useParams<{ heroID: string }>();
	const location = useLocation();

	// The hero was given a new ID when it was saved (its ID was already another player's): follow it
	const newID = heroID ? getNewHeroID(heroID) : null;
	if (heroID && newID) {
		return <Navigate to={location.pathname.replace(heroID, newID)} replace={true} />;
	}

	if (!isPhone) {
		return <HeroViewPage {...props} />;
	}

	if (fullSheet) {
		return (
			<>
				<HeroViewPage {...props} />
				<FloatButton
					icon={<MobileOutlined />}
					tooltip='Phone layout'
					style={{ insetInlineEnd: 16, bottom: 72 }}
					onClick={() => setFullSheet(false)}
				/>
			</>
		);
	}

	return <PhoneHeroPage {...props} onShowFullSheet={() => setFullSheet(true)} />;
};
