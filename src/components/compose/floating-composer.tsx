"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { Loader2, MailPlus } from "@/components/icons";
import { usePathname, useRouter } from "next/navigation";
import { ComposeForm } from "@/components/compose/compose-form";
import { useCompose } from "@/components/compose/compose-context";
import type { ComposeNotice, ComposeNoticeAction } from "@/components/compose/compose-context";
import { useSidebar } from "@/components/sidebar-state";
import { useLanguage } from "@/components/language-provider";
import { authFetch } from "@/lib/auth/client";
import { takePendingMailto } from "@/lib/compose/pending-mailto";
import { cn } from "@/lib/utils";

const STATUS_POLL_MS = 1000;

function ComposeNoticeToast({ notice }: { notice: ComposeNotice }) {
	const [now, setNow] = useState(() => Date.now());
	const [pendingAction, setPendingAction] = useState<string | null>(null);
	const countdownEnded = useRef(false);
	const countdown = notice.countdown;
	const parts = notice.parts;
	useEffect(() => {
		if (!countdown) return;
		const timer = window.setInterval(() => setNow(Date.now()), 250);
		return () => window.clearInterval(timer);
	}, [countdown]);
	useEffect(() => {
		if (!countdown || !notice.onCountdownEnd || countdownEnded.current) return;
		if (now < countdown.endAt) return;
		countdownEnded.current = true;
		notice.onCountdownEnd();
	}, [countdown, notice, now]);

	// Delivery is asynchronous after the countdown; watch the persisted status instead of guessing.
	useEffect(() => {
		const poll = notice.poll;
		if (!poll) return;
		let cancelled = false;
		let timer: number | undefined;
		const check = async () => {
			if (cancelled) return;
			try {
				const response = await authFetch(`/api/messages/${poll.messageId}/send-status`);
				if (cancelled) return;
				if (response.ok) {
					const data = await response.json() as { status?: string };
					if (data.status === "sent") { poll.onStatus("sent"); return; }
					if (data.status === "failed") { poll.onStatus("failed"); return; }
					if (data.status === "draft") { poll.onStatus("cancelled"); return; }
				}
			} catch {
				// A transient poll failure keeps the toast waiting until the next attempt.
			}
			if (!cancelled) timer = window.setTimeout(() => void check(), STATUS_POLL_MS);
		};
		void check();
		return () => {
			cancelled = true;
			if (timer) window.clearTimeout(timer);
		};
	}, [notice.poll]);

	const secondsLeft = countdown ? Math.max(0, Math.ceil((countdown.endAt - now) / 1000)) : null;
	const ticker = parts?.ticker && secondsLeft !== null ? parts.ticker(secondsLeft) : null;

	async function runAction(action: ComposeNoticeAction) {
		if (pendingAction) return;
		const result = action.onClick();
		if (!(result instanceof Promise)) return;
		setPendingAction(action.label);
		try {
			await result;
		} finally {
			setPendingAction(null);
		}
	}

	return (
		<div
			role={notice.tone === "error" ? "alert" : "status"}
			aria-atomic="false"
			className={cn(
				"fixed z-[60] flex max-w-[calc(100vw-3rem)] items-center gap-4 rounded-lg px-4 py-3 text-sm font-medium text-white shadow-lg",
				"inset-x-6 bottom-[calc(max(5rem,calc(var(--safe-area-bottom)+4.5rem))+var(--bottom-bar-height,0px))] md:bottom-6 md:[inset-inline-end:auto] md:[inset-inline-start:calc(var(--sidebar-width,260px)+1.5rem)]",
				notice.tone === "error" ? "bg-red-600" : notice.tone === "loading" ? "bg-neutral-800" : "bg-green-600",
			)}
		>
			{notice.tone === "loading" && <Loader2 className="h-4 w-4 shrink-0 animate-spin" aria-hidden="true" />}
			<span className="min-w-0 break-words">
				{parts ? (
					<>
						{parts.before}
						{parts.link && (
							// The underline follows the text colour so it stays legible on
							// both the success and the error toast, hover included.
							<Link href={parts.link.href} className="underline decoration-current underline-offset-2 hover:decoration-current">
								{parts.link.label}
							</Link>
						)}
						{parts.after}
						{/* The countdown changes every second; keep it out of the live region. */}
						{ticker !== null && <span aria-live="off">{ticker}</span>}
					</>
				) : notice.message}
			</span>
			{notice.actions.map((action) => (
				<button
					key={action.label}
					type="button"
					onClick={() => void runAction(action)}
					disabled={pendingAction !== null}
					className="shrink-0 rounded-md bg-white/20 px-2.5 py-1 font-semibold hover:bg-white/30 disabled:cursor-wait disabled:opacity-60"
				>
					{action.label}
				</button>
			))}
		</div>
	);
}

/** `showButton` adds the phone Compose button; only the dashboard pages (mail) pass it. */
export function FloatingComposer({ showButton = false }: { showButton?: boolean }) {
	const { open, draftId, initial, openComposer, closeComposer, notice } = useCompose();
	const pathname = usePathname();
	const router = useRouter();
	const { t } = useLanguage();
	const { mobileOpen } = useSidebar();
	// A mailto: link that arrived while signed out (kept on the way to sign in) opens once the app is back.
	// The compose page is where it gets kept, so it is never taken there.
	useEffect(() => {
		if (window.location.pathname.replace(/\/+$/, "") === "/compose") return;
		const start = takePendingMailto();
		if (start) openComposer(start);
		// eslint-disable-next-line react-hooks/exhaustive-deps -- once, when the signed-in app mounts
	}, []);
	return (
		<>
			{showButton && !open && !mobileOpen && (
				// The phone's Compose button is the icon alone; its name stays with assistive technology.
				<button
					type="button"
					onClick={() => openComposer()}
					aria-label={t("navigation.compose")}
					title={t("navigation.compose")}
					className="fixed right-[max(1rem,env(safe-area-inset-right))] bottom-[calc(max(1rem,var(--safe-area-bottom))+var(--bottom-bar-height,0px))] z-30 flex h-14 w-14 items-center justify-center rounded-full bg-blue-600 text-white shadow-[0_10px_28px_-10px_rgb(0_0_0/0.55)] transition-[background-color,box-shadow,scale] duration-150 ease-out-soft hover:bg-blue-700 active:scale-[0.94] active:bg-blue-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2 focus-visible:ring-offset-ground focus-visible:shadow-[0_0_24px_-4px_rgba(79,140,255,0.6)] motion-reduce:transition-none md:hidden"
				>
					<MailPlus size={24} aria-hidden="true" />
				</button>
			)}
			{notice && <ComposeNoticeToast key={notice.id} notice={notice} />}
			{open && <ComposeForm key={draftId ?? "new"} mode="popup" draftIdToLoad={draftId} initial={initial} onClose={() => {
				closeComposer();
				if (/^\/drafts\/[^/]+\/?$/.test(pathname)) router.replace("/drafts");
			}} />}
		</>
	);
}
