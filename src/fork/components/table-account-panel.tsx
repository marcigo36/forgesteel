import { Avatar, Button, Flex, Modal, Space } from 'antd';
import { LogoutOutlined, UserOutlined } from '@ant-design/icons';
import { TableAiButton } from '@/fork/ai/table-ai';
import { TableAuth } from '@/fork/table-auth';
import { useState } from 'react';

/**
 * Replaces upstream's Connections settings (Patreon and Warehouse) in the table build.
 */
export const TableAccountPanel = () => {
	const user = TableAuth.currentUser;
	const [ signingOut, setSigningOut ] = useState(false);

	const onResult = (result: 'unsent' | 'not-cleared' | void) => {
		setSigningOut(false);
		if (result === 'unsent') {
			Modal.confirm({
				title: 'Some changes haven\'t been saved to the cloud yet',
				content: 'This device seems to be offline. Your changes are kept here and sent when it reconnects, but signing out now throws them away.',
				okText: 'Sign out anyway',
				okButtonProps: { danger: true },
				cancelText: 'Stay signed in',
				onOk: () => signOut(true)
			});
		}
		if (result === 'not-cleared') {
			Modal.warning({
				title: 'Couldn\'t sign out',
				content: 'This device\'s copy of your heroes couldn\'t be wiped, so you are still signed in. Close the app\'s other tabs and windows, then sign out again.',
				// However it's closed: Firestore is shut down until the page reloads
				afterClose: () => location.reload()
			});
		}
	};

	const signOut = (force = false) => {
		setSigningOut(true);
		TableAuth.signOut(force).then(onResult, err => {
			setSigningOut(false);
			Modal.error({ title: 'Couldn\'t sign out', content: err instanceof Error ? err.message : String(err) });
		});
	};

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
			<div className='ds-text'>
				Let your AI assistant (Claude, ChatGPT…) read and change your heroes while Forge Steel is open, through your own Tabwire relay.
			</div>
			<TableAiButton />
			<Button block={true} icon={<LogoutOutlined />} loading={signingOut} onClick={() => signOut()}>
				Sign out
			</Button>
			{
				(user.role === 'director' || user.role === 'admin') ?
					<div className='ds-text dimmed-text'>To pin other players' heroes to your list, use Add on the Heroes page.</div>
					: null
			}
		</Space>
	);
};
