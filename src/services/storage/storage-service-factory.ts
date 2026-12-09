import { ConnectionSettings } from '@/models/connection-settings';
import { LocalService } from '@/services/storage/local-service';
import { StorageService } from '@/services/storage/storage-service';
import { WarehouseService } from '@/services/storage/warehouse-service';

// FORK: table storage
import { FirebaseStorageService } from '@/table/firebase/firebase-storage-service';
import { TableConfig } from '@/table/table-config';

export class StorageServiceFactory {
	static fromConnectionSettings = (settings: ConnectionSettings): StorageService => {
		if (TableConfig.enabled) { return FirebaseStorageService.instance(); } // FORK: table storage
		if (settings.useManualWarehouse || settings.usePatreonWarehouse) {
			return new WarehouseService(settings);
		} else {
			return new LocalService();
		}
	};
};
