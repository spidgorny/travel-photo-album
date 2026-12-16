import assert from "node:assert/strict";
import { test } from "node:test";
import {
	searchIndexedLibrary,
	SearchIndexUnavailableError,
} from "../lib/search/search-index.ts";

test("search reports missing configuration and missing index", async (t) => {
	const oldKey = process.env.TYPESENSE_API_KEY;
	const oldUrl = process.env.TYPESENSE_URL;
	try {
		delete process.env.TYPESENSE_API_KEY;
		await assert.rejects(
			searchIndexedLibrary("photo", []),
			SearchIndexUnavailableError,
		);
		process.env.TYPESENSE_API_KEY = "test";
		process.env.TYPESENSE_URL = "http://localhost:8108";
		t.mock.method(
			globalThis,
			"fetch",
			async () => new Response("missing", { status: 404 }),
		);
		await assert.rejects(
			searchIndexedLibrary("photo", []),
			/search index is missing/,
		);
	} finally {
		if (oldKey === undefined) delete process.env.TYPESENSE_API_KEY;
		else process.env.TYPESENSE_API_KEY = oldKey;
		if (oldUrl === undefined) delete process.env.TYPESENSE_URL;
		else process.env.TYPESENSE_URL = oldUrl;
	}
});

test("search pages through groups across sections beyond the old 200-result cap", async (t) => {
	const oldKey = process.env.TYPESENSE_API_KEY;
	const oldUrl = process.env.TYPESENSE_URL;
	process.env.TYPESENSE_API_KEY = "test";
	process.env.TYPESENSE_URL = "http://localhost:8108";
	const documents = Array.from({ length: 240 }, (_, index) => ({
		section_id: index % 2,
		section_name: index % 2 ? "two" : "one",
		folder: `folder${String(index).padStart(3, "0")}`,
		date: "2026-01-01",
		file_path: `folder${index}/photo.jpg`,
		file_name: "photo.jpg",
		group_key: `group${index}`,
	}));
	try {
		t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL) => {
			const url = new URL(String(input));
			if (url.pathname.endsWith("/documents/search")) {
				assert.equal(url.searchParams.get("filter_by"), "section_id:=[0,1]");
				const size = Number(url.searchParams.get("per_page"));
				const page = Number(url.searchParams.get("page"));
				return Response.json({
					grouped_hits: documents
						.slice((page - 1) * size, page * size)
						.map((document) => ({
							found: 1,
							hits: [{ document }],
						})),
				});
			}
			if (url.pathname.includes("/documents/"))
				return new Response("missing", { status: 404 });
			return Response.json({});
		});
		const sections = [
			{ id: 0, name: "one" },
			{ id: 1, name: "two" },
		];
		const pages = await Promise.all(
			Array.from({ length: 8 }, (_, index) =>
				searchIndexedLibrary("photo", sections, 30, index + 1),
			),
		);
		assert.equal(pages.flat().length, 240);
		assert.equal(new Set(pages.flat().map((entry) => entry.folder)).size, 240);
		assert.equal(pages[7][0].folder, "folder210");
		assert.deepEqual(await searchIndexedLibrary("photo", sections, 30, 9), []);
	} finally {
		if (oldKey === undefined) delete process.env.TYPESENSE_API_KEY;
		else process.env.TYPESENSE_API_KEY = oldKey;
		if (oldUrl === undefined) delete process.env.TYPESENSE_URL;
		else process.env.TYPESENSE_URL = oldUrl;
	}
});
