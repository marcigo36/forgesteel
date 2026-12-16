import type { Plugin } from 'vite';

/**
 * Build tweaks for the table build, kept out of upstream's vite.config.ts. They apply when the
 * Firebase settings are present (from .env.local or the environment), as the app's own table features do.
 *
 * - Removes upstream's Google Analytics tag: the table's players shouldn't be tracked,
 *   and their visits shouldn't land in forgesteel.net's statistics. A do-nothing gtag takes its
 *   place, because upstream's code calls gtag directly (for example on every hero save) and
 *   would throw without it.
 * - Points the home-screen icon (iPhone, iPad) at ours, in public/fork/.
 */
const GTAG_STUB = '<script>window.gtag = function () {};</script>';

/**
 * The table build's index.html: upstream's analytics tag swapped for the do-nothing gtag.
 */
export const removeAnalytics = (html: string): string => {
	const stripped = html
		.replace(/<!-- Google tag \(gtag\.js\) -->\s*<script[^>]*googletagmanager[^>]*><\/script>\s*<script>[\s\S]*?gtag\('config'[^<]*<\/script>/, '');
	// If upstream reworded its tag, the pattern above no longer matches: stop the build rather
	// than quietly ship analytics in the table build
	if (/googletagmanager|gtag\(/.test(stripped)) {
		throw new Error('table-vite-plugin: upstream\'s analytics tag in index.html changed; update the pattern that removes it');
	}
	return stripped.replace('</head>', `\t${GTAG_STUB}\n</head>`);
};

const UPSTREAM_TOUCH_ICON = 'href="/apple-touch-icon.png"';

/**
 * The table build's index.html: the home-screen icon is ours (public/fork/apple-touch-icon.png).
 */
export const swapTouchIcon = (html: string): string => {
	// If upstream moved or renamed its icon, stop the build rather than quietly ship upstream's
	if (!html.includes(UPSTREAM_TOUCH_ICON)) {
		throw new Error('table-vite-plugin: upstream\'s apple-touch-icon link in index.html changed; update the pattern that replaces it');
	}
	return html.replace(UPSTREAM_TOUCH_ICON, 'href="/fork/apple-touch-icon.png"');
};

export const tableVitePlugin = (): Plugin => {
	let isTableBuild = false;

	return {
		name: 'forgesteel-table',
		configResolved: config => {
			isTableBuild = !!config.env.VITE_FIREBASE_API_KEY;
		},
		transformIndexHtml: {
			order: 'pre',
			handler: html => {
				if (!isTableBuild) {
					return html;
				}
				return swapTouchIcon(removeAnalytics(html));
			}
		}
	};
};
