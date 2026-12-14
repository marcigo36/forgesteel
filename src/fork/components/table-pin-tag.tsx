import { PushpinOutlined } from '@ant-design/icons';
import { Tag } from 'antd';
import { getPinnedOwner } from '@/fork/play/phone-layout';

interface Props {
	heroID: string;
}

/**
 * On a hero's card: the player's name, if it's another player's hero that the director has pinned.
 */
export const TablePinTag = (props: Props) => {
	const owner = getPinnedOwner(props.heroID);
	return owner ? <Tag variant='outlined' icon={<PushpinOutlined />}>{owner}</Tag> : null;
};
