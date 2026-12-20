import assert from "node:assert/strict";
import { test } from "node:test";
import { groupTimelineDays, type TimelineItem } from "../lib/media/timeline.ts";

function item(path: string, date: string): TimelineItem {
	return {
		sectionId: 1,
		sectionName: "test",
		filePath: path,
		fileName: path.split("/").at(-1) ?? path,
		folder: path.split("/").slice(0, -1).join("/"),
		date,
		mediaKind: "image",
		width: null,
		height: null,
		mimeType: "image/jpeg",
		sizeBytes: 0,
		thumbnailUrl: `/api/thumb/test/${path}`,
		imageUrl: `/api/photo/test/${path}`,
		metaUrl: `/api/meta/test/${path}`,
	};
}

test("groupTimelineDays groups by date with first item as cover", () => {
	const days = groupTimelineDays([
		item("2025/a/1.jpg", "2025-04-28"),
		item("2025/a/2.jpg", "2025-04-28"),
		item("2025/a/3.jpg", "2025-04-27"),
		item("2025/a/4.jpg", "undated"),
		item("2024/b/1.jpg", "2024-02-10"),
	]);
	assert.deepEqual(
		days.map((day) => [day.date, day.count, day.cover.filePath]),
		[
			["2025-04-28", 2, "2025/a/1.jpg"],
			["2025-04-27", 1, "2025/a/3.jpg"],
			["2024-02-10", 1, "2024/b/1.jpg"],
		],
	);
});

test("groupTimelineDays honors date range filters and excludes undated", () => {
	const days = groupTimelineDays(
		[
			item("2025/a/1.jpg", "2025-04-28"),
			item("2025/a/2.jpg", "2025-02-10"),
			item("2025/a/3.jpg", "2025-02-11"),
			item("2025/a/4.jpg", "undated"),
		],
		{ from: "2025-02-01", to: "2025-02-28" },
	);
	assert.deepEqual(
		days.map((day) => [day.date, day.count]),
		[
			["2025-02-11", 1],
			["2025-02-10", 1],
		],
	);
});
