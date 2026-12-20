import assert from "node:assert/strict";
import { test } from "node:test";
import { compareUploadEntries } from "../lib/uploads/upload-service.ts";

test("compareUploadEntries matches by filename and size with fallback when server size is unknown", () => {
	const statuses = compareUploadEntries(
		[
			{ fileName: "IMG_001.jpg", sizeBytes: 1234 },
			{ fileName: "IMG_002.jpg", sizeBytes: 0 },
			{ fileName: "IMG_003.heic", sizeBytes: 5000 },
		],
		[
			{ fileName: "IMG_001.jpg", sizeBytes: 1234 },
			{ fileName: "IMG_001.jpg", sizeBytes: 9999 },
			{ fileName: "IMG_002.jpg", sizeBytes: 2222 },
			{ fileName: "IMG_003.heic", sizeBytes: 5001 },
			{ fileName: "missing.jpg", sizeBytes: 10 },
		],
	);
	assert.deepEqual(statuses, [true, false, true, false, false]);
});
