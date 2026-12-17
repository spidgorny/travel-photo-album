import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import sharp from "sharp";
import { inspectFileEnrichment } from "../lib/media/enrichment-status.ts";
import {
	setFaceKvClientProvider,
	writeStoredFaceDataForFile,
	writeStoredMetaForFile,
} from "../lib/media/file-meta.ts";
import {
	setVisualStoreClientProvider,
	writeStoredVisualRecord,
} from "../lib/search/visual-store.ts";
import { computeVisualFingerprint } from "../lib/search/visual-indexing.ts";
import { getThumbKvClient } from "../lib/media/thumb-store.ts";

function createKvFake() {
	const values = new Map<string, string>();
	const sets = new Map<string, Set<string>>();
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
		async mGet(keys: string[]) {
			return keys.map((key) => values.get(key) ?? null);
		},
		multi() {
			const operations: Array<() => void> = [];
			const multi = {
				set(key: string, value: string) {
					operations.push(() => values.set(key, value));
					return multi;
				},
				sAdd(key: string, member: string) {
					operations.push(() => {
						const members = sets.get(key) ?? new Set<string>();
						members.add(member);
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
	return client;
}

test("inspectFileEnrichment reports completed description, visual, and face records", async (t) => {
	const root = await mkdtemp(path.join(os.tmpdir(), "enrichment-status-"));
	const thumbPath = path.join(root, "thumbs");
	const section = { name: "trip", path: root, thumbPath };
	const filePath = ["2024", "a.jpg"];
	const variant = "w256-jpeg";
	const thumbnail = await sharp({
		create: { width: 8, height: 6, channels: 3, background: "blue" },
	})
		.jpeg()
		.toBuffer();
	await mkdir(path.join(thumbPath, "2024"), { recursive: true });
	await writeFile(path.join(thumbPath, "2024", "a.jpg"), thumbnail);
	await writeStoredMetaForFile(section, filePath, {
		COMPUTED: { Width: 8, Height: 6 },
		date: "2024-02-02",
		description: "A blue frame",
	});

	const server = createServer((_req, res) => {
		res.setHeader("Content-Type", "application/json");
		res.end(JSON.stringify({ model_id: "test-model" }));
	});
	server.listen(0, "127.0.0.1");
	await once(server, "listening");
	const address = server.address();
	assert(address && typeof address !== "string");
	const originalEnv = { ...process.env };
	const originalVisualProvider = getThumbKvClient;
	const kv = createKvFake();
	setFaceKvClientProvider(async () => kv as never);
	setVisualStoreClientProvider(async () => kv as never);
	process.env.SIGLIP_URL = `http://127.0.0.1:${address.port}`;
	t.after(async () => {
		setVisualStoreClientProvider(originalVisualProvider);
		setFaceKvClientProvider(null);
		process.env = originalEnv;
		server.closeAllConnections();
		await new Promise<void>((resolve) => server.close(() => resolve()));
		await rm(root, { recursive: true, force: true });
	});

	const beforeVisual = await inspectFileEnrichment({
		section,
		filePath,
		variant,
		meta: { COMPUTED: { Width: 8, Height: 6 }, date: "2024-02-02", description: "A blue frame" },
	});
	assert.equal(beforeVisual.hasDescription, true);
	assert.equal(beforeVisual.hasVisual, false);
	assert.equal(beforeVisual.visualReason, "missing-record");
	assert.equal(beforeVisual.hasFace, false);

	await writeStoredVisualRecord({
		modelId: "test-model",
		sectionName: section.name,
		filePath: filePath.join("/"),
		date: "2024-02-02",
		fingerprint: computeVisualFingerprint("test-model", "2024-02-02", thumbnail),
		vector: [0.25, 0.5],
	});
	await writeStoredFaceDataForFile(section, filePath, {
		model: "buffalo_l",
		analyzedAt: "2026-12-17T10:00:00Z",
		personNames: [],
		faces: [],
	});

	const complete = await inspectFileEnrichment({
		section,
		filePath,
		variant,
		meta: { COMPUTED: { Width: 8, Height: 6 }, date: "2024-02-02", description: "A blue frame" },
	});
	assert.equal(complete.hasDescription, true);
	assert.equal(complete.hasVisual, true);
	assert.equal(complete.hasFace, true);
});
