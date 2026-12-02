import type { TranslationKey } from "@/lib/i18n/types";
export type RichTextEditorProps = {
	id: string;
	/** Editable HTML. */
	value: string;
	onChange: (html: string) => void;
	/** Quoted or forwarded HTML shown folded under the editable area. */
	quotedHtml?: string | null;
	disabled?: boolean;
	placeholder?: string;
	className?: string;
	/** Extra classes on the editable area itself, e.g. a smaller min-height for short inputs. */
	editableClassName?: string;
	/** Set false to collapse the toolbar row, e.g. until the field is focused. */
	toolbarVisible?: boolean;
	/** Extra classes on the toolbar row itself, e.g. removing its top border. */
	toolbarClassName?: string;
	toolbarStart?: React.ReactNode;
	toolbarEnd?: React.ReactNode;
	footerContent?: React.ReactNode;
	/**
	 * The phone compose sheet: `leadingContent` (the From, To and Subject rows), the body and `footerContent`
	 * scroll together above a fixed bottom bar, and the formatting row sits on that bar while `formatOpen`.
	 */
	sheet?: boolean;
	leadingContent?: React.ReactNode;
	formatOpen?: boolean;
	/** Show the placeholder even though the body is not empty, e.g. when it holds only the signature. */
	showPlaceholder?: boolean;
};

export type ToolbarCommand = {
	command: string;
	labelKey: TranslationKey;
	icon: React.ComponentType<{ className?: string }>;
	value?: string;
};
