import { describe, expect, test } from 'vitest';
import { readFileSync } from 'node:fs';
import { removeAnalytics } from '@/table/vite/table-vite-plugin';

describe('removeAnalytics', () => {
	const html = readFileSync('index.html', 'utf8');

	test('upstream\'s index.html has the analytics tag we remove', () => {
		expect(html).toContain('googletagmanager');
	});

	test('removes the tag and leaves a do-nothing gtag, which upstream calls on every hero save', () => {
		const result = removeAnalytics(html);
		expect(result).not.toContain('googletagmanager');
		expect(result).toContain('window.gtag = function () {};');
		expect(result.indexOf('window.gtag')).toBeLessThan(result.indexOf('</head>'));
	});

	test('stops the build if upstream rewords the tag', () => {
		const reworded = html.replace('<!-- Google tag (gtag.js) -->', '<!-- Analytics -->');
		expect(() => removeAnalytics(reworded)).toThrow(/analytics tag/);
	});
});
