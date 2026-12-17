import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import { test } from "node:test";
import {
	ensureVisualCollection,
	getVisualFingerprint,
	getVisualModelId,
	searchVisualLibrary,
	upsertVisualDocument,
	visualDocumentId,
	visualEmbedding,
} from "../lib/search/visual-search.ts";
import { getThumbKvClient } from "../lib/media/thumb-store.ts";
import {
	setVisualStoreClientProvider,
	writeStoredVisualRecord,
} from "../lib/search/visual-store.ts";

function createVisualKvFake() {
	const values = new Map<string, string>();
	const sets = new Map<string, Set<string>>();
	const client = {
		multi() {
			const commands: Array<() => void> = [];
			const multi = {
				set(key: string, value: string) {
					commands.push(() => values.set(key, value));
					return multi;
				},
				sAdd(key: string, member: string) {
					commands.push(() => {
						const set = sets.get(key) ?? new Set<string>();
					set.add(member);
					sets.set(key, set);
					return set.size;
					});
					return multi;
				},
				async exec() {
					commands.forEach((command) => command());
				},
			};
			return multi;
		},
		async get(key: string) {
			return values.get(key) ?? null;
		},
		async mGet(keys: string[]) {
			return keys.map((key) => values.get(key) ?? null);
		},
		async sScan(key: string, cursor: number, options: { COUNT: number }) {
			const members = [...(sets.get(key) ?? [])];
			const page = members.slice(cursor, cursor + options.COUNT);
			const next = cursor + page.length >= members.length ? 0 : cursor + page.length;
			return { cursor: next, members: page };
		},
		async sCard(key: string) {
			return sets.get(key)?.size ?? 0;
		},
	};
	return client;
}

test("visual index and search use matching model identities and group ranked hits", async () => {
	let schema: { name: string; fields: Array<{ name: string; num_dim?: number }> } | null = null;
	const documents = new Map<string, Record<string, unknown>>();
	let invalidEmbedding = false;
	const server = createServer(async (req, res) => {
		let raw = "";
		for await (const chunk of req) raw += String(chunk);
		const body = raw ? JSON.parse(raw) : {};
		const url = new URL(req.url!, "http://localhost");
		res.setHeader("Content-Type", "application/json");
		if (url.pathname === "/health") return res.end(JSON.stringify({ model_id: "model-revision" }));
		if (url.pathname === "/image" || url.pathname === "/text") {
			return res.end(JSON.stringify({ model_id: "model-revision", vector: invalidEmbedding ? [null] : [1, 0, 0] }));
		}
		if (url.pathname === "/collections" && req.method === "POST") {
			schema = body;
			return res.end(JSON.stringify(body));
		}
		if (url.pathname === `/collections/${schema?.name}`) return res.end(JSON.stringify(schema));
		if (/^\/collections\/[^/]+$/.test(url.pathname)) {
			res.statusCode = 404;
			return res.end("{}");
		}
		if (url.pathname.endsWith("/documents") && req.method === "POST") {
			documents.set(body.id, body);
			return res.end(JSON.stringify(body));
		}
		if (url.pathname.includes("/documents/")) {
			const doc = documents.get(url.pathname.split("/").at(-1)!);
			if (!doc) res.statusCode = 404;
			return res.end(JSON.stringify(doc ?? {}));
		}
		if (url.pathname === "/multi_search") {
			assert.equal(body.searches[0].per_page, 250);
			assert.match(body.searches[0].vector_query, /^embedding:\(\[/);
			return res.end(JSON.stringify({ results: [{ hits: [...documents.values()].map((document) => ({ document })) }] }));
		}
		res.statusCode = 404;
		res.end("{}");
	});
	server.listen(0, "127.0.0.1");
	await once(server, "listening");
	const address = server.address();
	assert(address && typeof address !== "string");
	const original = { ...process.env };
	const originalKvProvider = getThumbKvClient;
	const visualKv = createVisualKvFake();
	setVisualStoreClientProvider(async () => visualKv as never);
	process.env.TYPESENSE_URL = `http://127.0.0.1:${address.port}`;
	process.env.TYPESENSE_API_KEY = "test";
	process.env.SIGLIP_URL = process.env.TYPESENSE_URL;
	try {
		const model = await getVisualModelId();
		const embedding = await visualEmbedding("image", "dGh1bWI=");
		assert.equal(model, embedding.model_id);
		await ensureVisualCollection(model, 3);
		await assert.rejects(ensureVisualCollection(model, 4), /dimension/);
		const first = await writeStoredVisualRecord({
			modelId: model,
			sectionName: "trip",
			filePath: "folder/a.jpg",
			date: "2026-01-01",
			fingerprint: "hash",
			vector: embedding.vector,
		});
		const second = await writeStoredVisualRecord({
			modelId: model,
			sectionName: "trip",
			filePath: "folder/b.jpg",
			date: "2026-01-01",
			fingerprint: "hash2",
			vector: embedding.vector,
		});
		await upsertVisualDocument(first);
		await upsertVisualDocument(second);
		assert.equal(await getVisualFingerprint(model, visualDocumentId("trip", "folder/a.jpg")), "hash");
		// Simulate stale/corrupt projection metadata: Typesense ranks by vector only;
		// returned section/path/date must come from the Kvrocks canonical record.
		const projectedFirst = documents.get(first.id)!;
		projectedFirst.section_name = "stale-section";
		projectedFirst.file_path = "stale/path.jpg";
		documents.set(first.id, projectedFirst);
		const groups = await searchVisualLibrary([{ id: 2, name: "trip" }], "beach");
		assert.equal(groups.length, 1);
		assert.equal(groups[0].matchingFileCount, 2);
		assert.deepEqual(groups[0].previewFiles, ["folder/a.jpg", "folder/b.jpg"]);
		assert.equal(groups[0].sectionName, "trip");
		assert.deepEqual(await searchVisualLibrary([{ id: 2, name: "trip" }], "beach", 1, 2), []);
		invalidEmbedding = true;
		await assert.rejects(visualEmbedding("text", "beach"), /Invalid SigLIP embedding/);
	} finally {
		setVisualStoreClientProvider(originalKvProvider);
		process.env = original;
		server.close();
		await once(server, "close");
	}
});
