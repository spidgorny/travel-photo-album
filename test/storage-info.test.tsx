import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { SWRConfig } from "swr";
import { InfoSidebar } from "../app/_components/info-sidebar";
import { buildFolderListingKey, buildLegacyFolderListingKey } from "../lib/media/folder-store";
import { assertUniqueSectionNames } from "../lib/config/config";
import { inspectCachedFileEntries } from "../lib/system/storage-info";

test("cached file count follows visible folder listings and reports missing ones", async () => {
	const root = buildFolderListingKey("photos", "");
	const nested = buildFolderListingKey("photos", "z-trip");
	const orphan = buildFolderListingKey("photos", "orphan");
	const values = new Map([
		[
			root,
			JSON.stringify([
				{ path: "before.jpg", isDir: false },
				{ path: "middle.jpg", isDir: false },
				{ path: "z-trip", isDir: true },
				{ path: "zz-after.jpg", isDir: false },
				{ path: ".hidden", isDir: false },
			]),
		],
		[
			nested,
			JSON.stringify([
				{ path: "photo.jpg", isDir: false },
				{ path: "uncached", isDir: true },
			]),
		],
		[orphan, JSON.stringify([{ path: "stale.jpg", isDir: false }])],
	]);
	const requested: string[] = [];
	const result = await inspectCachedFileEntries(
		{
			async mGet(keys) {
				requested.push(...keys);
				return keys.map((key) => values.get(key) ?? null);
			},
		},
		[
			{ name: "photos", from: "middle.jpg", till: "z-trip" },
			{ name: "unscanned" },
		],
	);
	assert.deepEqual(result, { files: 2, missingListings: 2 });
	assert(!requested.includes(orphan));
});

test("invalid cached listings are reported as unavailable", async (t) => {
	const warn = t.mock.method(console, "warn", () => {});
	const result = await inspectCachedFileEntries(
		{ mGet: async () => ["not json"] },
		[{ name: "broken" }],
	);
	assert.deepEqual(result, { files: 0, missingListings: 1 });
	assert.equal(warn.mock.callCount(), 1);
});

test("folder cache keys avoid delimiter collisions and reject duplicate section names", () => {
	assert.notEqual(buildFolderListingKey("a:b", ""), buildFolderListingKey("a", "b"));
	assert.throws(() => assertUniqueSectionNames([{ name: "same" }, { name: "same" }]), /Duplicate collection name/);
});

test("storage counts use legacy listings only when their identity is unambiguous", async () => {
	const values = new Map([
		[buildLegacyFolderListingKey("safe", ""), JSON.stringify([{ path: "old.jpg", isDir: false }])],
		[buildLegacyFolderListingKey("a:b", ""), JSON.stringify([{ path: "ambiguous.jpg", isDir: false }])],
		[buildFolderListingKey("a", ""), JSON.stringify([{ path: "b", isDir: true }])],
	]);
	const result = await inspectCachedFileEntries(
		{ mGet: async (keys) => keys.map((key) => values.get(key) ?? null) },
		[{ name: "safe" }, { name: "a" }, { name: "a:b" }],
	);
	assert.deepEqual(result, { files: 1, missingListings: 2 });
});

function renderOverview(cachedFileEntries: number | null) {
	return renderToStaticMarkup(
		createElement(
			SWRConfig,
			{
				value: {
					provider: () => new Map(),
					fallback: {
						"/api/storage-info": {
							storage: {
								configuredSections: 1,
								kv: {
									configured: true,
									connectionUrl: null,
									prefix: "test",
									blobEntries: 4,
									thumbnailMetaEntries: 2,
									directoryMetaKeys: 1,
									fileMetadataEntries: 2,
									gpsEntries: 1,
									locationEntries: 1,
									descriptionEntries: 0,
									phashEntries: 2,
									cachedFileEntries,
									missingFolderListings: 1,
									totalKeys: 6,
									usedMemoryBytes: null,
									usedMemoryHuman: null,
								},
							},
							updatedAt: "2026-01-01T00:00:00Z",
						},
					},
				},
			},
			createElement(InfoSidebar, { isOpen: true, onClose: () => {} }),
		),
	).replace(/<!--.*?-->/g, "");
}

test("storage overview shows percentages of cached files without capping ratios", () => {
	const html = renderOverview(2);
	assert.match(html, /200\.0%/);
	assert.match(html, /100\.0%/);
	assert.match(html, /50\.0%/);
	assert.match(html, /0\.0%/);
	assert.match(html, /300\.0%/);
	assert.match(html, /1 folder listing\(s\) unavailable/);
	assert.match(html, /incomplete or stale/);
});

test("storage percentages are unavailable with no cached files", () => {
	for (const total of [0, null]) {
		const html = renderOverview(total);
		assert.match(html, /N\/A/);
		assert.doesNotMatch(html, /NaN|Infinity/);
	}
});
