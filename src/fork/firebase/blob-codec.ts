import { gunzipSync, gzipSync, strFromU8, strToU8 } from 'fflate';

// Heroes, sourcebooks and sessions are stored in Firestore as gzipped JSON. A level 1 hero is already
// ~100 KB of JSON (it carries its whole class), and Firestore documents are capped at 1 MiB; gzip makes
// them ~6x smaller. Storing an opaque blob also sidesteps Firestore's limits on nested arrays and
// undefined values.

export const BLOB_FORMAT = 'gzip-json-1';

// Leave room under the 1 MiB document limit for the other fields
const MAX_BLOB_BYTES = 1000 * 1000;

export class BlobCodec {
	static encode = (value: unknown): Uint8Array => {
		const bytes = gzipSync(strToU8(JSON.stringify(value)));
		if (bytes.length > MAX_BLOB_BYTES) {
			throw new Error(`This is too large to save to the cloud (${Math.round(bytes.length / 1024)} KB compressed)`);
		}
		return bytes;
	};

	static decode = <T>(bytes: Uint8Array): T => {
		return JSON.parse(strFromU8(gunzipSync(bytes))) as T;
	};
};
