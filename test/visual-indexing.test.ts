import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import { test } from "node:test";
import {
	computeVisualFingerprint,
	indexVisualThumbnail,
	readThumbnailBuffer,
	resolveVisualDate,
} from "../lib/search/visual-indexing.ts";
import { getThumbKvClient } from "../lib/media/thumb-store.ts";
import { readStoredVisualRecord, setVisualStoreClientProvider } from "../lib/search/visual-store.ts";

test("computeVisualFingerprint is deterministic and sensitive to model, date, and bytes", () => {
	const buffer = Buffer.from("thumbnail-bytes");
	const fp = computeVisualFingerprint("siglip2:model-a", "2024-02-02", buffer);
	assert.equal(fp, computeVisualFingerprint("siglip2:model-a", "2024-02-02", Buffer.from("thumbnail-bytes")));
	assert.notEqual(fp, computeVisualFingerprint("siglip2:model-b", "2024-02-02", buffer));
	assert.notEqual(fp, computeVisualFingerprint("siglip2:model-a", "2024-02-03", buffer));
	assert.notEqual(fp, computeVisualFingerprint("siglip2:model-a", "2024-02-02", Buffer.from("other")));
	assert.match(fp, /^[0-9a-f]{64}$/);
});

test("readThumbnailBuffer returns buffer payloads and rejects missing payloads", async () => {
	const buffer = Buffer.from([0, 1, 2, 255]);
	assert.deepEqual(
		await readThumbnailBuffer({ kind: "buffer", buffer, mimeType: "image/jpeg" }),
		buffer,
	);
	await assert.rejects(
		readThumbnailBuffer({ kind: "buffer", mimeType: "image/jpeg" }),
		/Thumbnail payload missing/,
	);
});

test("resolveVisualDate prefers stored meta, then filename date, then undated", async () => {
	const section = { name: "photos", path: "/nonexistent-root" };

	assert.equal(
		await resolveVisualDate({
			section,
			filePath: ["2024", "IMG_20240202_084116.jpg"],
			meta: { date: "2023-12-31" } as never,
		}),
		"2023-12-31",
	);
	assert.equal(
		await resolveVisualDate({
			section,
			filePath: ["2024", "IMG_20240202_084116.jpg"],
			meta: null,
		}),
		"2024-02-02",
	);
	assert.equal(
		await resolveVisualDate({
			section,
			filePath: ["holiday.jpg"],
			meta: null,
		}),
		"undated",
	);
});

test("visual indexing persists to Kvrocks before attempting Typesense", async (t) => {
	const values = new Map<string, string>();
	const sets = new Map<string, Set<string>>();
	const client = {
		multi() {
			const operations: Array<() => void> = [];
			const multi = {
				set(key: string, value: string) {
					operations.push(() => values.set(key, value));
					return multi;
				},
				sAdd(key: string, value: string) {
					operations.push(() => {
						const members = sets.get(key) ?? new Set<string>();
						members.add(value);
						sets.set(key, members);
					});
					return multi;
				},
				async exec() {
					operations.forEach((operation) => operation());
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
			return {
				cursor: cursor + page.length >= members.length ? 0 : cursor + page.length,
				members: page,
			};
		},
		async sCard(key: string) {
			return sets.get(key)?.size ?? 0;
		},
	};
	const originalKvProvider = getThumbKvClient;
	setVisualStoreClientProvider(async () => client as never);
	t.after(() => setVisualStoreClientProvider(originalKvProvider));

	const server = createServer(async (req, res) => {
		let raw = "";
		for await (const chunk of req) raw += String(chunk);
		const url = new URL(req.url ?? "/", "http://localhost");
		res.setHeader("Content-Type", "application/json");
		if (url.pathname === "/health") {
			res.end(JSON.stringify({ model_id: "test-model-revision" }));
			return;
		}
		if (url.pathname === "/image") {
			res.end(JSON.stringify({ model_id: "test-model-revision", vector: [0.25, 0.5, 0.75] }));
			return;
		}
		if (url.pathname === "/collections" && req.method === "POST") {
			res.end(raw);
			return;
		}
		if (/^\/collections\/[^/]+$/.test(url.pathname)) {
			res.statusCode = 404;
			res.end("{}");
			return;
		}
		if (url.pathname.endsWith("/documents") && req.method === "POST") {
			res.statusCode = 500;
			res.end(JSON.stringify({ message: "simulated Typesense outage" }));
			return;
		}
		res.statusCode = 404;
		res.end("{}");
	});
	server.listen(0, "127.0.0.1");
	await once(server, "listening");
	const address = server.address();
	assert(address && typeof address !== "string");
	const originalEnv = { ...process.env };
	process.env.SIGLIP_URL = `http://127.0.0.1:${address.port}`;
	process.env.TYPESENSE_URL = `http://127.0.0.1:${address.port}`;
	process.env.TYPESENSE_API_KEY = "test";

	try {
		await assert.rejects(
			indexVisualThumbnail({
				section: { id: 1, name: "photos" },
				filePath: ["trip", "photo.jpg"],
				date: "2024-02-02",
				buffer: Buffer.from("thumbnail"),
			}),
			/simulated Typesense outage/,
		);

		const { visualDocumentId } = await import("../lib/search/visual-document.ts");
		const persisted = await readStoredVisualRecord(
			"test-model-revision",
			visualDocumentId("photos", "trip/photo.jpg"),
		);
		assert.deepEqual(persisted?.vector, [0.25, 0.5, 0.75]);
		assert.equal(persisted?.fingerprint, computeVisualFingerprint("test-model-revision", "2024-02-02", Buffer.from("thumbnail")));
	} finally {
		process.env = originalEnv;
		server.close();
		await once(server, "close");
	}
});
