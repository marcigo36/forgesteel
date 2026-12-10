import { Avatar, Button, Divider, Flex, Space } from 'antd';
import { LogoutOutlined, UserOutlined } from '@ant-design/icons';
import { TableAuth } from '@/table/table-auth';
import { TablePinsPanel } from '@/table/components/table-pins-panel';

/**
 * Replaces upstream's Connections settings (Patreon and Warehouse) in the table build.
 */
export const TableAccountPanel = () => {
	const user = TableAuth.currentUser;

	return (
		<Space orientation='vertical' style={{ width: '100%' }}>
			<Flex align='center' gap={10}>
				<Avatar src={user.photoURL ?? undefined} icon={<UserOutlined />} />
				<Flex vertical={true} style={{ flex: '1 1 0', minWidth: 0 }}>
					<div className='ds-text'>{user.name}</div>
					<div className='ds-text dimmed-text'>{user.email} · {user.role}</div>
				</Flex>
			</Flex>
			<div className='ds-text'>
				Your heroes, homebrew and session are saved to the table's cloud storage, so they're on every device you sign in on.
			</div>
			<Button block={true} icon={<LogoutOutlined />} onClick={() => TableAuth.signOut()}>
				Sign out
			</Button>
			{
				(user.role === 'director' || user.role === 'admin') ?
					<>
						<Divider style={{ margin: '6px 0' }}>Pinned heroes</Divider>
						<TablePinsPanel />
					</>
					: null
			}
		</Space>
	);
};
