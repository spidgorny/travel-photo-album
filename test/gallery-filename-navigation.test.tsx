import assert from "node:assert/strict";
import { test } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { SWRConfig } from "swr";
import {
	AppRouterContext,
	type AppRouterInstance,
} from "next/dist/shared/lib/app-router-context.shared-runtime.js";
import {
	PathnameContext,
	SearchParamsContext,
} from "next/dist/shared/lib/hooks-client-context.shared-runtime.js";
import { GalleryFor } from "../app/_components/gallery";
import {
	groupPhotosByFilename,
	groupSimilarPhotosForDay,
} from "../app/_components/gallery-one-day";
import { getFilenameNavigation } from "../app/_components/filename-navigation";

const router: AppRouterInstance = {
	back() {},
	forward() {},
	refresh() {},
	push() {},
	replace() {},
	prefetch() {},
	bfcacheId: "test",
};

function renderGallery(dates: object, files: object[]) {
	return renderToStaticMarkup(
		<AppRouterContext.Provider value={router}>
			<PathnameContext.Provider value="/albums/photos/trip">
				<SearchParamsContext.Provider value={new URLSearchParams()}>
					<SWRConfig
						value={{
							provider: () => new Map(),
							fallback: {
								"/api/dates/photos/trip": dates,
								"/api/filesByDate/photos/trip/undated": { files },
							},
						}}
					>
						<GalleryFor
							section={{ id: 0, name: "photos" }}
							folder="trip"
							maxPhashDistance={28}
						/>
					</SWRConfig>
				</SearchParamsContext.Provider>
			</PathnameContext.Provider>
		</AppRouterContext.Provider>,
	);
}

test("undated-only folders use filename links while mixed folders keep date links", () => {
	const files = [{ path: "apple.jpg" }, { path: "banana.jpg" }];
	const undated = renderGallery({ dates: {}, undated: { count: 2 } }, files);
	assert.match(undated, /aria-label="Jump by filename"/);
	assert.match(undated, /href="#filename-41-50"/);
	assert.match(undated, /href="#filename-42-41"/);
	assert.doesNotMatch(undated, /aria-label="Jump to day"/);

	const mixed = renderGallery(
		{
			dates: { "2026-01-01": { count: 1 } },
			undated: { count: 1 },
		},
		files,
	);
	assert.match(mixed, /aria-label="Jump to day"/);
	assert.match(mixed, /#day-undated/);
	assert.doesNotMatch(mixed, /aria-label="Jump by filename"/);
});

test("filename sections keep similar photos separate and preserve lightbox indices", () => {
	const files = [
		{ path: "banana.jpg", phash: "0000000000000000" },
		{ path: "apple2.jpg", phash: "0000000000000000" },
		{ path: "apple1.jpg", phash: "0000000000000000" },
	];
	const groups = getFilenameNavigation(files.map((file) => file.path)).groups;
	const sections = groupPhotosByFilename(
		files.map((file) => ({
			...file,
			key: file.path,
			src: file.path,
			source: { regular: file.path, thumbnail: file.path },
			width: 1,
			height: 1,
		})),
		groups,
		28,
	);
	assert.deepEqual(
		sections.map((section) => [section.label, section.photos.length]),
		[
			["AP", 1],
			["BA", 1],
		],
	);
	assert.equal(sections[0].photos[0].groupedPhotoCount, 2);
	assert.equal(sections[0].photos[0].lightboxIndex, 2);
	assert.deepEqual(sections[0].photos[0].groupMemberIndices, [2, 1]);
	assert.equal(sections[1].photos[0].lightboxIndex, 0);
});

test("the configured pHash distance controls grouping in dated and filename galleries", () => {
	const photos = ["0000000000000000", "0000000000000001"].map((phash, index) => ({
		path: `apple${index}.jpg`,
		key: String(index),
		src: String(index),
		source: { regular: String(index), thumbnail: String(index) },
		width: 1,
		height: 1,
		phash,
	}));
	const groups = [{ anchorId: "filename-ap", label: "AP", indices: [0, 1] }];
	assert.equal(groupSimilarPhotosForDay(photos, 0).length, 2);
	assert.equal(groupSimilarPhotosForDay(photos, 1).length, 1);
	assert.equal(groupPhotosByFilename(photos, groups, 0)[0].photos.length, 2);
	assert.equal(groupPhotosByFilename(photos, groups, 1)[0].photos.length, 1);
});
