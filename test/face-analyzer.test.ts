import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { PythonFaceAnalyzerPool } from "../lib/media/face-analyzer.ts";

test("Python face analyzer pool speaks the JSON-lines protocol and reuses workers", async () => {
	const root = await mkdtemp(path.join(os.tmpdir(), "face-analyzer-"));
	const scriptPath = path.join(root, "fake-analyzer.mjs");
	await writeFile(
		scriptPath,
		`
let buffer = "";
process.stdout.write(JSON.stringify({ ready: true, model: "fake-model", people: 2 }) + "\\n");
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
	buffer += chunk;
	let newline;
	while ((newline = buffer.indexOf("\\n")) >= 0) {
		const line = buffer.slice(0, newline);
		buffer = buffer.slice(newline + 1);
		if (!line.trim()) continue;
		const request = JSON.parse(line);
		if (request.relativeParts.includes("bad.jpg")) {
			process.stdout.write(JSON.stringify({ id: request.id, ok: false, error: "unreadable image" }) + "\\n");
			continue;
		}
		process.stdout.write(JSON.stringify({
			id: request.id,
			ok: true,
			data: {
				model: "fake-model",
				analyzedAt: "2026-12-17T10:00:00Z",
				personNames: ["Alice"],
				faces: [{ faceId: "f1", box: { x: 0, y: 0, width: 1, height: 1 }, embedding: [0.5, 0.25] }],
			},
		}) + "\\n");
	}
});
`,
	);
	const pool = new PythonFaceAnalyzerPool(2, {
		pythonBin: process.execPath,
		scriptPath,
		model: "fake-model",
		peopleFile: "",
	});
	try {
		await pool.start();
		assert.deepEqual(pool.getReadyInfo(), {
			model: "fake-model",
			peopleCount: 2,
		});
		const [first, second] = await Promise.all([
			pool.analyze({ imagePath: "/photos/a.jpg", relativeParts: ["a.jpg"] }),
			pool.analyze({ imageBase64: "dGh1bWI=", relativeParts: ["b.jpg"] }),
		]);
		assert.deepEqual(first.personNames, ["Alice"]);
		assert.deepEqual(second.personNames, ["Alice"]);
		await assert.rejects(
			pool.analyze({
				imagePath: "/photos/bad.jpg",
				relativeParts: ["bad.jpg"],
			}),
			/unreadable image/,
		);
	} finally {
		await pool.close();
		await rm(root, { recursive: true, force: true });
	}
});
