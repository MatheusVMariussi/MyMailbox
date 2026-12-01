"use client";

import {
	createContext,
	useCallback,
	useContext,
	useEffect,
	useRef,
	useState,
} from "react";
import type { ReactNode } from "react";
import type { MailboxAppearance } from "@/lib/mailboxes/appearance-utils";
import {
	clearMailboxesCache,
	fetchMailboxOptions,
	isIdentityMailbox,
	MAILBOXES_CHANGED_EVENT,
	peekStartupMailboxes,
	pickSelectedMailbox,
	SELECTED_MAILBOX_STORAGE_KEY,
} from "./mailbox-provider-utils";
import {
	AUTH_SESSION_CHANGED_EVENT,
	getClientSessionKey,
} from "@/lib/auth/client";
import { PROFILE_NAME_CHANGED_EVENT } from "@/lib/profile/name-client";
import { PROFILE_AVATAR_CHANGED_EVENT } from "@/lib/profile/avatar-client";
import type { AuthSessionChangedDetail } from "@/lib/auth/client-types";
import type { ProfileNameChangedDetail } from "@/lib/profile/types";

export type MailboxOption = {
	id: string;
	domainId: string;
	localPart: string;
	hostname: string;
	displayName: string | null;
	signature?: string | null;
	autoReplyEnabled?: boolean;
	autoReplySubject?: string;
	autoReplyBody?: string;
	hasAvatar?: boolean;
	type?: "personal" | "shared";
	permission?: "read_only" | "send_as" | "send_on_behalf" | "full_access";
	isPrimary?: boolean;
	senderAddresses?: string[];
	/** "gmail" for a connected account's mailbox: it sends and syncs through Gmail. */
	provider?: "gmail" | null;
	/** This user's colour and tag for the mailbox in mixed lists (Settings → Inbox). */
	appearance?: MailboxAppearance | null;
};

type MailboxContextValue = {
	selectedMailbox: MailboxOption | null;
	setSelectedMailbox: (mb: MailboxOption | null) => void;
	mailboxes: MailboxOption[];
	isLoading: boolean;
};

const MailboxContext = createContext<MailboxContextValue | null>(null);

export function useSelectedMailbox() {
	const ctx = useContext(MailboxContext);
	if (!ctx) throw new Error("useSelectedMailbox must be used within MailboxProvider");
	return ctx;
}

function readStoredMailboxId(): string | null {
	try {
		return localStorage.getItem(SELECTED_MAILBOX_STORAGE_KEY);
	} catch {
		return null;
	}
}

export function MailboxProvider({ children }: { children: ReactNode }) {
	// The installed app opens with the mailboxes it last saw; the load below replaces them.
	const [kept] = useState(() => (typeof window === "undefined" ? undefined : peekStartupMailboxes()));
	const [mailboxes, setMailboxes] = useState<MailboxOption[]>(kept ?? []);
	const [selectedMailbox, setSelectedMailboxState] = useState<MailboxOption | null>(() => (kept ? pickSelectedMailbox(kept, readStoredMailboxId()) : null));
	const [isLoading, setIsLoading] = useState(!kept);

	const loadId = useRef(0);

	const loadMailboxes = useCallback((force = false) => {
		const id = ++loadId.current;
		const sessionToken = getClientSessionKey();
		const isCurrent = () => id === loadId.current && sessionToken === getClientSessionKey();

		fetchMailboxOptions(force)
			.then((items) => {
				if (!isCurrent()) return;
				setMailboxes(items);
				// A reload keeps the user's choice while it exists; a removed mailbox falls back to the primary one.
				const selected = pickSelectedMailbox(items, localStorage.getItem(SELECTED_MAILBOX_STORAGE_KEY));
				setSelectedMailboxState(selected);
				if (selected) localStorage.setItem(SELECTED_MAILBOX_STORAGE_KEY, selected.id);
			})
			.catch(() => {})
			.finally(() => {
				if (isCurrent()) setIsLoading(false);
			});
	}, []);

	useEffect(() => {
		loadMailboxes();
		return () => {
			// Invalidate any request still in flight.
			loadId.current += 1;
		};
	}, [loadMailboxes]);

	useEffect(() => {
		// Onboarding, the admin pages and the domain screens create and remove mailboxes while this provider is
		// mounted (or after it loaded an empty list), so a change always fetches the list again.
		const reloadMailboxes = () => loadMailboxes(true);
		window.addEventListener(MAILBOXES_CHANGED_EVENT, reloadMailboxes);
		return () => window.removeEventListener(MAILBOXES_CHANGED_EVENT, reloadMailboxes);
	}, [loadMailboxes]);

	useEffect(() => {
		function resetMailboxState(event: Event) {
			setMailboxes([]);
			setSelectedMailboxState(null);
			setIsLoading(true);
			// Signing out has no mailboxes to load.
			if ((event as CustomEvent<AuthSessionChangedDetail>).detail?.authenticated === false) return;
			// The provider outlives an account switch, so load the new account's mailboxes.
			loadMailboxes();
		}

		window.addEventListener(AUTH_SESSION_CHANGED_EVENT, resetMailboxState);
		return () => window.removeEventListener(AUTH_SESSION_CHANGED_EVENT, resetMailboxState);
	}, [loadMailboxes]);

	useEffect(() => {
		function updatePersonalMailboxNames(event: Event) {
			const { name } = (event as CustomEvent<ProfileNameChangedDetail>).detail;
			clearMailboxesCache();
			// Only the primary mailbox follows the profile name; the rest keep their own.
			setMailboxes((items) => items.map((mailbox) => (
				isIdentityMailbox(mailbox) ? { ...mailbox, displayName: name } : mailbox
			)));
			setSelectedMailboxState((mailbox) => (
				mailbox && isIdentityMailbox(mailbox) ? { ...mailbox, displayName: name } : mailbox
			));
		}

		window.addEventListener(PROFILE_NAME_CHANGED_EVENT, updatePersonalMailboxNames);
		return () => window.removeEventListener(PROFILE_NAME_CHANGED_EVENT, updatePersonalMailboxNames);
	}, []);

	useEffect(() => {
		function updatePersonalMailboxAvatars() {
			clearMailboxesCache();
			setMailboxes((items) => items.map((mailbox) => (
				isIdentityMailbox(mailbox) ? { ...mailbox, hasAvatar: true } : mailbox
			)));
			setSelectedMailboxState((mailbox) => (
				mailbox && isIdentityMailbox(mailbox) ? { ...mailbox, hasAvatar: true } : mailbox
			));
		}

		window.addEventListener(PROFILE_AVATAR_CHANGED_EVENT, updatePersonalMailboxAvatars);
		return () => window.removeEventListener(PROFILE_AVATAR_CHANGED_EVENT, updatePersonalMailboxAvatars);
	}, []);

	const setSelectedMailbox = useCallback((mb: MailboxOption | null) => {
		setSelectedMailboxState((current) => (current?.id === mb?.id ? current : mb));
		if (mb) {
			setMailboxes((items) => items.map((item) => (item.id === mb.id && item !== mb ? mb : item)));
			localStorage.setItem(SELECTED_MAILBOX_STORAGE_KEY, mb.id);
		} else {
			localStorage.removeItem(SELECTED_MAILBOX_STORAGE_KEY);
		}
	}, []);

	return (
		<MailboxContext.Provider value={{ selectedMailbox, setSelectedMailbox, mailboxes, isLoading }}>
			{children}
		</MailboxContext.Provider>
	);
}
