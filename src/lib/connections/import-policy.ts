/** Tries before a message that keeps failing, or that brings its run down, is left out of the import. */
export const MAX_IMPORT_ATTEMPTS = 3;

/**
 * A message that already failed once and is larger than this (Gmail's `sizeEstimate`) is left out
 * without downloading it again: decoding and parsing a message near Gmail's 50 MB cap can take the
 * Worker past its 128 MB. Smaller messages get their remaining tries (one of 32 MB has imported).
 */
export const LARGE_RETRY_BYTES = 25 * 1024 * 1024;
