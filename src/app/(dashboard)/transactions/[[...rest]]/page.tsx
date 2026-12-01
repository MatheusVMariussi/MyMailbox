import { redirect } from "next/navigation";
import { movedCategoryPath } from "@/lib/promotions/route-utils";

/** Transactions moved under the Inbox; old links, bookmarks and installed shortcuts land on its new address. */
export default async function MovedTransactionsPage({ params }: { params: Promise<{ rest?: string[] }> }) {
	const { rest } = await params;
	redirect(movedCategoryPath("transactions", rest));
}
