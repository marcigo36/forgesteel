import { Alert, Flex, Spin, Switch, message } from 'antd';
import { FirebaseStorageService, TableHeroSummary } from '@/table/firebase/firebase-storage-service';
import { useEffect, useState } from 'react';
import { HeaderText } from '@/components/controls/header-text/header-text';

/**
 * For directors and admins: every other player's heroes, to pin to (or unpin from) their own hero list.
 * Pinned heroes show in a "Pinned: <owner>" folder, and can be used and changed like their own.
 */
export const TablePinsPanel = () => {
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
			service.pin(id)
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

	return (
		<div className='table-pins-panel'>
			<div className='ds-text dimmed-text'>
				Pinned heroes appear in your hero list, in a folder for each player. You can play and change them; their owner sees your changes at once.
			</div>
			{
				owners.map(owner => (
					<div key={owner}>
						<HeaderText level={2}>{heroes.find(h => h.ownerEmail === owner)?.ownerName}</HeaderText>
						{
							heroes.filter(h => h.ownerEmail === owner).map(h => (
								<Flex key={h.id} align='center' justify='space-between' gap={10} style={{ minHeight: 40 }}>
									<div className='ds-text'>{h.name || 'Unnamed hero'}</div>
									<Switch checked={h.pinned} onChange={value => setPinned(h.id, value)} aria-label={`Pin ${h.name}`} />
								</Flex>
							))
						}
					</div>
				))
			}
		</div>
	);
};
