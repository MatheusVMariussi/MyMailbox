"use client";

import { usePathname } from "next/navigation";
import { inboxViewConfigs } from "@/components/messages/message-folder-configs";
import { MessageSplitLayout } from "@/components/messages/message-split-layout";
import { categoryOfPath } from "@/lib/promotions/route-utils";

/**
 * General, Promotions and Transactions (`/inbox`, `/inbox/promotions`, `/inbox/transactions`) and their messages share
 * this layout, so switching tabs swaps the list instead of unmounting the page around it.
 */
export default function InboxLayout({
	children,
}: {
	children: React.ReactNode;
}) {
	const pathname = usePathname();
	return (
		<MessageSplitLayout config={inboxViewConfigs[categoryOfPath(pathname) ?? "inbox"]}>
			{children}
		</MessageSplitLayout>
	);
}
