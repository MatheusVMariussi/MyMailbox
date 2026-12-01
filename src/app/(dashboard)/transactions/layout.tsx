"use client";

import { transactionsFolderConfig } from "@/components/messages/message-folder-configs";
import { MessageSplitLayout } from "@/components/messages/message-split-layout";

export default function TransactionsLayout({
	children,
}: {
	children: React.ReactNode;
}) {
	return (
		<MessageSplitLayout config={transactionsFolderConfig}>
			{children}
		</MessageSplitLayout>
	);
}
