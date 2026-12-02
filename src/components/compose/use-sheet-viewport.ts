import { useEffect } from "react";
import type { RefObject } from "react";
import { getSheetViewportStyle } from "./sheet-viewport-utils";

// Mobile browsers keep `position: fixed` anchored to the layout viewport, so the on-screen keyboard (or a
// zoomed page) would hide part of the sheet. Track the visual viewport and publish its box as CSS variables,
// which only the phone layout reads.
export function useSheetViewport(ref: RefObject<HTMLElement | null>, enabled: boolean) {
	useEffect(() => {
		const viewport = window.visualViewport;
		const element = ref.current;
		if (!enabled || !viewport || !element) return;
		let frame = 0;
		function update() {
			frame = 0;
			if (!viewport || !element) return;
			const style = getSheetViewportStyle(viewport, document.documentElement.clientHeight);
			element.style.setProperty("--sheet-top", style.top);
			element.style.setProperty("--sheet-left", style.left);
			element.style.setProperty("--sheet-width", style.width);
			element.style.setProperty("--sheet-height", style.height);
			element.style.setProperty("--sheet-pad", style.padding);
		}
		// iOS fires resize and scroll together while the keyboard slides; one update per frame is enough.
		function schedule() {
			if (!frame) frame = window.requestAnimationFrame(update);
		}
		update();
		viewport.addEventListener("resize", schedule);
		viewport.addEventListener("scroll", schedule);
		return () => {
			if (frame) window.cancelAnimationFrame(frame);
			viewport.removeEventListener("resize", schedule);
			viewport.removeEventListener("scroll", schedule);
		};
	}, [ref, enabled]);
}
