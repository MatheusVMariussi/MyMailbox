const KEYBOARD_THRESHOLD_PX = 120;

/** The parts of `window.visualViewport` the phone compose sheet follows. */
export type VisualViewportBox = {
	width: number;
	height: number;
	offsetTop: number;
	offsetLeft: number;
	/** Pinch zoom; 1 when the page is not zoomed. */
	scale: number;
};

export type SheetViewportStyle = {
	top: string;
	left: string;
	width: string;
	height: string;
	/** Bottom padding: the home indicator's inset, or nothing while the keyboard covers it. */
	padding: string;
	keyboardOpen: boolean;
};

/**
 * Places the phone compose sheet exactly over the visual viewport, the part of the page on screen.
 * `position: fixed` follows the layout viewport, which the iOS keyboard does not shrink and which a zoomed
 * page shows only part of, so the sheet takes the visual viewport's own offset and size instead of
 * anything derived from `window.innerHeight` (WebKit reports the zoomed visual height there, which pushed
 * the send bar under the keyboard). `layoutHeight` is the layout viewport's height
 * (`documentElement.clientHeight`); the keyboard counts as open when the visible area, unzoomed, is
 * clearly shorter than it.
 */
export function getSheetViewportStyle(viewport: VisualViewportBox, layoutHeight: number): SheetViewportStyle {
	const keyboardOpen = layoutHeight - viewport.height * viewport.scale > KEYBOARD_THRESHOLD_PX;
	return {
		top: `${Math.round(viewport.offsetTop)}px`,
		left: `${Math.round(viewport.offsetLeft)}px`,
		width: `${Math.round(viewport.width)}px`,
		height: `${Math.round(viewport.height)}px`,
		padding: keyboardOpen ? "0px" : "var(--safe-area-bottom)",
		keyboardOpen,
	};
}
