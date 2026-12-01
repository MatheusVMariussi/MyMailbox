import { Inbox, Receipt, Tag, type LucideIcon } from "@/components/icons";
import type { MoveTarget } from "@/lib/promotions/move-utils";

/** The icon of each place a message can be filed in: the inbox (General) and the categories. */
export const CATEGORY_TARGET_ICONS: Record<MoveTarget, LucideIcon> = { inbox: Inbox, promotions: Tag, transactions: Receipt };
