export interface ComposeAttachmentPolicy {
	maxMb: number;
	cloudThresholdBytes: number;
	/** Files up to this size go as attachments from a connected Gmail address. */
	connectedThresholdBytes?: number;
}
