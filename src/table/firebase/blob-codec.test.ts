import { describe, expect, test } from 'vitest';
import { BlobCodec } from '@/table/firebase/blob-codec';

describe('BlobCodec', () => {
	test('round-trips JSON values', () => {
		const value = { name: 'Keth', nested: [ [ 1, 2 ], [ 3 ] ], text: 'árvíztűrő 🛡️', none: null };
		expect(BlobCodec.decode(BlobCodec.encode(value))).toEqual(value);
	});

	test('compresses repetitive hero-like data', () => {
		const value = { features: Array.from({ length: 500 }, (_, n) => ({ id: `feature-${n}`, description: 'Lorem ipsum dolor sit amet' })) };
		const json = JSON.stringify(value);
		expect(BlobCodec.encode(value).length).toBeLessThan(json.length / 5);
	});

	test('refuses values that would not fit in a Firestore document', () => {
		const noise = Array.from({ length: 400 * 1000 }, () => Math.random().toString(36).slice(2, 8)).join('');
		expect(() => BlobCodec.encode({ noise })).toThrow(/too large/);
	});
});
