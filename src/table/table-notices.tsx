import { Button, notification } from 'antd';

// Sync notices raised outside React (by the storage service). They stay up until dismissed,
// because each one means the player has to do something.

const reloadButton = (
	<Button type='primary' size='small' onClick={() => location.reload()}>
		Reload
	</Button>
);

export class TableNotices {
	static changedElsewhere = (heroName: string) => {
		notification.warning({
			key: 'table-changed-elsewhere',
			title: 'Changed on another device',
			description: `${heroName} was changed on another device or tab. Reload to get the latest version; edits made here before reloading won't be saved.`,
			actions: reloadButton,
			duration: 0,
			placement: 'top'
		});
	};

	static conflictCopySaved = (heroName: string, copyName: string) => {
		notification.warning({
			key: `table-conflict-${heroName}`,
			title: 'Edits from two devices clashed',
			description: `Your changes to ${heroName} were made while another device changed it too. Nothing is lost: your version was saved as "${copyName}". Reload to see both.`,
			actions: reloadButton,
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
