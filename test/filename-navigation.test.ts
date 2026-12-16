import assert from "node:assert/strict";
import { test } from "node:test";
import { getFilenameNavigation } from "../app/_components/filename-navigation.ts";

test("groups filenames by their initial characters in natural order", () => {
	const index = getFilenameNavigation([
		"zebra.jpg",
		"apple10.jpg",
		"Apple2.jpg",
		"beach.jpg",
	]);
	assert.equal(index.commonPrefix, "");
	assert.deepEqual(
		index.groups.map(({ label, indices }) => [label, indices]),
		[
			["AP", [2, 1]],
			["BE", [3]],
			["ZE", [0]],
		],
	);
	assert.equal(new Set(index.groups.map((group) => group.anchorId)).size, 3);
});

test("uses the differing suffix when every filename shares a prefix", () => {
	const index = getFilenameNavigation([
		"NOE SUMMER FEST 2025-1500.jpg",
		"NOE SUMMER FEST 2025-1241.jpg",
		"NOE SUMMER FEST 2025-1380.jpg",
		"NOE SUMMER FEST 2025-1252.jpg",
	]);
	assert.equal(index.commonPrefix, "NOE SUMMER FEST 2025-");
	assert.deepEqual(
		index.groups.map((group) => group.label),
		["12", "13", "15"],
	);
	assert.deepEqual(index.groups[0].indices, [1, 3]);
});

test("handles single names, shared stems and non-ASCII names", () => {
	assert.deepEqual(getFilenameNavigation([]), { commonPrefix: "", groups: [] });
	assert.equal(getFilenameNavigation(["photo.jpg"]).groups[0].label, "PH");
	assert.deepEqual(
		getFilenameNavigation(["photo.jpg", "photo.png"]).groups.map(
			(group) => group.label,
		),
		["PH"],
	);
	const index = getFilenameNavigation(["😀-été.jpg", "😀-über.jpg"]);
	assert.deepEqual(index.groups.map((group) => group.label).sort(), [
		"ÉT",
		"ÜB",
	]);
	assert(
		index.groups.every((group) => /^filename-[a-f0-9-]+$/.test(group.anchorId)),
	);
});
