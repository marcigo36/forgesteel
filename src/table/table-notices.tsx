import { Button, ConfigProvider, message, notification } from 'antd';
import { AppTheme } from '@/components/main/app-theme';
import { TableConfig } from '@/table/table-config';

// Sync notices raised outside React (by the storage service). Most stay up until dismissed,
// because each one means the player has to do something.

// Notices shown this way are drawn outside the app's React tree; this gives them the app's theme
// (light or dark), as upstream's own notices have
// (only in the table build: elsewhere this file is loaded but must change nothing)
if (TableConfig.enabled) {
	ConfigProvider.config({ holderRender: children => <AppTheme>{children}</AppTheme> });
}

const reloadButton = (
	<Button type='primary' size='small' onClick={() => location.reload()}>
		Reload
	</Button>
);

export class TableNotices {
	// Each notice is keyed by what it's about (a hero's ID), so notices about two heroes don't replace each other
	static changedElsewhere = (heroName: string, id = heroName) => {
		notification.warning({
			key: `table-changed-elsewhere-${id}`,
			title: 'Changed on another device',
			description: `${heroName} was changed on another device or tab. Reload to get the latest version; edits made here before reloading won't be saved.`,
			actions: reloadButton,
			duration: 0,
			placement: 'top'
		});
	};

	static conflictCopySaved = (heroName: string, copyName: string, id = heroName) => {
		notification.warning({
			key: `table-conflict-${id}`,
			title: 'Edits from two devices clashed',
			description: `Your changes to ${heroName} were made on a version from before someone else's change. Nothing is lost: your version was saved as "${copyName}", next to the current ${heroName}.`,
			duration: 0,
			placement: 'top'
		});
	};

	static heroFileAlreadyAtTable = (heroName: string, copyName: string, id = heroName) => {
		notification.info({
			key: `table-id-taken-${id}`,
			title: `${heroName} is already at the table`,
			description: `This hero file was already imported, by someone else or on another of your devices. Your import was saved as "${copyName}".`,
			duration: 0,
			placement: 'top'
		});
	};

	// A one-line message at the very top: the change itself is already on screen, and must not be covered
	static changedBy = (heroName: string, byName: string, id = heroName) => {
		message.info({ key: `table-changed-by-${id}`, content: `${byName} changed ${heroName}`, duration: 3 });
	};

	static pinnedHeroDeleted = (heroName: string, id = heroName) => {
		notification.info({
			key: `table-pinned-deleted-${id}`,
			title: `${heroName} was deleted`,
			description: 'Its owner deleted this hero, so it is no longer pinned.',
			duration: 0,
			placement: 'top'
		});
	};

	static saveFailed = (what: string, err: unknown) => {
		notification.error({
			key: `table-save-failed-${what}`,
			title: `Couldn't save ${what} to the cloud`,
			description: err instanceof Error ? err.message : String(err),
			duration: 0,
			placement: 'top'
		});
	};
};
