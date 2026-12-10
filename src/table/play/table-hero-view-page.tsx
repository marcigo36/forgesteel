import { useFullSheet, usePhoneLayout } from '@/table/play/phone-layout';
import { ComponentProps } from 'react';
import { FloatButton } from 'antd';
import { HeroViewPage } from '@/components/pages/heroes/hero-view/hero-view-page';
import { MobileOutlined } from '@ant-design/icons';
import { PhoneHeroPage } from '@/table/play/phone-hero-page';

type Props = ComponentProps<typeof HeroViewPage>;

/**
 * The hero sheet route: the table's phone sheet on phones, upstream's page everywhere else
 * (and on a phone, when the player asks for the full sheet).
 */
export const TableHeroViewPage = (props: Props) => {
	const isPhone = usePhoneLayout();
	const [ fullSheet, setFullSheet ] = useFullSheet();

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
