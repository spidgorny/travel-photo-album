import assert from "node:assert/strict";
import { test } from "node:test";
import {
	GET as randomImage,
	OPTIONS as randomImageOptions,
	buildRandomImageLinks,
	selectRandomItem,
} from "../app/api/random/route.ts";

test("selectRandomItem picks values deterministically and handles empty lists", () => {
	assert.equal(selectRandomItem([]), null);
	const items = ["a", "b", "c"];
	assert.equal(selectRandomItem(items, () => 0), "a");
	assert.equal(selectRandomItem(items, () => 0.5), "b");
	assert.equal(selectRandomItem(items, () => 0.99), "c");
	assert.equal(selectRandomItem(items, () => 2), "c");
	assert.equal(selectRandomItem(items, () => -1), "a");
	assert.equal(selectRandomItem(items, () => Number.NaN), "a");
});

test("buildRandomImageLinks returns encoded absolute links honoring proxy headers", () => {
	const request = new Request("http://127.0.0.1:4567/api/random", {
		headers: {
			"x-forwarded-proto": "https",
			"x-forwarded-host": "photos.lan",
		},
	});
	assert.deepEqual(
		buildRandomImageLinks(request, "volumes-photo-new", [
			"2024",
			"Jemma & co",
			"Я 9.jpg",
		]),
		{
			thumbnailUrl:
				"https://photos.lan/api/thumb/volumes-photo-new/2024/Jemma%20%26%20co/%D0%AF%209.jpg",
			imageUrl:
				"https://photos.lan/api/photo/volumes-photo-new/2024/Jemma%20%26%20co/%D0%AF%209.jpg",
			metaUrl:
				"https://photos.lan/api/meta/volumes-photo-new/2024/Jemma%20%26%20co/%D0%AF%209.jpg",
		},
	);
});

test("random image API returns CORS-enabled 404 for unknown sections", async () => {
	const response = await randomImage(
		new Request("http://localhost:4567/api/random?section=definitely-missing"),
	);
	assert.equal(response.status, 404);
	assert.equal(response.headers.get("access-control-allow-origin"), "*");
	assert.equal(response.headers.get("cache-control"), "no-store");
	assert.deepEqual(await response.json(), {
		status: "error",
		message: "Section not found: definitely-missing",
	});

	const options = randomImageOptions();
	assert.equal(options.status, 204);
	assert.equal(options.headers.get("access-control-allow-origin"), "*");
	assert.match(options.headers.get("access-control-allow-methods") ?? "", /GET/);
});
