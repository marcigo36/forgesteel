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
