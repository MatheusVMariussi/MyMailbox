/**
 * Set on <html> while the installed iOS app's window stops short of the screen's bottom edge. iOS 26 sizes a
 * Home Screen web app (black-translucent status bar, viewport-fit=cover) one status bar shorter than the
 * screen and draws that band itself below the page (WebKit bug 301994: innerHeight 812 on an 874pt screen),
 * yet still reports the home indicator's bottom inset. The indicator then sits in the system's band, so
 * padding for it again only lifts the app further off the bottom. globals.css turns --safe-area-bottom to 0
 * under this attribute; every bottom inset in the app goes through that variable.
 */
export const SHORT_VIEWPORT_ATTRIBUTE = "data-short-viewport";

/**
 * Inline in <head> (allowed by hash, see src/lib/security/inline-scripts.ts), so the first paint already
 * has the right inset; it re-checks on resize (rotation). Only iOS Home Screen apps define
 * `navigator.standalone`, so a browser tab, Android and desktop installs are never touched. The screen's
 * height follows the orientation (iOS reports portrait values), and a 1px difference is rounding.
 */
export const viewportBootstrapScript = `(() => {
	try {
		if (navigator.standalone !== true) return;
		const root = document.documentElement;
		const update = () => {
			const screenHeight = innerWidth > innerHeight ? Math.min(screen.width, screen.height) : Math.max(screen.width, screen.height);
			root.toggleAttribute("${SHORT_VIEWPORT_ATTRIBUTE}", screenHeight - innerHeight > 1);
		};
		update();
		addEventListener("resize", update);
	} catch {}
})();`;
