import { Alert, Button, Drawer, Flex, Popconfirm, Spin, message } from 'antd';
import { FirebaseStorageService, HeroHistory, HistoryEntry } from '@/fork/firebase/firebase-storage-service';
import { HistoryOutlined, UndoOutlined } from '@ant-design/icons';
import { Root, createRoot } from 'react-dom/client';
import { useEffect, useState } from 'react';
import { AppTheme } from '@/components/main/app-theme';
import { ButtonConfig } from '@/components/controls/button-group/button-group';
import { DataManager } from '@/contexts/data-context';
import { HeaderText } from '@/components/controls/header-text/header-text';
import { Hero } from '@/models/hero';
import { Modal } from '@/components/modals/modal/modal';
import { TableConfig } from '@/fork/table-config';

import './table-history-window.scss';

// Kept versions of heroes (see FirebaseStorageService's History region): a Restore button on the hero
// page, and a Restore Deleted Hero entry in the hero list's Add menu.

const errorText = (err: unknown) => err instanceof Error ? err.message : String(err);

const dayText = (id: string) => {
	const [ y, m, d ] = id.slice(0, 10).split('-').map(Number);
	return new Date(y, m - 1, d).toLocaleDateString(undefined, { weekday: 'short', year: 'numeric', month: 'short', day: 'numeric' });
};

// "150212" at the end of a deleted or restore entry's ID
const timeText = (id: string) => {
	const t = id.slice(-6);
	return /^\d{6}$/.test(t) ? `${t.slice(0, 2)}:${t.slice(2, 4)}` : '';
};

export const entryText = (entry: HistoryEntry) => {
	switch (entry.kind) {
		case 'deleted':
			return `Deleted on ${dayText(entry.id)} at ${timeText(entry.id)}`;
		case 'restore':
			return `Before a restore on ${dayText(entry.id)} at ${timeText(entry.id)}`;
		default:
			return `Before the changes of ${dayText(entry.id)}`;
	}
};

// The windows get a React root of their own, as the pin window does: the Add menu is a popover that
// closes on its own schedule, and the hero page's bar re-renders with every save.
let root: Root | null = null;

const openWindow = (content: (close: () => void) => React.ReactNode) => {
	if (!root) {
		const host = document.createElement('div');
		document.body.appendChild(host);
		root = createRoot(host);
	}
	// A new key each time it opens: a fresh list. Closing keeps the key, so the window slides away.
	const key = String(Date.now());
	const render = (open: boolean) => root?.render(
		<AppTheme>
			{/* Above the Add menu's popover (z-index 1030) */}
			<Drawer key={key} open={open} onClose={close} closeIcon={null} size={500} zIndex={1100}>
				<Modal content={content(close)} onClose={close} />
			</Drawer>
		</AppTheme>
	);
	const close = () => render(false);
	render(true);
};

export const TableHistory = {
	/** The hero page's Restore button (upstream's button bar), or nothing without table storage. */
	button: (hero: Hero, isSmall: boolean): ButtonConfig | null => {
		if (!TableConfig.enabled) {
			return null;
		}
		return {
			type: 'button',
			label: isSmall ? undefined : 'Restore',
			icon: <HistoryOutlined />,
			onClick: () => TableHistory.openHeroHistory(hero)
		};
	},

	openHeroHistory: (hero: Hero) => {
		openWindow(close => <HeroHistoryList hero={hero} onClose={close} />);
	},

	openDeletedHeroes: () => {
		openWindow(close => <DeletedHeroList onClose={close} />);
	}
};

/** The Add menu's entry, or nothing without table storage. */
export const TableRestoreDeletedButton = () => {
	if (!TableConfig.enabled) {
		return null;
	}
	return (
		<Button block={true} icon={<UndoOutlined />} onClick={TableHistory.openDeletedHeroes}>
			Restore a Deleted Hero
		</Button>
	);
};

const HeroHistoryList = (props: { hero: Hero, onClose: () => void }) => {
	const service = FirebaseStorageService.instance();
	const [ history, setHistory ] = useState<HeroHistory | null | undefined>(undefined);
	const [ error, setError ] = useState<string | null>(null);
	const [ busy, setBusy ] = useState<string | null>(null);

	useEffect(() => {
		service.getHeroHistory(props.hero.id)
			.then(setHistory)
			.catch(err => setError(errorText(err)));
	}, [ service, props.hero.id ]);

	const restore = async (entry: HistoryEntry) => {
		setBusy(entry.id);
		try {
			const hero = await service.prepareRestore(props.hero.id, entry.id);
			await DataManager.current!.saveHero(hero);
			message.success(`${hero.name || 'The hero'} is back as it was: ${entryText(entry).toLowerCase()}.`);
			props.onClose();
		} catch (err) {
			message.error(`Couldn't restore that version: ${errorText(err)}`);
			setBusy(null);
		}
	};

	const getContent = () => {
		if (error) {
			return <Alert type='error' title="Couldn't load the kept versions" description={error} />;
		}
		if (history === undefined) {
			return <Flex justify='center'><Spin /></Flex>;
		}
		if (!history || history.entries.length === 0) {
			return (
				<div className='ds-text dimmed-text'>
					Nothing kept yet. The first time this hero is changed on a day, its version from before
					the change is kept here.
				</div>
			);
		}
		return history.entries.map(entry => (
			<Flex key={entry.id} className='table-history-row' align='center' justify='space-between' gap={10}>
				<div style={{ minWidth: 0 }}>
					<div className='ds-text table-history-when'>{entryText(entry)}</div>
					<div className='ds-text dimmed-text table-history-what'>
						{[ entry.name || 'Unnamed Hero', entry.description ].filter(Boolean).join(' · ')}
					</div>
				</div>
				<Popconfirm
					title='Restore this version?'
					description="The hero's current version is kept here first, so this can be undone."
					okText='Restore'
					onConfirm={() => restore(entry)}
					zIndex={1200}
				>
					<Button loading={busy === entry.id} disabled={busy !== null && busy !== entry.id}>Restore</Button>
				</Popconfirm>
			</Flex>
		));
	};

	return (
		<div className='table-history-list'>
			<HeaderText level={1}>Restore {props.hero.name || 'this hero'}</HeaderText>
			<div className='ds-text dimmed-text'>
				A version is kept before the first change of each day, and before each restore.
			</div>
			{getContent()}
		</div>
	);
};

const DeletedHeroList = (props: { onClose: () => void }) => {
	const service = FirebaseStorageService.instance();
	const [ heroes, setHeroes ] = useState<HeroHistory[] | null>(null);
	const [ error, setError ] = useState<string | null>(null);
	const [ busy, setBusy ] = useState<string | null>(null);

	useEffect(() => {
		service.getDeletedHeroes()
			.then(list => setHeroes(list.sort((a, b) => (b.entries[0]?.id ?? '').localeCompare(a.entries[0]?.id ?? ''))))
			.catch(err => setError(errorText(err)));
	}, [ service ]);

	const restore = async (deleted: HeroHistory) => {
		setBusy(deleted.heroID);
		try {
			if (service.hasHero(deleted.heroID)) {
				throw new Error('It\'s already back in your list.');
			}
			const hero = await service.getHistoryVersion(deleted.heroID, deleted.entries[0].id);
			await DataManager.current!.saveHero(hero);
			service.markRestored(deleted.heroID);
			message.success(`${hero.name || 'The hero'} is back${hero.folder ? `, in ${hero.folder}` : ''}.`);
			props.onClose();
		} catch (err) {
			message.error(`Couldn't restore that hero: ${errorText(err)}`);
			setBusy(null);
		}
	};

	const getContent = () => {
		if (error) {
			return <Alert type='error' title="Couldn't load your deleted heroes" description={error} />;
		}
		if (!heroes) {
			return <Flex justify='center'><Spin /></Flex>;
		}
		if (heroes.length === 0) {
			return <div className='ds-text dimmed-text'>You have no deleted heroes to restore.</div>;
		}
		return heroes.map(h => (
			<Flex key={h.heroID} className='table-history-row' align='center' justify='space-between' gap={10}>
				<div style={{ minWidth: 0 }}>
					<div className='ds-text table-history-when'>{h.entries[0]?.name || h.name || 'Unnamed Hero'}</div>
					<div className='ds-text dimmed-text table-history-what'>
						{[ h.entries[0]?.description, h.entries[0] ? entryText(h.entries[0]) : null ].filter(Boolean).join(' · ')}
					</div>
				</div>
				<Button loading={busy === h.heroID} disabled={busy !== null && busy !== h.heroID} onClick={() => restore(h)}>
					Restore
				</Button>
			</Flex>
		));
	};

	return (
		<div className='table-history-list'>
			<HeaderText level={1}>Restore a deleted hero</HeaderText>
			<div className='ds-text dimmed-text'>
				Heroes you deleted, as they were when you deleted them. A restored hero goes back to its folder.
			</div>
			{getContent()}
		</div>
	);
};
