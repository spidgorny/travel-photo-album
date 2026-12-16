import assert from "node:assert/strict";
import { test } from "node:test";
import { generateMetadata as generateAlbumMetadata } from "../app/albums/[section]/[[...folder]]/page";
import { generateMetadata as generateSearchMetadata } from "../app/search/page";
import { getConfig } from "../lib/config/config";

test("album metadata uses the decoded collection and complete folder path", async (t) => {
	const sectionName = getConfig().sections[0]?.name;
	if (!sectionName) {
		t.skip("No collection is configured");
		return;
	}
	const params = Promise.resolve({
		section: encodeURIComponent(sectionName),
		folder: ["Summer%20trip", "Sea%20%26%20sun"],
	});
	assert.deepEqual(await generateAlbumMetadata({ params }), {
		title: `${sectionName}/Summer trip/Sea & sun`,
		description: `Browse photos and videos in ${sectionName}/Summer trip/Sea & sun.`,
	});
	assert.equal(
		(
			await generateAlbumMetadata({
				params: Promise.resolve({ section: encodeURIComponent(sectionName) }),
			})
		).title,
		sectionName,
	);
	await assert.rejects(
		generateAlbumMetadata({
			params: Promise.resolve({
				section: encodeURIComponent(sectionName),
				folder: ["%2F"],
			}),
		}),
	);
});

test("search metadata reflects the active query or the search landing page", async () => {
	assert.deepEqual(await generateSearchMetadata({}), {
		title: "Search",
		description: "Search your photo archive by description, city, or person.",
	});
	assert.deepEqual(
		await generateSearchMetadata({
			searchParams: Promise.resolve({ q: [" sea views ", "ignored"] }),
		}),
		{
			title: "Search: sea views",
			description: "Search your photo archive for sea views.",
		},
	);
});
