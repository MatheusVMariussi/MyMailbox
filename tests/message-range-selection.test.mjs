import assert from "node:assert/strict";
import test, { after } from "node:test";
import { loadFixture } from "./helpers/fixtures.mjs";

const fixture = await loadFixture({
	name: "message-range-selection",
	entryPoint: "src/components/messages/message-selection-utils.ts",
	mocks: {},
});
const { applyRowSelection, getSelectionRange, isRangeSelectEvent, toSelectedRow } = await fixture.import();
after(() => fixture.dispose());

const ids = ["a", "b", "c", "d", "e"];

test("the range runs from the anchor to the clicked row, both included, in list order", () => {
	assert.deepEqual(getSelectionRange(ids, "a", "d"), ["a", "b", "c", "d"]);
	assert.deepEqual(getSelectionRange(ids, "e", "b"), ["b", "c", "d", "e"]);
	assert.deepEqual(getSelectionRange(ids, "c", "c"), ["c"]);
});

test("without an anchor on this page the click toggles only its row", () => {
	assert.equal(getSelectionRange(ids, null, "c"), null);
	assert.equal(getSelectionRange(ids, "gone", "c"), null);
	assert.equal(getSelectionRange(ids, "a", "gone"), null);
});

test("checking a range adds the missing rows after the existing selection", () => {
	const current = [{ id: "z", read: true }, { id: "b", read: false }];
	const rows = [{ id: "a", read: true }, { id: "b", read: true }, { id: "c", read: false }];
	assert.deepEqual(applyRowSelection(current, rows, true), [
		{ id: "z", read: true },
		{ id: "b", read: false },
		{ id: "a", read: true },
		{ id: "c", read: false },
	]);
});

test("unchecking a range removes only its rows", () => {
	const current = [{ id: "z", read: true }, { id: "b", read: false }, { id: "c", read: true }];
	assert.deepEqual(applyRowSelection(current, [{ id: "b", read: false }, { id: "c", read: true }], false), [{ id: "z", read: true }]);
});

test("a selection that does not change keeps its identity", () => {
	const current = [{ id: "a", read: true }];
	assert.equal(applyRowSelection(current, [{ id: "a", read: false }], true), current);
	assert.equal(applyRowSelection(current, [{ id: "b", read: false }], false), current);
});

test("a conversation row counts as read only when none of its messages is unread", () => {
	assert.deepEqual(toSelectedRow({ id: "a", read: true }), { id: "a", read: true });
	assert.deepEqual(toSelectedRow({ id: "a", read: true, threadUnread: 2 }), { id: "a", read: false });
	assert.deepEqual(toSelectedRow({ id: "a", read: false, threadUnread: 0 }), { id: "a", read: false });
});

test("only a change made with Shift held extends the selection", () => {
	assert.equal(isRangeSelectEvent({ shiftKey: true }), true);
	assert.equal(isRangeSelectEvent({ shiftKey: false }), false);
	assert.equal(isRangeSelectEvent({}), false);
});
