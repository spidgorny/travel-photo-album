import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import {
	processFaceJob,
	faceWorkerJobNames,
} from "../lib/media/face-worker.ts";
import { faceJobActions } from "../lib/media/face-jobs.ts";
import type { FaceAnalyzer } from "../lib/media/face-analyzer.ts";
import {
	readStoredFaceDataForFile,
	setFaceKvClientProvider,
} from "../lib/media/file-meta.ts";
import { searchIndexedLibrary } from "../lib/search/search-index.ts";
import { setPeopleStoreClientProvider } from "../lib/faces/people-store.ts";
import type { StoredFaceMetadata } from "../lib/media/files-types.ts";

function createFaceKvFake() {
	const values = new Map<string, string>();
	const sets = new Map<string, Set<string>>();
	const hashes = new Map<string, Map<string, string>>();
	const client = {
		async get(key: string) {
			return values.get(key) ?? null;
		},
		async set(key: string, value: string) {
			values.set(key, value);
			return "OK";
		},
		async sAdd(key: string, member: string) {
			const members = sets.get(key) ?? new Set<string>();
			members.add(member);
			sets.set(key, members);
			return members.size;
		},
		async del(key: string) {
			values.delete(key);
			return 1;
		},
		async hGetAll(key: string) {
			const hash = hashes.get(key);
			return hash ? Object.fromEntries(hash) : {};
		},
		async hSet(key: string, field: string, value: string) {
			const hash = hashes.get(key) ?? new Map<string, string>();
			hash.set(field, value);
			hashes.set(key, hash);
			return 1;
		},
		async hDel(key: string, field: string) {
			const hash = hashes.get(key);
			if (!hash) return 0;
			const deleted = hash.delete(field) ? 1 : 0;
			if (!hash.size) hashes.delete(key);
			return deleted;
		},
		async mGet(keys: string[]) {
			return keys.map((key) => values.get(key) ?? null);
		},
		async sRem(key: string, member: string) {
			sets.get(key)?.delete(member);
			return 1;
		},
		async sMembers(key: string) {
			return [...(sets.get(key) ?? [])];
		},
		async sCard(key: string) {
			return sets.get(key)?.size ?? 0;
		},
	};
	return { client, values, sets };
}

function createFaceAnalysis(names: string[]): StoredFaceMetadata {
	return {
		model: "buffalo_l",
		analyzedAt: "2026-12-17T10:00:00Z",
		personNames: names,
		faces:
			names.length > 0
				? names.map((name, index) => ({
						faceId: `face-${index + 1}`,
						box: { x: 1 + index * 4, y: 2, width: 3, height: 4 },
						detectorScore: 0.99,
						embedding: [0.125, 0.25, 0.5],
						personId: name.toLowerCase(),
						personName: name,
						matchScore: 0.9,
					}))
				: [
						{
							faceId: "face-1",
							box: { x: 1, y: 2, width: 3, height: 4 },
							detectorScore: 0.99,
							embedding: [0.125, 0.25, 0.5],
						},
					],
	};
}

function createAnalyzer(
	responses: StoredFaceMetadata[],
): FaceAnalyzer & { calls: number } {
	let calls = 0;
	return {
		get calls() {
			return calls;
		},
		async analyze() {
			const response = responses[Math.min(calls, responses.length - 1)];
			calls += 1;
			return response;
		},
		async close() {},
	};
}

type FakeTypesenseCollections = Map<
	string,
	{
		name: string;
		fields: unknown[];
		documents: Map<string, Record<string, unknown>>;
	}
>;

function createFakeTypesense() {
	const collections: FakeTypesenseCollections = new Map();
	const matchesFilters = (
		document: Record<string, unknown>,
		filterBy: string | null,
	) => {
		if (!filterBy) return true;
		for (const part of filterBy.split("&&")) {
			const [field, rawValue] = part.split(":=");
			if (!field || rawValue === undefined) continue;
			const value = rawValue.trim();
			if (field === "section_id") {
				if (value.startsWith("[") && value.endsWith("]")) {
					const allowed = value
						.slice(1, -1)
						.split(",")
						.map((item) => Number(item));
					if (!allowed.includes(Number(document.section_id))) return false;
				} else if (Number(document.section_id) !== Number(value)) {
					return false;
				}
			} else if (String(document[field] ?? "") !== value) {
				return false;
			}
		}
		return true;
	};
	const matchesQuery = (
		document: Record<string, unknown>,
		query: string,
		queryBy: string,
	) => {
		if (!query || query === "*") return true;
		const needle = query.toLowerCase();
		return queryBy
			.split(",")
			.map((field) => field.trim())
			.filter(Boolean)
			.some((field) => {
				const raw = document[field];
				const values = Array.isArray(raw) ? raw : [raw];
				return values.some(
					(value) =>
						typeof value === "string" && value.toLowerCase().includes(needle),
				);
			});
	};

	const server = createServer(async (req, res) => {
		let raw = "";
		for await (const chunk of req) raw += String(chunk);
		const url = new URL(req.url ?? "/", "http://localhost");
		const send = (status: number, body: unknown) => {
			res.statusCode = status;
			res.setHeader("Content-Type", "application/json");
			res.end(typeof body === "string" ? body : JSON.stringify(body));
		};
		const parts = url.pathname
			.split("/")
			.filter(Boolean)
			.map(decodeURIComponent);
		if (parts[0] !== "collections") return send(404, {});
		if (parts.length === 1 && req.method === "POST") {
			const body = JSON.parse(raw) as { name: string; fields: unknown[] };
			collections.set(body.name, { ...body, documents: new Map() });
			return send(200, body);
		}
		const collection = collections.get(parts[1] ?? "");
		if (!collection) return send(404, {});
		if (parts.length === 2 && req.method === "GET") {
			return send(200, { name: collection.name, fields: collection.fields });
		}
		if (parts[2] === "documents" && parts[3] === "import") {
			const lines = raw.split("\n").filter((line) => line.trim());
			for (const line of lines) {
				const document = JSON.parse(line) as Record<string, unknown>;
				if (typeof document.id === "string")
					collection.documents.set(document.id, document);
			}
			return send(
				200,
				lines.map(() => JSON.stringify({ success: true })).join("\n"),
			);
		}
		if (parts[2] === "documents" && parts[3] === "search") {
			const params = url.searchParams;
			const filterBy = params.get("filter_by");
			const query = params.get("q") ?? "*";
			const queryBy = params.get("query_by") ?? "";
			const matched = [...collection.documents.values()].filter(
				(document) =>
					matchesFilters(document, filterBy) &&
					matchesQuery(document, query, queryBy),
			);
			const groupBy = params.get("group_by");
			if (groupBy) {
				const groups = new Map<string, Record<string, unknown>[]>();
				for (const document of matched) {
					const key = String(document[groupBy] ?? "");
					groups.set(key, [...(groups.get(key) ?? []), document]);
				}
				return send(200, {
					grouped_hits: [...groups.values()].map((hits) => ({
						found: hits.length,
						hits: [{ document: hits[0] }],
					})),
				});
			}
			const perPage = Number(params.get("per_page") ?? 10);
			const page = Number(params.get("page") ?? 1);
			const slice = matched.slice((page - 1) * perPage, page * perPage);
			return send(200, {
				found: matched.length,
				hits: slice.map((document) => ({ document })),
			});
		}
		if (parts[2] === "documents" && parts.length === 4) {
			const documentId = parts[3];
			if (req.method === "GET") {
				const document = collection.documents.get(documentId);
				return document ? send(200, document) : send(404, {});
			}
			if (req.method === "DELETE") {
				collection.documents.delete(documentId);
				return send(200, {});
			}
			if (req.method === "POST") {
				const document = JSON.parse(raw) as Record<string, unknown>;
				if (typeof document.id === "string")
					collection.documents.set(document.id, document);
				return send(200, document);
			}
		}
		if (
			parts[2] === "documents" &&
			parts.length === 3 &&
			req.method === "DELETE"
		) {
			for (const [id, document] of collection.documents) {
				if (matchesFilters(document, url.searchParams.get("filter_by"))) {
					collection.documents.delete(id);
				}
			}
			return send(200, {});
		}
		return send(404, {});
	});
	return { server, collections };
}

test("face analysis stores Kvrocks metadata first, hides embeddings on read, and syncs person search", async (t) => {
	const { server: typesenseServer, collections } = createFakeTypesense();
	typesenseServer.listen(0, "127.0.0.1");
	await once(typesenseServer, "listening");
	const address = typesenseServer.address();
	assert(address && typeof address !== "string");
	const originalEnv = { ...process.env };
	const kv = createFaceKvFake();
	setFaceKvClientProvider(async () => kv.client as never);
	setPeopleStoreClientProvider(async () => kv.client as never);
	t.after(async () => {
		setFaceKvClientProvider(null);
		setPeopleStoreClientProvider((await import("../lib/media/thumb-store.ts")).getThumbKvClient);
		process.env = originalEnv;
		typesenseServer.closeAllConnections();
		await new Promise<void>((resolve) =>
			typesenseServer.close(() => resolve()),
		);
	});

	process.env.TYPESENSE_URL = `http://127.0.0.1:${address.port}`;
	process.env.TYPESENSE_API_KEY = "test";
	process.env.TYPESENSE_SEARCH_ENTRIES_COLLECTION = "test_entries";
	process.env.TYPESENSE_SEARCH_GROUPS_COLLECTION = "test_groups";

	const root = await mkdtemp(path.join(os.tmpdir(), "face-worker-"));
	await mkdir(path.join(root, "2024"), { recursive: true });
	await writeFile(path.join(root, "2024", "20240202-beach.jpg"), "image");
	await writeFile(path.join(root, "2024", "20240203-unknown.jpg"), "image");
	const section = { id: 0, name: "trip", path: root };
	const filePath = ["2024", "20240202-beach.jpg"];
	const analyzer = createAnalyzer([createFaceAnalysis(["Alice", "Bob"])]);

	const result = await processFaceJob(
		faceWorkerJobNames.analyzeFaces,
		{
			action: faceJobActions.analyzeFaces,
			sectionId: 0,
			section,
			filePath,
		},
		{ analyzer },
	);
	assert.equal(result.skipped, false);
	assert.equal(result.faces, 2);
	assert.deepEqual(result.personNames, ["Alice", "Bob"]);
	assert.equal(analyzer.calls, 1);
	assert.equal(result.search, "updated");

	// No known people case (still detects and stores faces).
	const unknownResult = await processFaceJob(
		faceWorkerJobNames.analyzeFaces,
		{
			action: faceJobActions.analyzeFaces,
			sectionId: 0,
			section,
			filePath: ["2024", "20240203-unknown.jpg"],
		},
		{ analyzer: createAnalyzer([createFaceAnalysis([])]) },
	);
	assert.equal(unknownResult.faces, 1);
	assert.deepEqual(unknownResult.personNames, []);
	assert.equal(unknownResult.search, "removed");

	// Stored record retains the sensitive embedding in Kvrocks.
	const storedRaw = [...kv.values.values()].find((value) =>
		value.includes('"Alice"'),
	);
	assert(storedRaw);
	assert.match(storedRaw!, /"embedding":\[0.125,0.25,0.5\]/);
	const readable = await readStoredFaceDataForFile(section, filePath);
	assert.deepEqual(readable?.personNames, ["Alice", "Bob"]);
	assert.equal("embedding" in (readable?.faces?.[0] ?? {}), false);

	// Searchable projection has one entry per matched person and groups by folder/day.
	const groups = await searchIndexedLibrary("Alice", [section]);
	assert.equal(groups.length, 1);
	assert.equal(groups[0].matchingFileCount, 1);
	assert.equal(groups[0].folder, "2024");
	assert.equal(groups[0].date, "2024-02-02");
	assert.deepEqual(groups[0].previewFiles, ["2024/20240202-beach.jpg"]);
	assert.equal((await searchIndexedLibrary("Bob", [section])).length, 1);
	assert.equal((await searchIndexedLibrary("Carol", [section])).length, 0);

	// Re-running unchanged reuses Kvrocks metadata and repairs Typesense.
	const repaired = await processFaceJob(
		faceWorkerJobNames.analyzeFaces,
		{
			action: faceJobActions.analyzeFaces,
			sectionId: 0,
			section,
			filePath,
		},
		{ analyzer },
	);
	assert.equal(repaired.skipped, true);
	assert.equal(repaired.reason, "already-analyzed");
	assert.equal(analyzer.calls, 1);

	// Force re-analysis to "no known people" clears stale person names from Typesense.
	await processFaceJob(
		faceWorkerJobNames.analyzeFaces,
		{
			action: faceJobActions.analyzeFaces,
			sectionId: 0,
			section,
			filePath,
			force: true,
		},
		{ analyzer: createAnalyzer([createFaceAnalysis([])]) },
	);
	assert.equal((await searchIndexedLibrary("Alice", [section])).length, 0);
	const entries = collections.get("test_entries")?.documents;
	assert.equal(entries?.size, 0);
});

test("a Typesense failure keeps Kvrocks face metadata and retries reuse it without re-running the model", async (t) => {
	const kv = createFaceKvFake();
	setFaceKvClientProvider(async () => kv.client as never);
	setPeopleStoreClientProvider(async () => kv.client as never);
	t.after(() => setFaceKvClientProvider(null));

	const root = await mkdtemp(path.join(os.tmpdir(), "face-worker-retry-"));
	await writeFile(path.join(root, "holiday.jpg"), "image");
	t.after(() => rm(root, { recursive: true, force: true }));
	const section = { id: 0, name: "trip", path: root };
	const filePath = ["holiday.jpg"];
	const analyzer = createAnalyzer([createFaceAnalysis(["Alice"])]);
	const payload = {
		action: faceJobActions.analyzeFaces,
		sectionId: 0,
		section,
		filePath,
	};

	await assert.rejects(
		processFaceJob(faceWorkerJobNames.analyzeFaces, payload, {
			analyzer,
			syncSearch: async () => {
				throw new Error("simulated Typesense outage");
			},
		}),
		/simulated Typesense outage/,
	);
	assert.equal(analyzer.calls, 1);
	const stored = await readStoredFaceDataForFile(section, filePath);
	assert.deepEqual(stored?.personNames, ["Alice"]);

	// Retry succeeds using the already-persisted faces instead of running inference again.
	const retried = await processFaceJob(
		faceWorkerJobNames.analyzeFaces,
		payload,
		{
			analyzer,
			syncSearch: async () => "updated",
		},
	);
	assert.equal(retried.skipped, true);
	assert.equal(retried.reason, "already-analyzed");
	assert.equal(analyzer.calls, 1);
	assert.equal(retried.search, "updated");
});
