import { Alert, Button, Flex, Spin } from 'antd';
import { ReactNode, useEffect, useState } from 'react';
import { TableAuth, TableAuthState } from '@/table/table-auth';
import { GoogleOutlined } from '@ant-design/icons';
import { LogoPanel } from '@/components/panels/logo/logo-panel';
import { TableConfig } from '@/table/table-config';
import { installStatusTint } from '@/table/status-tint';

import './table-gate.scss';

interface Props {
	children: ReactNode;
}

/**
 * Shows its children only to a signed-in member of the table. In a build without a Firebase
 * configuration it does nothing, so the app runs as plain local-only Forge Steel.
 */
// The iOS home-screen status bar colour, on every screen (see status-tint.ts)
installStatusTint();

export const TableGate = (props: Props) => {
	if (!TableConfig.enabled) {
		return props.children;
	}

	return <TableGateInner>{props.children}</TableGateInner>;
};

const TableGateInner = (props: Props) => {
	const [ state, setState ] = useState<TableAuthState>({ status: 'loading' });
	const [ signingIn, setSigningIn ] = useState<boolean>(false);
	const [ signInError, setSignInError ] = useState<string | null>(null);

	const switchAccount = () => {
		TableAuth.signOut(true).then(result => {
			if (result === 'not-cleared') {
				setSignInError('This device\'s offline copy couldn\'t be wiped. Close the app\'s other tabs and windows, then try again.');
				// Firestore is shut down: reload once the message has been read
				setTimeout(() => location.reload(), 6000);
			}
		}, err => setSignInError(err instanceof Error ? err.message : String(err)));
	};

	useEffect(() => {
		document.body.classList.add('table-build');
		return TableAuth.watch(setState);
	}, []);

	// The gate goes away once the app has loaded; after that, an account change reloads the page
	const memberUID = state.status === 'member' ? state.user.uid : null;
	useEffect(() => {
		if (memberUID) {
			TableAuth.reloadOnAccountChange(memberUID);
		}
	}, [ memberUID ]);

	if (state.status === 'member') {
		return props.children;
	}

	const signIn = () => {
		setSigningIn(true);
		setSignInError(null);
		TableAuth.signIn()
			.catch(err => {
				const code = (err as { code?: string }).code;
				if (code !== 'auth/popup-closed-by-user' && code !== 'auth/cancelled-popup-request') {
					setSignInError(err instanceof Error ? err.message : String(err));
				}
			})
			.finally(() => setSigningIn(false));
	};

	const getContent = () => {
		switch (state.status) {
			case 'loading':
				return <Spin size='large' />;
			case 'signed-out':
				return (
					<>
						<div className='table-gate-text'>Sign in with your Google account to get to your heroes on any device.</div>
						<Button type='primary' size='large' block={true} icon={<GoogleOutlined />} loading={signingIn} onClick={signIn}>
							Sign in with Google
						</Button>
						{signInError ? <Alert type='error' showIcon={true} title={signInError} /> : null}
					</>
				);
			case 'denied':
				return (
					<>
						<Alert
							type='warning'
							showIcon={true}
							title='Not on the list'
							description={`${state.email} isn't a member of this table. Ask the person who runs it to add you, then sign in again.`}
						/>
						<Button block={true} onClick={switchAccount}>Use a different account</Button>
						{signInError ? <Alert type='error' showIcon={true} title={signInError} /> : null}
					</>
				);
			case 'error':
				return (
					<>
						<Alert type='error' showIcon={true} title='Something went wrong' description={state.message} />
						<Button block={true} onClick={() => location.reload()}>Try again</Button>
					</>
				);
		}
	};

	return (
		<div className='table-gate'>
			<Flex className='table-gate-card' vertical={true} align='center' gap={15}>
				<LogoPanel />
				{getContent()}
			</Flex>
		</div>
	);
};
