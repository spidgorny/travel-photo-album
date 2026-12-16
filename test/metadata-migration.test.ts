import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:net";
import { test } from "node:test";

test("migrates registered metadata without an accessible collection", async () => {
	const listener = createServer().listen(0, "127.0.0.1");
	await once(listener, "listening");
	const address = listener.address();
	assert(address && typeof address !== "string");
	await new Promise<void>((resolve, reject) =>
		listener.close((error) => (error ? reject(error) : resolve())),
	);
	const redis = spawn(
		"redis-server",
		[
			"--port",
			String(address.port),
			"--bind",
			"127.0.0.1",
			"--save",
			"",
			"--appendonly",
			"no",
		],
		{ stdio: "ignore" },
	);
	process.env.THUMB_KV_URL = `redis://127.0.0.1:${address.port}`;
	process.env.KV_METADATA_VERSION = "1";
	const { closeThumbKvClient, getThumbKvClient } =
		await import("../lib/media/thumb-store.ts");
	try {
		const { readStoredMetaForFile, updateStoredMetaForFile, writeStoredMetaForFile } =
			await import("../lib/media/file-meta.ts");
		const { getLegacyMetadataDirectoryKeys, getV2MetadataFileKey } =
			await import("../lib/media/metadata-dao.ts");
		const { migrateMetadataSections } =
			await import("../scripts/migrate-metadata-v2.ts");
		const section = {
			name: "offline",
			path: "/nonexistent-migration-test-root",
		};
		const filePath = ["trip", "photo.jpg"];
		await writeStoredMetaForFile(section, filePath, {
			COMPUTED: {},
			description: "offline",
		});
		const client = await getThumbKvClient();
		assert(client);
		const unregisteredPath = ["unregistered", "other.jpg"];
		const [unregisteredKey] = getLegacyMetadataDirectoryKeys(
			section,
			unregisteredPath,
		);
		await client.set(
			unregisteredKey,
			JSON.stringify({
				"other.jpg": { COMPUTED: {}, description: "unregistered" },
			}),
		);
		process.env.KV_METADATA_VERSION = "2";
		const preview = await migrateMetadataSections([section], {
			apply: false,
			checkUnmapped: true,
			registryOnly: true,
		});
		assert.equal(preview.created, 1);
		assert.equal(preview.unmapped, 1);
		assert.equal(
			await client.get(getV2MetadataFileKey(section, filePath)),
			null,
		);
		const result = await migrateMetadataSections([section], {
			apply: true,
			checkUnmapped: true,
			registryOnly: true,
		});
		assert.equal(result.failures, 0);
		assert.equal(result.unmapped, 1);
		assert.equal(
			(await readStoredMetaForFile(section, filePath))?.description,
			"offline",
		);
		assert.equal(
			(await readStoredMetaForFile(section, unregisteredPath))?.description,
			"unregistered",
		);
		assert.notEqual(await client.get(unregisteredKey), null);
		delete process.env.KV_METADATA_VERSION;
		const newPath = ["trip", "new.jpg"];
		await writeStoredMetaForFile(section, newPath, {
			COMPUTED: {},
			description: "v2 by default",
		});
		assert.equal(
			JSON.parse((await client.get(getV2MetadataFileKey(section, newPath)))!)
				.description,
			"v2 by default",
		);
		assert.equal(
			(await readStoredMetaForFile(section, newPath))?.description,
			"v2 by default",
		);
		await Promise.all(
			Array.from({ length: 20 }, () =>
				updateStoredMetaForFile(section, newPath, (current) => ({
					...(current ?? { COMPUTED: {} }),
					count: Number(current?.count ?? 0) + 1,
				})),
			),
		);
		assert.equal((await readStoredMetaForFile(section, newPath))?.count, 20);
		const racePath = ["legacy-race", "photo.jpg"];
		const [raceKey] = getLegacyMetadataDirectoryKeys(section, racePath);
		await client.set(raceKey, JSON.stringify({
			"photo.jpg": { COMPUTED: {}, description: "before" },
		}));
		let legacyWrite: Promise<unknown> | undefined;
		await updateStoredMetaForFile(section, racePath, (current) => {
			legacyWrite ??= client.set(raceKey, JSON.stringify({
				"photo.jpg": { COMPUTED: {}, description: "concurrent edit" },
			}));
			return { ...(current ?? { COMPUTED: {} }), count: 1 };
		});
		await legacyWrite;
		assert.equal((await readStoredMetaForFile(section, racePath))?.description, "concurrent edit");
	} finally {
		await closeThumbKvClient();
		redis.kill("SIGTERM");
		await once(redis, "exit");
	}
});
