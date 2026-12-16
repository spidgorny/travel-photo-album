import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import { test } from "node:test";
import {
	ensureVisualCollection, getVisualFingerprint, getVisualModelId, searchVisualLibrary,
	upsertVisualDocument, visualDocumentId, visualEmbedding,
} from "../lib/search/visual-search.ts";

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
	process.env.TYPESENSE_URL = `http://127.0.0.1:${address.port}`;
	process.env.TYPESENSE_API_KEY = "test";
	process.env.SIGLIP_URL = process.env.TYPESENSE_URL;
	try {
		const model = await getVisualModelId();
		const embedding = await visualEmbedding("image", "dGh1bWI=");
		assert.equal(model, embedding.model_id);
		await ensureVisualCollection(model, 3);
		await assert.rejects(ensureVisualCollection(model, 4), /dimension/);
		await upsertVisualDocument(model, "trip", "folder/a.jpg", "2026-01-01", "hash", embedding.vector);
		await upsertVisualDocument(model, "trip", "folder/b.jpg", "2026-01-01", "hash2", embedding.vector);
		assert.equal(await getVisualFingerprint(model, visualDocumentId("trip", "folder/a.jpg")), "hash");
		const groups = await searchVisualLibrary([{ id: 2, name: "trip" }], "beach");
		assert.equal(groups.length, 1);
		assert.equal(groups[0].matchingFileCount, 2);
		assert.deepEqual(groups[0].previewFiles, ["folder/a.jpg", "folder/b.jpg"]);
		assert.deepEqual(await searchVisualLibrary([{ id: 2, name: "trip" }], "beach", 1, 2), []);
		invalidEmbedding = true;
		await assert.rejects(visualEmbedding("text", "beach"), /Invalid SigLIP embedding/);
	} finally {
		process.env = original;
		server.close();
		await once(server, "close");
	}
});
