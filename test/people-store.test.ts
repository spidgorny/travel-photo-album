import assert from "node:assert/strict";
import crypto from "node:crypto";
import { test } from "node:test";
import {
	indexFaceMetadataForPeople,
	listPeopleSummaries,
	mergePeople,
	mergePeopleMany,
	renamePerson,
	resetPeopleMemoryCache,
	setPeopleStoreClientProvider,
	getPersonPhotoGroups,
} from "../lib/faces/people-store.ts";
import {
	readStoredFaceDataForFile,
	setFaceKvClientProvider,
} from "../lib/media/file-meta.ts";
import { getThumbKvClient } from "../lib/media/thumb-store.ts";
import { getConfig } from "../lib/config/config.ts";

function createKvFake() {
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
		async del(...keys: string[]) {
			for (const key of keys) {
				values.delete(key);
				sets.delete(key);
				hashes.delete(key);
			}
			return keys.length;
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
		async sAdd(key: string, member: string) {
			const members = sets.get(key) ?? new Set<string>();
			members.add(member);
			sets.set(key, members);
			return members.size;
		},
		async sRem(key: string, member: string) {
			const members = sets.get(key);
			if (!members) return 0;
			const deleted = members.delete(member) ? 1 : 0;
			if (!members.size) sets.delete(key);
			return deleted;
		},
		async sMembers(key: string) {
			return [...(sets.get(key) ?? [])];
		},
		async sCard(key: string) {
			return sets.get(key)?.size ?? 0;
		},
	};
	return client;
}

test("face indexing creates unknown clusters, memberships, rename and merge", async (t) => {
	resetPeopleMemoryCache();
	const kv = createKvFake();
	setFaceKvClientProvider(async () => kv as never);
	setPeopleStoreClientProvider(async () => kv as never);
	t.after(() => {
		setFaceKvClientProvider(null);
		setPeopleStoreClientProvider(getThumbKvClient);
		resetPeopleMemoryCache();
	});
	process.env.FACE_CLUSTER_THRESHOLD = "0.8";

	const section = getConfig().sections.find((entry) => entry.name === "volumes-photo-new") ?? { name: "volumes-photo-new", path: "/nonexistent" };
	const filePath = ["2024", "20240202-group.jpg"];
	await indexFaceMetadataForPeople({
		section,
		filePath,
		faceMetadata: {
			model: "test-model",
			analyzedAt: "2026-12-18T10:00:00Z",
			faces: [
				{ faceId: "a", box: { x: 1, y: 1, width: 10, height: 10 }, embedding: [1, 0, 0] },
				{ faceId: "b", box: { x: 20, y: 1, width: 10, height: 10 }, embedding: [0.99, 0.1, 0] },
				{ faceId: "c", box: { x: 40, y: 1, width: 10, height: 10 }, embedding: [0, 1, 0] },
			],
		},
	});
	const stored = await readStoredFaceDataForFile(section, filePath);
	assert.equal(stored?.faces?.length, 3);
	const faces = stored?.faces ?? [];
	assert.equal(faces[0].personId, faces[1].personId, "similar faces should share a cluster");
	assert.notEqual(faces[0].personId, faces[2].personId, "dissimilar faces should split");
	assert.match(faces[0].personId ?? "", /^face-cluster-/);
	assert.equal("embedding" in (faces[0] ?? {}), false);

	const summaries = await listPeopleSummaries();
	assert.equal(summaries.length, 2);
	assert.equal(summaries.every((person) => person.photoCount === 1), true);
	assert.equal(summaries.every((person) => person.coverUrl?.includes("/api/faces/crop/")), true);
	const firstId = faces[0].personId!;
	const secondId = faces[2].personId!;

	const groups = await getPersonPhotoGroups(firstId);
	assert.equal(groups.length, 1);
	assert.equal(groups[0].date, "2024-02-02");
	assert.deepEqual(groups[0].matchingFiles, ["2024/20240202-group.jpg"]);

	const renamed = await renamePerson(firstId, "Alice");
	assert.equal(renamed.known, true);
	assert.equal(renamed.displayName, "Alice");
	const renamedFaces = (await readStoredFaceDataForFile(section, filePath))?.faces ?? [];
	assert.equal(
		renamedFaces.filter((face) => face.personId === firstId).every((face) => face.personName === "Alice"),
		true,
	);

	const merged = await mergePeople(firstId, secondId);
	assert.equal(merged.photoCount, 1);
	const afterMerge = (await readStoredFaceDataForFile(section, filePath))?.faces ?? [];
	assert.equal(afterMerge.every((face) => face.personId === firstId), true);
	assert.equal((await listPeopleSummaries()).length, 1);
});

test("legacy cluster JSON string migrates to incremental hash storage", async (t) => {
	resetPeopleMemoryCache();
	const kv = createKvFake();
	setFaceKvClientProvider(async () => kv as never);
	setPeopleStoreClientProvider(async () => kv as never);
	t.after(() => {
		setFaceKvClientProvider(null);
		setPeopleStoreClientProvider(getThumbKvClient);
		resetPeopleMemoryCache();
	});
	process.env.FACE_CLUSTER_THRESHOLD = "0.8";
	const model = "legacy-model";
	const modelHash = crypto.createHash("sha1").update(model).digest("hex");
	const legacyKey = `travel-photo-album:thumb:v1:people:v1:clusters:${modelHash}`;
	const hashKey = `travel-photo-album:thumb:v1:people:v1:clusters:v2:${modelHash}`;
	await kv.set(
		legacyKey,
		JSON.stringify({
			"face-cluster-old": { centroid: [1, 0, 0], count: 1, updatedAt: "2026-12-01T00:00:00Z" },
		}),
	);
	const section = { name: "volumes-photo-new", path: "/nonexistent" };
	await indexFaceMetadataForPeople({
		section,
		filePath: ["2024", "migrated.jpg"],
		faceMetadata: {
			model,
			analyzedAt: "2026-12-18T10:00:00Z",
			faces: [
				{ faceId: "x", box: { x: 1, y: 1, width: 10, height: 10 }, embedding: [1, 0, 0] },
			],
		},
	});
	assert.equal(await kv.get(legacyKey), null);
	const fields = await (kv as unknown as {
		hGetAll(key: string): Promise<Record<string, string>>;
	}).hGetAll(hashKey);
	assert.equal(Object.keys(fields).length, 1);
	assert.match(Object.keys(fields)[0] ?? "", /^face-cluster-/);
});

test("mergePeopleMany merges several selected clusters into one person and optionally names it", async (t) => {
	resetPeopleMemoryCache();
	const kv = createKvFake();
	setFaceKvClientProvider(async () => kv as never);
	setPeopleStoreClientProvider(async () => kv as never);
	t.after(() => {
		setFaceKvClientProvider(null);
		setPeopleStoreClientProvider(getThumbKvClient);
		resetPeopleMemoryCache();
	});
	process.env.FACE_CLUSTER_THRESHOLD = "0.99";
	const section = { name: "volumes-photo-new", path: "/nonexistent" };
	const vectors = [
		[1, 0, 0],
		[0, 1, 0],
		[0, 0, 1],
	];
	const ids: string[] = [];
	for (const [index, embedding] of vectors.entries()) {
		const filePath = ["2024", `multi-${index}.jpg`];
		await indexFaceMetadataForPeople({
			section,
			filePath,
			faceMetadata: {
				model: "multi-model",
				analyzedAt: "2026-12-18T10:00:00Z",
				faces: [
					{
						faceId: `f-${index}`,
						box: { x: 1, y: 1, width: 10, height: 10 },
						embedding,
					},
				],
			},
		});
		const stored = await readStoredFaceDataForFile(section, filePath);
		ids.push(stored?.faces?.[0]?.personId ?? "");
	}
	assert.equal(new Set(ids).size, 3);
	const result = await mergePeopleMany({
		personIds: ids,
		targetId: ids[0],
		name: "Combined Person",
	});
	assert.equal(result.person.id, ids[0]);
	assert.equal(result.person.displayName, "Combined Person");
	assert.equal(result.person.known, true);
	assert.equal(result.person.photoCount, 3);
	assert.equal(result.mergedIds.length, 2);
	const summaries = await listPeopleSummaries();
	assert.equal(summaries.length, 1);
	await assert.rejects(
		mergePeopleMany({ personIds: [ids[0]] }),
		/at least two/i,
	);
});
