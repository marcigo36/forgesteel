import type { Plugin } from 'vite';

/**
 * Build tweaks for the table build, kept out of upstream's vite.config.ts. They apply when the
 * Firebase settings are present (from .env.local or the environment), as the app's own table features do.
 *
 * - Removes upstream's Google Analytics tag: the table's players shouldn't be tracked,
 *   and their visits shouldn't land in forgesteel.net's statistics.
 */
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
				const stripped = html
					.replace(/<!-- Google tag \(gtag\.js\) -->\s*<script[^>]*googletagmanager[^>]*><\/script>\s*<script>[\s\S]*?gtag\('config'[^<]*<\/script>/, '');
				// If upstream reworded its tag, the pattern above no longer matches: stop the build rather
				// than quietly ship analytics in the table build
				if (/googletagmanager|gtag\(/.test(stripped)) {
					throw new Error('table-vite-plugin: upstream\'s analytics tag in index.html changed; update the pattern that removes it');
				}
				return stripped;
			}
		}
	};
};
