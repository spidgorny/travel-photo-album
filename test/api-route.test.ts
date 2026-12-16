import assert from "node:assert/strict";
import { test } from "node:test";
import { isSafePathSegments } from "../lib/api/api-route.ts";

test("accepts album folder segments and rejects path traversal", () => {
	assert.equal(isSafePathSegments([]), true);
	assert.equal(isSafePathSegments(["Japan", "Tokyo 2024"]), true);
	for (const segment of ["", ".", "..", ".hidden", "a/b", "a\\b", "a\0b"]) {
		assert.equal(isSafePathSegments([segment]), false);
	}
});
