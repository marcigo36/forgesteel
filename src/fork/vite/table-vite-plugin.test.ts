import { describe, expect, test } from 'vitest';
import { removeAnalytics, swapTouchIcon } from '@/fork/vite/table-vite-plugin';
import { readFileSync } from 'node:fs';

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

describe('swapTouchIcon', () => {
	const html = readFileSync('index.html', 'utf8');

	test('points the home-screen icon at ours, which exists', () => {
		const result = swapTouchIcon(html);
		expect(result).toContain('href="/fork/apple-touch-icon.png"');
		expect(result).not.toContain('href="/apple-touch-icon.png"');
		expect(readFileSync('public/fork/apple-touch-icon.png').length).toBeGreaterThan(0);
	});

	test('stops the build if upstream moves its icon', () => {
		const moved = html.replace('href="/apple-touch-icon.png"', 'href="/icons/apple-touch-icon.png"');
		expect(() => swapTouchIcon(moved)).toThrow(/apple-touch-icon/);
	});
});
