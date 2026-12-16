import assert from "node:assert/strict";
import { test } from "node:test";
import { buildApiPath, buildHomeHref } from "../app/_components/url-paths.ts";
import {
	decodePathSegments,
	isSafePathSegments,
} from "../lib/api/api-route.ts";

test("album and API paths encode each section and folder segment", () => {
	assert.equal(
		buildHomeHref("photos #1", "trip & sea/100% ready"),
		"/albums/photos%20%231/trip%20%26%20sea/100%25%20ready",
	);
	assert.equal(
		buildApiPath("/api/dates", "photos #1", "trip & sea/100% ready"),
		"/api/dates/photos%20%231/trip%20%26%20sea/100%25%20ready",
	);
});

test("album route decodes segments once before validating them", () => {
	assert.deepEqual(
		decodePathSegments([
			"photos%20%231",
			"NOE%20SUMMER%20FEST",
			"100%25%20ready",
		]),
		["photos #1", "NOE SUMMER FEST", "100% ready"],
	);
	assert.deepEqual(decodePathSegments(["literal%2520name"]), [
		"literal%20name",
	]);
	assert.equal(decodePathSegments(["bad%escape"]), null);
	for (const segment of ["%2F", "%5C", "%00", "%2E%2E"]) {
		const decoded = decodePathSegments([segment]);
		assert(decoded);
		assert.equal(isSafePathSegments(decoded), false);
	}
});
