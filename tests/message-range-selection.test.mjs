import assert from "node:assert/strict";
import test, { after } from "node:test";
import { loadFixture } from "./helpers/fixtures.mjs";

const fixture = await loadFixture({
	name: "message-range-selection",
	entryPoint: "src/components/messages/message-selection-utils.ts",
	mocks: {},
});
const { applyRowSelection, countSelectedLabels, getSelectionMailboxIds, getSelectionRange, isRangeSelectEvent, reconcileSelection, toSelectedRow } = await fixture.import();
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
	assert.deepEqual(toSelectedRow({ id: "a", read: true, mailboxId: "mb" }), { id: "a", read: true, mailboxId: "mb", labelIds: [] });
	assert.deepEqual(toSelectedRow({ id: "a", read: true, threadUnread: 2, mailboxId: "mb", labelIds: ["l1"] }), { id: "a", read: false, mailboxId: "mb", labelIds: ["l1"] });
	assert.deepEqual(toSelectedRow({ id: "a", read: false, threadUnread: 0, mailboxId: null }), { id: "a", read: false, mailboxId: null, labelIds: [] });
});

test("a selection knows its mailboxes, each once, so the label menus offer only labels they all have", () => {
	const rows = [
		{ id: "a", read: true, mailboxId: "mb-gmail", labelIds: [] },
		{ id: "b", read: false, mailboxId: "mb-eu", labelIds: [] },
		{ id: "c", read: true, mailboxId: "mb-gmail", labelIds: [] },
		{ id: "d", read: true, mailboxId: null, labelIds: [] },
	];
	assert.deepEqual(getSelectionMailboxIds(rows), ["mb-gmail", "mb-eu"]);
	assert.deepEqual(getSelectionMailboxIds([]), []);
});

test("the selection follows the list: gone rows drop out, labels and read state refresh, nothing else changes", () => {
	const current = [
		{ id: "a", read: false, mailboxId: "mb", labelIds: ["l1"] },
		{ id: "b", read: true, mailboxId: "mb", labelIds: [] },
	];
	const listed = [
		{ id: "a", read: false, mailboxId: "mb", labelIds: ["l1"] },
		{ id: "b", read: true, mailboxId: "mb" },
		{ id: "c", read: true, mailboxId: "mb" },
	];
	assert.equal(reconcileSelection(current, listed), current, "an unchanged selection keeps its identity");
	const relabelled = reconcileSelection(current, [{ ...listed[0], labelIds: ["l1", "l2"], read: true }, listed[1]]);
	assert.deepEqual(relabelled, [{ id: "a", read: true, mailboxId: "mb", labelIds: ["l1", "l2"] }, current[1]]);
	assert.equal(relabelled[1], current[1], "an unchanged row keeps its identity");
	assert.deepEqual(reconcileSelection(current, [listed[1]]), [current[1]]);
});

test("Label as counts the selected rows carrying each label by name, so same-named labels of two mailboxes count once", () => {
	const labelsById = new Map([
		["g-clients", { name: "Clients" }],
		["e-clients", { name: "Clients" }],
		["e-travel", { name: "Travel" }],
	]);
	const rows = [
		{ id: "a", read: true, mailboxId: "mb-gmail", labelIds: ["g-clients"] },
		{ id: "b", read: true, mailboxId: "mb-eu", labelIds: ["e-clients", "e-travel"] },
		{ id: "c", read: true, mailboxId: "mb-eu", labelIds: [] },
	];
	assert.deepEqual([...countSelectedLabels(rows, labelsById)], [["Clients", 2], ["Travel", 1]]);
});

test("only a change made with Shift held extends the selection", () => {
	assert.equal(isRangeSelectEvent({ shiftKey: true }), true);
	assert.equal(isRangeSelectEvent({ shiftKey: false }), false);
	assert.equal(isRangeSelectEvent({}), false);
});
