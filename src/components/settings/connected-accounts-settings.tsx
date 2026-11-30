"use client";

import { useCallback, useEffect, useState } from "react";
import { AlertTriangle, Check, Mail, RefreshCw } from "@/components/icons";
import { useLanguage } from "@/components/language-provider";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { ClientRequestError } from "@/lib/http/client-error";
import { formatUserDate } from "@/lib/time/utils";
import { cn } from "@/lib/utils";
import type { ConnectedAccountsState, ConnectedAccountSummary, ConnectionOutcome } from "./connected-accounts-types";
import {
	connectionErrorKey,
	disconnectAccount,
	importPercent,
	isSyncing,
	loadConnectedAccounts,
	readConnectionOutcome,
	startGmailConnection,
	syncAccountNow,
} from "./connected-accounts-utils";
import { useSecurityStatus } from "./security-status-store";
import { StepUpDialog } from "./step-up-dialog";

const POLL_MS = 5_000;

function StatusLine({ account }: { account: ConnectedAccountSummary }) {
	const { t } = useLanguage();
	if (account.status === "importing") {
		const percent = importPercent(account);
		return (
			<span className="flex items-center gap-1.5 text-accent">
				<RefreshCw className="h-3.5 w-3.5 animate-spin motion-reduce:animate-none" aria-hidden="true" />
				{percent === null ? t("connections.status.preparing") : t("connections.status.importing", { done: account.importDone, total: account.importTotal })}
			</span>
		);
	}
	if (account.status === "reauth_required") {
		return <span className="flex items-center gap-1.5 text-amber-700"><AlertTriangle className="h-3.5 w-3.5" aria-hidden="true" />{t("connections.status.reauth")}</span>;
	}
	if (account.status === "error") {
		return <span className="flex items-center gap-1.5 text-red-600"><AlertTriangle className="h-3.5 w-3.5" aria-hidden="true" />{account.lastError ?? t("connections.status.error")}</span>;
	}
	return (
		<span className="flex items-center gap-1.5 text-ink-muted">
			<Check className="h-3.5 w-3.5 text-live" aria-hidden="true" />
			{account.lastSyncedAt ? t("connections.status.synced", { time: formatUserDate(account.lastSyncedAt, { dateStyle: "short", timeStyle: "short" }) }) : t("connections.status.active")}
		</span>
	);
}

/**
 * Settings > Connected accounts: connect a Gmail account (after confirming identity, then on Google's
 * consent screen), watch its import, reconnect it when Google stops accepting it, and disconnect it.
 */
export function ConnectedAccountsSettings() {
	const { t } = useLanguage();
	const { status } = useSecurityStatus();
	const [state, setState] = useState<ConnectedAccountsState | null>(null);
	const [loadFailed, setLoadFailed] = useState(false);
	const [confirming, setConfirming] = useState(false);
	// The callback lands here with the outcome in the query string. Nothing shows it before the list has
	// loaded, so reading it on the client only cannot mismatch the server render.
	const [outcome, setOutcome] = useState<ConnectionOutcome>(() => (typeof window === "undefined" ? null : readConnectionOutcome(window.location.search)));
	const [error, setError] = useState<string | null>(null);
	const [disconnecting, setDisconnecting] = useState<ConnectedAccountSummary | null>(null);
	const [keepCopies, setKeepCopies] = useState(true);
	const [busy, setBusy] = useState(false);

	const refresh = useCallback(() => {
		loadConnectedAccounts().then((next) => { setState(next); setLoadFailed(false); }).catch(() => setLoadFailed(true));
	}, []);
	useEffect(refresh, [refresh]);

	// Shown once: a reload must not announce the same connection again.
	useEffect(() => {
		if (window.location.search) window.history.replaceState(null, "", window.location.pathname);
	}, []);

	// While an import runs, keep its progress moving.
	const syncing = state ? isSyncing(state.accounts) : false;
	useEffect(() => {
		if (!syncing) return;
		const timer = window.setInterval(refresh, POLL_MS);
		return () => window.clearInterval(timer);
	}, [syncing, refresh]);

	async function authorized(stepUpToken: string) {
		try {
			window.location.assign(await startGmailConnection(stepUpToken));
		} catch (err) {
			// A refused confirmation is the dialog's to explain; anything else belongs on the page.
			if (err instanceof ClientRequestError && err.code && err.code !== "NOT_CONFIGURED") throw err;
			setConfirming(false);
			setError(err instanceof Error ? err.message : t("connections.error.failed"));
		}
	}

	async function confirmDisconnect() {
		if (!disconnecting) return;
		setBusy(true);
		try {
			await disconnectAccount(disconnecting.id, keepCopies);
			setDisconnecting(null);
			refresh();
		} catch (err) {
			setError(err instanceof Error ? err.message : t("connections.error.disconnect"));
		} finally {
			setBusy(false);
		}
	}

	async function syncNow(account: ConnectedAccountSummary) {
		try {
			await syncAccountNow(account.id);
			setError(null);
		} catch (err) {
			setError(err instanceof Error ? err.message : t("connections.error.failed"));
		}
	}

	if (loadFailed) return <p role="alert" className="text-sm text-red-600">{t("connections.loadFailed")}</p>;
	if (!state) return <p className="text-sm text-ink-muted">{t("common.loading")}</p>;

	const canConnect = state.configured && state.migrated;
	return (
		<div className="space-y-5">
			{outcome?.kind === "connected" && (
				<p role="status" className="rounded-2xl bg-accent-soft px-4 py-3 text-sm text-ink">{t("connections.connected", { email: outcome.email })}</p>
			)}
			{outcome?.kind === "error" && <p role="alert" className="rounded-2xl bg-red-50 px-4 py-3 text-sm text-red-700">{t(connectionErrorKey(outcome.code))}</p>}
			{error && <p role="alert" className="rounded-2xl bg-red-50 px-4 py-3 text-sm text-red-700">{error}</p>}
			{!state.migrated && <p className="rounded-2xl bg-amber-50 px-4 py-3 text-sm text-amber-800">{t("connections.notMigrated")}</p>}
			{state.migrated && !state.configured && <p className="rounded-2xl bg-surface-2 px-4 py-3 text-sm text-ink-soft">{t("connections.notConfigured")}</p>}

			{state.accounts.length > 0 && (
				<ul className="divide-y divide-line rounded-2xl border border-line">
					{state.accounts.map((account) => (
						<li key={account.id} className="flex flex-wrap items-center gap-3 px-4 py-3">
							<span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-surface-3 text-ink-soft" aria-hidden="true">
								<Mail className="h-4 w-4" />
							</span>
							<div className="min-w-0 flex-1">
								<p className="truncate font-mono text-sm text-ink">{account.email}</p>
								<p className="mt-0.5 text-xs"><StatusLine account={account} /></p>
								{account.importSkipped > 0 && (
									<p className="mt-0.5 text-xs text-amber-700">{t("connections.skipped", { count: account.importSkipped })}</p>
								)}
							</div>
							<div className="flex shrink-0 gap-2">
								{(account.status === "reauth_required" || account.status === "error") && canConnect && (
									<Button size="sm" onClick={() => setConfirming(true)}>{t("connections.reconnect")}</Button>
								)}
								{(account.status === "active" || account.status === "importing") && (
									<Button variant="ghost" size="sm" onClick={() => void syncNow(account)} aria-label={t("connections.syncNowFor", { email: account.email })}>
										<RefreshCw className="h-4 w-4" />
									</Button>
								)}
								<Button variant="outline" size="sm" onClick={() => { setKeepCopies(true); setDisconnecting(account); }}>
									{t("connections.disconnect")}
								</Button>
							</div>
						</li>
					))}
				</ul>
			)}

			<div className="flex flex-wrap items-center gap-3">
				<Button onClick={() => { setError(null); setOutcome(null); setConfirming(true); }} disabled={!canConnect}>
					<Mail className="h-4 w-4" />
					{t("connections.connectGmail")}
				</Button>
				<p className="text-xs text-ink-muted">{t("connections.connectHint")}</p>
			</div>

			<StepUpDialog
				open={confirming}
				hasPassword={status?.passwordSet ?? false}
				hasPasskey={(status?.passkeys.length ?? 0) > 0}
				requireSecondFactor={status?.requireSecondFactor ?? false}
				totpEnabled={status?.totpEnabled ?? false}
				action="connection.gmail"
				title={t("connections.stepUpTitle")}
				description={t("connections.stepUpDescription")}
				onOpenChange={setConfirming}
				onAuthorized={authorized}
			/>

			<Dialog open={!!disconnecting} onOpenChange={(open) => { if (!open) setDisconnecting(null); }}>
				<DialogContent className="max-h-[calc(100vh-4rem)] overflow-y-auto">
					<DialogHeader>
						<DialogTitle>{t("connections.disconnectTitle", { email: disconnecting?.email ?? "" })}</DialogTitle>
						<DialogDescription>{t("connections.disconnectDescription")}</DialogDescription>
					</DialogHeader>
					<fieldset className="space-y-2">
						<legend className="sr-only">{t("connections.disconnectTitle", { email: disconnecting?.email ?? "" })}</legend>
						{([true, false] as const).map((keep) => (
							<label
								key={String(keep)}
								className={cn("flex cursor-pointer gap-3 rounded-xl border p-3 text-sm transition-colors", keepCopies === keep ? "border-accent bg-accent-soft" : "border-line hover:bg-surface-2")}
							>
								<input type="radio" name="keep-copies" className="mt-0.5" checked={keepCopies === keep} onChange={() => setKeepCopies(keep)} />
								<span>
									<span className="block font-medium text-ink">{t(keep ? "connections.keepCopies" : "connections.deleteCopies")}</span>
									<span className="block text-xs text-ink-muted">{t(keep ? "connections.keepCopiesHint" : "connections.deleteCopiesHint")}</span>
								</span>
							</label>
						))}
					</fieldset>
					<div className="mt-5 flex justify-end gap-2">
						<Button variant="outline" onClick={() => setDisconnecting(null)} disabled={busy}>{t("common.cancel")}</Button>
						<Button variant={keepCopies ? "default" : "destructive"} onClick={() => void confirmDisconnect()} disabled={busy}>
							{t("connections.disconnect")}
						</Button>
					</div>
				</DialogContent>
			</Dialog>
		</div>
	);
}
