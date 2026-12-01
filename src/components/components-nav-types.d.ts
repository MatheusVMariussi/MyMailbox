import type { LucideIcon } from "@/components/icons";

export type NavLink = {
	href?: string;
	label?: string;
	icon?: LucideIcon;
	iconColor?: string;
	primary?: boolean;
	preloadMessages?: boolean;
	count?: number;
	onMessageDrop?: (messageIds: string[]) => void;
	/** Paths below `href` that another sidebar entry owns, where this one is not highlighted. */
	activeExcept?: readonly string[];
};
