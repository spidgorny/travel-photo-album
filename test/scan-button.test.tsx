import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { SWRConfig } from "swr";
import {
	isSectionListingKey,
	ScanButton,
	SubFolders,
} from "../app/_components/nav/section-folders";
import { ScanList } from "../app/_components/scan-list";
import { freshFetcher } from "../lib/api/http";

test("scan refresh targets only listing and gallery requests for the scanned collection", () => {
	for (const key of [
		"/api/files/photos%20%231",
		"/api/files/photos%20%231/trip",
		"/api/dates/photos%20%231/trip?page=2",
		"/api/filesByDate/photos%20%231/trip/undated",
	]) {
		assert.equal(isSectionListingKey(key, "photos #1"), true, key);
	}
	for (const key of ["/api/files/photos%20%231-other", "/api/meta/photos%20%231", null]) {
		assert.equal(isSectionListingKey(key, "photos #1"), false);
	}
});

test("folder listing requests bypass old browser cache entries", async (t) => {
	const fetch = t.mock.method(globalThis, "fetch", async (_input: string | URL | Request, options?: RequestInit) => {
		assert.equal(options?.cache, "no-store");
		return Response.json({ files: [{ path: "Hackathon", isDir: true }] });
	});
	assert.deepEqual(await freshFetcher("/api/files/photos"), {
		files: [{ path: "Hackathon", isDir: true }],
	});
	assert.equal(fetch.mock.callCount(), 1);
});

test("scan control identifies the selected nested folder", () => {
	const html = renderToStaticMarkup(
		createElement(ScanButton, {
			section: { id: 0, name: "photos" },
			folderPath: "trip/day",
			label: "Scan / rescan folder",
		}),
	);
	assert.match(html, /Scan \/ rescan folder/);
	assert.match(html, /Scan trip\/day recursively/);
});

test("folder entries remain navigable without individual scan buttons", () => {
	const html = renderToStaticMarkup(
		createElement(
			SWRConfig,
			{
				value: {
					fallback: {
						"/api/files/photos": {
							files: [{ path: "trip", isDir: true }],
						},
					},
				},
			},
			createElement(SubFolders, {
				section: { id: 0, name: "photos" },
				activeFolder: "",
				thePath: "",
			}),
		),
	);
	assert.match(html, /href="\/albums\/photos\/trip"/);
	assert.match(html, /aria-label="Expand trip"/);
	assert.doesNotMatch(html, /aria-label="Scan trip recursively"/);
});

test("scan history reports inaccessible folders", () => {
	const html = renderToStaticMarkup(
		createElement(
			SWRConfig,
			{
				value: {
					fallback: {
						"/api/scans": {
							workers: 1,
							processes: [],
							scans: [
								{
									id: "scan",
									section: "photos",
									folder: [],
									state: "completed",
									createdAt: 0,
									finishedAt: null,
									failure: null,
									progress: {
										directories: 1,
										files: 1,
										enqueued: 1,
										skipped: 0,
										inaccessibleDirectories: 1,
									},
									logs: ["Skipped inaccessible folder blocked: EPERM"],
								},
							],
						},
					},
				},
			},
			createElement(ScanList),
		),
	);
	assert.match(html, /1 inaccessible folder/);
	assert.match(html, /Skipped inaccessible folder blocked: EPERM/);
});
