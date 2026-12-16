import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { readDirectoryMetaFile } from "../lib/media/file-meta.ts";

test("disk metadata updates are serialized across processes", async () => {
	const root = await mkdtemp(path.join(os.tmpdir(), "metadata-concurrency-"));
	const worker = `
		const {updateStoredMetaForFile} = await import("./lib/media/file-meta.ts");
		const section = {name:"test", path:process.argv[1], thumbPath:process.argv[1]};
		for (let i=0;i<8;i++) {
			await updateStoredMetaForFile(section, ["photo.jpg"], current => ({
				...(current ?? {COMPUTED:{}}), count:Number(current?.count ?? 0)+1
			}));
			await updateStoredMetaForFile(section, [process.argv[2]+".jpg"], current => ({
				...(current ?? {COMPUTED:{}}), value:process.argv[2]
			}));
		}
	`;
	try {
		await Promise.all(
			Array.from({ length: 4 }, (_, index) => new Promise<void>((resolve, reject) => {
				const child = spawn(
					process.execPath,
					["--import", "tsx", "--input-type=module", "-e", worker, root, String(index)],
					{ env: { ...process.env, THUMB_KV_URL: "" }, stdio: ["ignore", "ignore", "pipe"] },
				);
				let stderr = "";
				child.stderr.on("data", (chunk) => { stderr += chunk; });
				child.on("error", reject);
				child.on("exit", (code) => code === 0 ? resolve() : reject(new Error(stderr)));
			})),
		);
		const metadata = readDirectoryMetaFile(path.join(root, "meta.json"));
		assert.equal(metadata["photo.jpg"].count, 32);
		for (let i = 0; i < 4; i++) assert.equal(metadata[`${i}.jpg`].value, String(i));
		await writeFile(path.join(root, "meta.json"), "{bad json");
		assert.throws(() => readDirectoryMetaFile(path.join(root, "meta.json")), SyntaxError);
		await writeFile(path.join(root, "meta.json"), "[]");
		assert.throws(() => readDirectoryMetaFile(path.join(root, "meta.json")), /Invalid metadata directory/);
	} finally {
		await rm(root, { recursive: true, force: true });
	}
});
