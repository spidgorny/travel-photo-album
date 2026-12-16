import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import sharp from "sharp";

process.env.OLLAMA_BASE_URL = "http://127.0.0.1:11434";
process.env.OLLAMA_MODEL = "test-model";
process.env.THUMB_KV_URL = "";
process.env.MEDIA_ROOT_HOST_PATH = "/test/host";
process.env.MEDIA_ROOT_CONTAINER_PATH = "/test/container";

test("description jobs use the matching host section for container-mapped paths", async () => {
	const { resolveDescriptionSection } =
		await import("../lib/media/description-worker.ts");
	const local = { name: "album", path: "/test/host/photos" };
	const queued = { name: "album", path: "/test/container/photos" };
	assert.equal(resolveDescriptionSection(queued, local).path, local.path);
	assert.equal(
		resolveDescriptionSection({ ...queued, name: "other" }, local).path,
		queued.path,
	);
	assert.equal(
		resolveDescriptionSection({ ...queued, path: "/different/path" }, local)
			.path,
		"/different/path",
	);
});

test("description jobs fail rather than succeeding without a caption", async (t) => {
	const root = await mkdtemp(path.join(os.tmpdir(), "description-errors-"));
	const section = {
		name: "test-description",
		path: root,
		thumbPath: path.join(root, "thumbs"),
	};
	const filePath = ["photo.jpg"];
	const { writeStoredMetaForFile, readStoredMetaForFile, updateStoredDescriptionForFile } =
		await import("../lib/media/file-meta.ts");
	const { processDescriptionJob, descriptionWorkerJobNames } =
		await import("../lib/media/description-worker.ts");
	const { descriptionJobActions } =
		await import("../lib/media/description-jobs.ts");

	try {
		await sharp({
			create: { width: 4, height: 4, channels: 3, background: "red" },
		})
			.jpeg()
			.toFile(path.join(root, "photo.jpg"));
		await writeStoredMetaForFile(section, filePath, {
			COMPUTED: { Width: 4, Height: 4 },
		});
		const payload = {
			action: descriptionJobActions.generateImageDescription,
			sectionId: 0,
			section,
			filePath,
		};
		const fetchMock = t.mock.method(
			globalThis,
			"fetch",
			async () =>
				new Response(JSON.stringify({ error: "model unavailable" }), {
					status: 503,
				}),
		);
		await assert.rejects(
			processDescriptionJob(
				descriptionWorkerJobNames.generateImageDescription,
				payload,
			),
			/Ollama returned 503: model unavailable/,
		);
		fetchMock.mock.mockImplementation(
			async () =>
				new Response(JSON.stringify({ response: "  " }), { status: 200 }),
		);
		await assert.rejects(
			processDescriptionJob(
				descriptionWorkerJobNames.generateImageDescription,
				payload,
			),
			/empty description/,
		);
		const timeout = t.mock.method(AbortSignal, "timeout", () => {
			const controller = new AbortController();
			setTimeout(() => controller.abort(new Error("caption request timed out")), 5);
			return controller.signal;
		});
		fetchMock.mock.mockImplementation(async (_input, init) => {
			const signal = init?.signal;
			assert(signal);
			return await new Promise<Response>((_resolve, reject) => {
				signal.addEventListener("abort", () => reject(signal.reason), { once: true });
			});
		});
		await assert.rejects(
			processDescriptionJob(descriptionWorkerJobNames.generateImageDescription, payload),
			/caption request timed out/,
		);
		assert.equal(timeout.mock.calls[0].arguments[0], 600_000);
		assert.equal(
			(await readStoredMetaForFile(section, filePath))?.description,
			undefined,
		);
		fetchMock.mock.mockImplementation(async () => {
			await updateStoredDescriptionForFile(section, filePath, "Manual edit");
			return new Response(JSON.stringify({ response: "Generated caption" }), { status: 200 });
		});
		await assert.rejects(
			processDescriptionJob(descriptionWorkerJobNames.generateImageDescription, payload),
			/Description changed during generation/,
		);
		assert.equal((await readStoredMetaForFile(section, filePath))?.description, "Manual edit");
	} finally {
		await rm(root, { recursive: true, force: true });
	}
});
