import assert from "node:assert/strict";
import { test } from "node:test";
import {
	buildApiPath,
	buildHomeHref,
	buildPhotoUrl,
	normalizeSafeRelativePhotoPath,
} from "../app/_components/url-paths.ts";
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

test("normalizeSafeRelativePhotoPath normalizes valid paths and rejects traversal", () => {
	assert.equal(normalizeSafeRelativePhotoPath("IMG_1234.JPG"), "IMG_1234.JPG");
	assert.equal(
		normalizeSafeRelativePhotoPath(" /day 1//IMG 1234.JPG "),
		"day 1/IMG 1234.JPG",
	);
	assert.equal(normalizeSafeRelativePhotoPath(""), null);
	assert.equal(normalizeSafeRelativePhotoPath(null), null);
	assert.equal(normalizeSafeRelativePhotoPath("../secret.jpg"), null);
	assert.equal(normalizeSafeRelativePhotoPath("trip/../secret.jpg"), null);
	assert.equal(normalizeSafeRelativePhotoPath(".hidden.jpg"), null);
	assert.equal(normalizeSafeRelativePhotoPath("trip\\IMG.jpg"), null);
	assert.equal(normalizeSafeRelativePhotoPath("trip/a\0b.jpg"), null);
});

test("buildPhotoUrl adds, updates, and clears bookmarkable fullscreen photo params", () => {
	const albumParams = new URLSearchParams("page=2");
	const opened = buildPhotoUrl(
		"/albums/photos/trip",
		albumParams,
		{ path: "day1/IMG_001.JPG", day: "2026-04-12" },
		"#day-2026-04-12",
	);
	assert.equal(
		opened,
		"/albums/photos/trip?page=2&photo=day1%2FIMG_001.JPG&day=2026-04-12#day-2026-04-12",
	);

	const stepped = buildPhotoUrl(
		"/albums/photos/trip",
		new URLSearchParams(opened.split("?")[1].split("#")[0]),
		{ path: "day1/IMG_002.JPG", day: "2026-04-12" },
		"#day-2026-04-12",
	);
	assert.equal(
		stepped,
		"/albums/photos/trip?page=2&photo=day1%2FIMG_002.JPG&day=2026-04-12#day-2026-04-12",
	);

	const closed = buildPhotoUrl(
		"/albums/photos/trip",
		new URLSearchParams(stepped.split("?")[1].split("#")[0]),
		null,
		"#day-2026-04-12",
	);
	assert.equal(closed, "/albums/photos/trip?page=2#day-2026-04-12");

	const searchOpened = buildPhotoUrl(
		"/search",
		new URLSearchParams("q=beach&mode=visual"),
		{ path: "2026/IMG_001.JPG", section: "photos" },
	);
	assert.equal(
		searchOpened,
		"/search?q=beach&mode=visual&photo=2026%2FIMG_001.JPG&section=photos",
	);

	const searchClosed = buildPhotoUrl(
		"/search",
		new URLSearchParams(searchOpened.split("?")[1]),
		null,
	);
	assert.equal(searchClosed, "/search?q=beach&mode=visual");
});
