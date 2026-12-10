/*
 * iOS/iPadOS 26 colours a home-screen app's status bar from the page: Safari looks for a fixed element with a
 * background at the top edge (within a few pixels, most of the width, about 11px or taller). Without one it
 * draws a soft, blurry haze over the top of the app. Forge Steel's top bars scroll with their screens, so
 * this strip gives Safari a solid colour: the bars' own (--fs-chrome, which follows light and dark mode).
 *
 * The strip is in front of everything, so a modal's see-through dim at the top edge doesn't bring the haze
 * back, yet it paints nothing (its background is clipped to its text, and it has none); Safari still takes
 * the colour. Safari doesn't always look again when the page changes under it, so after a tap or key press
 * (which may close a modal), a theme change, or a return to the page, the strip grows by a pixel for one
 * frame, which makes it look again.
 *
 * Observed Safari behaviour, not documented by Apple, so it may change. The same fix as Codex Magica's.
 */

const STYLE = `
#table-status-tint {
	position: fixed;
	top: 0;
	left: 0;
	width: 100%;
	height: 12px;
	z-index: 2147483647;
	pointer-events: none;
	background-color: var(--fs-chrome);
	-webkit-background-clip: text;
	background-clip: text;
	color: transparent;
}
html[data-table-tint-refresh] #table-status-tint {
	height: 13px;
}
`;

let token = 0;

const refresh = () => {
	const root = document.documentElement;
	const mine = ++token;
	root.dataset.tableTintRefresh = '';
	// Two frames: the change must be on screen for one before it's taken back
	requestAnimationFrame(() => requestAnimationFrame(() => {
		if (token === mine) {
			delete root.dataset.tableTintRefresh;
		}
	}));
};

let installed = false;

export const installStatusTint = () => {
	if (installed || typeof document === 'undefined' || typeof requestAnimationFrame !== 'function') {
		return;
	}
	installed = true;

	const style = document.createElement('style');
	style.textContent = STYLE;
	document.head.appendChild(style);

	// Outside the app's root, so nothing the app does can make it fixed to anything but the viewport
	const strip = document.createElement('div');
	strip.id = 'table-status-tint';
	strip.setAttribute('aria-hidden', 'true');
	document.body.appendChild(strip);

	// After whatever the tap or key did (closing a modal, say) has been drawn
	const later = () => setTimeout(refresh, 350);
	document.addEventListener('pointerup', later, { passive: true });
	document.addEventListener('keyup', later, { passive: true });
	window.addEventListener('pageshow', refresh);
	document.addEventListener('visibilitychange', refresh);
	new MutationObserver(refresh).observe(document.documentElement, { attributes: true, attributeFilter: [ 'data-theme' ] });
};
