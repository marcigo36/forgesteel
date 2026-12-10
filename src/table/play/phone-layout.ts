import { FirebaseStorageService } from '@/table/firebase/firebase-storage-service';
import { TableConfig } from '@/table/table-config';
import { useMediaQuery } from '@/hooks/use-media-query';
import { useState } from 'react';

/**
 * Phones get the table's own hero sheet. Tablets keep upstream's layout, which works well there.
 */
export const usePhoneLayout = () => useMediaQuery('(max-width: 600px)');

const FULL_SHEET_KEY = 'forgesteel-table-full-sheet';

/**
 * Whether the player has switched to upstream's full sheet on their phone. Remembered per device.
 */
export const useFullSheet = (): [ boolean, (value: boolean) => void ] => {
	const [ value, setValue ] = useState<boolean>(() => localStorage.getItem(FULL_SHEET_KEY) === 'true');
	return [
		value,
		(next: boolean) => {
			localStorage.setItem(FULL_SHEET_KEY, String(next));
			setValue(next);
		}
	];
};

/**
 * The owner's name, if this is another player's hero that the signed-in director has pinned.
 */
export const getPinnedOwner = (heroID: string): string | null => {
	return TableConfig.enabled ? FirebaseStorageService.instance().pinnedOwner(heroID) : null;
};

/**
 * The new ID of a hero whose ID turned out to be another player's when it was first saved.
 */
export const getNewHeroID = (heroID: string): string | null => {
	return TableConfig.enabled ? FirebaseStorageService.instance().newIDOf(heroID) : null;
};
