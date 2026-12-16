import assert from "node:assert/strict";
import { test } from "node:test";
import { getMaxPhashDistance } from "../lib/config/phash-distance";

test("pHash distance is read at runtime and defaults to 28", () => {
	const original = process.env.MAX_PHASH_DISTANCE;
	try {
		delete process.env.MAX_PHASH_DISTANCE;
		assert.equal(getMaxPhashDistance(), 28);
		process.env.MAX_PHASH_DISTANCE = "0";
		assert.equal(getMaxPhashDistance(), 0);
		process.env.MAX_PHASH_DISTANCE = "64";
		assert.equal(getMaxPhashDistance(), 64);
	} finally {
		if (original === undefined) delete process.env.MAX_PHASH_DISTANCE;
		else process.env.MAX_PHASH_DISTANCE = original;
	}
});

test("invalid pHash distances produce an explicit configuration error", () => {
	for (const value of ["", "-1", "65", "1.5", "10abc"]) {
		assert.throws(() => getMaxPhashDistance(value), /MAX_PHASH_DISTANCE/);
	}
});
