import assert from "node:assert/strict";
import { copyFile, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";

test("reloads changed config and reports invalid or missing files", async () => {
	const root = await mkdtemp(path.join(os.tmpdir(), "photo-album-config-"));
	const moduleDir = path.join(root, "lib", "config");
	const configPath = path.join(root, "config.json");
	const originalCwd = process.cwd();

	try {
		await mkdir(moduleDir, { recursive: true });
		await copyFile(
			path.resolve("lib/config/config.ts"),
			path.join(moduleDir, "config.ts"),
		);
		process.chdir(root);
		await writeFile(
			configPath,
			JSON.stringify({ sections: [{ name: "first" }] }),
		);
		const { getConfig } = await import(
			pathToFileURL(path.join(moduleDir, "config.ts")).href
		);
		const first = getConfig();
		assert.equal(first.sections[0].name, "first");
		assert.strictEqual(getConfig(), first);

		await writeFile(
			configPath,
			JSON.stringify({ sections: [{ name: "other" }] }),
		);
		const updated = getConfig();
		assert.equal(updated.sections[0].name, "other");
		assert.equal(first.sections[0].name, "first");

		await writeFile(configPath, "{");
		assert.throws(() => getConfig(), SyntaxError);
		await writeFile(
			configPath,
			JSON.stringify({ sections: [{ name: "third", thumbPath: "./data/thumbs" }] }),
		);
		assert.equal(getConfig().sections[0].name, "third");
		assert.equal(getConfig().sections[0].thumbPath, undefined);
		await rm(configPath);
		assert.throws(() => getConfig(), /Unable to read config.json/);
	} finally {
		process.chdir(originalCwd);
		await rm(root, { recursive: true, force: true });
	}
});
