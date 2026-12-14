import { Alert, Button, Drawer, Flex, Spin, Switch, message } from 'antd';
import { FirebaseStorageService, TableHeroSummary } from '@/fork/firebase/firebase-storage-service';
import { Root, createRoot } from 'react-dom/client';
import { useEffect, useState } from 'react';
import { AppTheme } from '@/components/main/app-theme';
import { HeaderText } from '@/components/controls/header-text/header-text';
import { HeroOverviewToken } from '@/components/panels/token/token';
import { Modal } from '@/components/modals/modal/modal';
import { PushpinOutlined } from '@ant-design/icons';
import { TableAuth } from '@/fork/table-auth';
import { TableConfig } from '@/fork/table-config';

import './table-pin-window.scss';

const isDirector = () => {
	if (!TableConfig.enabled) {
		return false;
	}
	const role = TableAuth.currentUser.role;
	return role === 'director' || role === 'admin';
};

interface Props {
	folder: string;
}

/**
 * The entry in the hero list's Add menu (directors and admins only): opens the window for pinning other
 * players' heroes into the folder being shown.
 */
export const TablePinButton = (props: Props) => {
	if (!isDirector()) {
		return null;
	}

	return (
		<Button block={true} icon={<PushpinOutlined />} onClick={() => openPinWindow(props.folder)}>
			Pin a Hero from the Table
		</Button>
	);
};

// The window gets a React root of its own: the Add menu it's opened from is a popover, which unmounts and
// closes on its own schedule. (A click in the window counts as outside the popover, so that closes it.)
let root: Root | null = null;

const openPinWindow = (folder: string) => {
	if (!root) {
		const host = document.createElement('div');
		document.body.appendChild(host);
		root = createRoot(host);
	}
	// A new key each time it opens: a fresh list. Closing keeps the key, so the window slides away.
	const key = String(Date.now());
	const close = () => root?.render(<AppTheme><PinDrawer key={key} open={false} folder={folder} onClose={close} /></AppTheme>);
	root.render(<AppTheme><PinDrawer key={key} open={true} folder={folder} onClose={close} /></AppTheme>);
};

const PinDrawer = (props: { open: boolean, folder: string, onClose: () => void }) => {
	return (
		// Above the Add menu's popover (z-index 1030), which closes as soon as the window is used
		<Drawer open={props.open} onClose={props.onClose} closeIcon={null} size={500} zIndex={1100}>
			<Modal content={<TablePinList folder={props.folder} />} onClose={props.onClose} />
		</Drawer>
	);
};

/**
 * Every other player's heroes, by player, each with a switch to pin it (into the given folder) or unpin it.
 * Pinned heroes show in the director's hero list with the player's name on them.
 */
const TablePinList = (props: Props) => {
	const service = FirebaseStorageService.instance();
	const [ heroes, setHeroes ] = useState<TableHeroSummary[] | null>(null);
	const [ error, setError ] = useState<string | null>(null);

	useEffect(() => {
		service.listTableHeroes()
			.then(setHeroes)
			.catch(err => setError(err instanceof Error ? err.message : String(err)));
	}, [ service ]);

	const setPinned = (id: string, pinned: boolean) => {
		if (pinned) {
			service.pin(id, props.folder)
				// Not pinned after all (deleted meanwhile, or switched off again): show how things stand
				.then(ok => ok ? null : service.listTableHeroes().then(setHeroes))
				.catch(err => {
					setHeroes(list => (list ?? []).map(h => h.id === id ? { ...h, pinned: false } : h));
					message.error(`Couldn't pin that hero: ${err instanceof Error ? err.message : String(err)}`);
				});
		} else {
			service.unpin(id);
		}
		setHeroes(list => (list ?? []).map(h => h.id === id ? { ...h, pinned: pinned } : h));
	};

	const getContent = () => {
		if (error) {
			return <Alert type='error' title="Couldn't load the table's heroes" description={error} />;
		}

		if (!heroes) {
			return <Flex justify='center'><Spin /></Flex>;
		}

		if (heroes.length === 0) {
			return <div className='ds-text dimmed-text'>No other player has a hero yet.</div>;
		}

		// Grouped by email: two players can have the same display name
		const owners = [ ...new Set(heroes.map(h => h.ownerEmail)) ];

		return owners.map(owner => (
			<div key={owner}>
				<HeaderText>{heroes.find(h => h.ownerEmail === owner)?.ownerName}</HeaderText>
				{
					heroes.filter(h => h.ownerEmail === owner).map(h => (
						<Flex key={h.id} className='table-pin-row' align='center' justify='space-between' gap={10}>
							<Flex align='center' gap={10} style={{ minWidth: 0 }}>
								{h.overview ? <HeroOverviewToken hero={h.overview} size={30} /> : null}
								<div style={{ minWidth: 0 }}>
									<div className='ds-text table-pin-name'>{h.name || 'Unnamed Hero'}</div>
									{h.description ? <div className='ds-text dimmed-text table-pin-description'>{h.description}</div> : null}
								</div>
							</Flex>
							<Switch checked={h.pinned} onChange={value => setPinned(h.id, value)} aria-label={`Pin ${h.name}`} />
						</Flex>
					))
				}
			</div>
		));
	};

	const pinnedCount = heroes?.filter(h => h.pinned).length ?? 0;

	return (
		<div className='table-pin-list'>
			<HeaderText level={1}>Pin a hero</HeaderText>
			<div className='ds-text dimmed-text'>
				Pinned heroes join your <b>{props.folder || 'Heroes'}</b> folder. You can play and change them; their player sees your changes straight away.
				{heroes && heroes.length > 0 ? ` ${pinnedCount} pinned.` : null}
			</div>
			{getContent()}
		</div>
	);
};
