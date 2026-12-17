import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import invariant from "tiny-invariant";
import { getConfig, type ConfigSection } from "../config/config.ts";
import { getStoredMetaDate, readStoredMetaForFile } from "./file-meta.ts";
import { hasHiddenPathSegment } from "./files.ts";
import {
	getEnsureSectionThumbVariant,
	normalizeFilePath,
	resolveSection,
} from "./media-worker.ts";
import {
	isSupportedMediaPath,
	readStoredSectionThumb,
} from "./thumb-store.ts";
import { visualJobActions, type VisualJobData } from "./visual-jobs.ts";
import {
	ensureVisualCollection,
	getVisualFingerprint,
	getVisualModelId,
	upsertVisualDocument,
	visualDocumentId,
	visualEmbedding,
} from "../search/visual-search.ts";
import { Logger } from "../system/logger.ts";

const logger = new Logger("visual-worker");
const ensuredCollections = new Set<string>();
const defaultVisualWorkerLockDurationMs = 5 * 60 * 1000;

export const visualWorkerJobNames = {
	generateVisualEmbedding: visualJobActions.generateVisualEmbedding,
} as const;

export function getVisualWorkerLockDurationMs() {
	const parsedLockDuration = Number(
		process.env.VISUAL_WORKER_LOCK_DURATION_MS ??
			process.env.BULLMQ_WORKER_LOCK_DURATION_MS ??
			defaultVisualWorkerLockDurationMs,
	);
	return Number.isInteger(parsedLockDuration) && parsedLockDuration >= 30_000
		? parsedLockDuration
		: defaultVisualWorkerLockDurationMs;
}

export function resolveVisualJobName(jobName: string, payload?: Partial<VisualJobData>) {
	return payload?.action || jobName;
}

export function resolveVisualSection(
	sectionId: number,
	payloadSection?: ConfigSection,
): ConfigSection | undefined {
	const configuredSections = getConfig().sections ?? [];
	if (payloadSection?.name) {
		const byName = configuredSections.find((item) => item.name === payloadSection.name);
		if (byName) {
			return byName;
		}
		return payloadSection;
	}
	const resolved = resolveSection(sectionId, payloadSection) as ConfigSection | undefined;
	return resolved ?? configuredSections[sectionId];
}

export async function processVisualJob(jobName: string, payload: VisualJobData) {
	const resolvedJobName = resolveVisualJobName(jobName, payload);
	switch (resolvedJobName) {
		case visualWorkerJobNames.generateVisualEmbedding:
			return warmVisualEmbedding(payload);
		default:
			invariant(false, `no handler for ${resolvedJobName}`);
	}
}

async function readThumbBuffer(thumb: {
	kind: string;
	buffer?: Buffer;
	path?: string;
}): Promise<Buffer> {
	if (thumb.kind === "buffer" && thumb.buffer?.length) {
		return thumb.buffer;
	}
	if (thumb.path) {
		return fs.readFile(thumb.path);
	}
	throw new Error("Thumbnail payload missing");
}

async function warmVisualEmbedding(payload: VisualJobData) {
	const sectionId = Number(payload?.sectionId);
	const section = resolveVisualSection(sectionId, payload?.section);
	const filePath = normalizeFilePath(payload?.filePath);
	invariant(Number.isInteger(sectionId), "sectionId is required for generate-visual-embedding");
	invariant(section, "section not found");

	if (hasHiddenPathSegment(filePath)) {
		return {
			action: visualWorkerJobNames.generateVisualEmbedding,
			filePath: filePath.join("/"),
			skipped: true,
			reason: "hidden-path",
		};
	}
	if (!isSupportedMediaPath(filePath)) {
		return {
			action: visualWorkerJobNames.generateVisualEmbedding,
			filePath: filePath.join("/"),
			skipped: true,
			reason: "unsupported-media",
		};
	}

	const relative = filePath.join("/");
	const variant = getEnsureSectionThumbVariant(payload);
	const storedThumb = await readStoredSectionThumb(section, filePath, variant, undefined);
	if (!storedThumb) {
		return {
			action: visualWorkerJobNames.generateVisualEmbedding,
			filePath: relative,
			skipped: true,
			reason: "missing-thumbnail",
		};
	}
	const buffer = await readThumbBuffer(storedThumb);

	const model = await getVisualModelId();
	const meta = await readStoredMetaForFile(section, filePath);
	const date = getStoredMetaDate(relative, meta) ?? "undated";

	const fingerprint = createHash("sha256")
		.update(model)
		.update(date)
		.update(buffer)
		.digest("hex");

	if (!payload.force) {
		const existingFingerprint = await getVisualFingerprint(
			model,
			visualDocumentId(section.name, relative),
		).catch(() => null);
		if (existingFingerprint === fingerprint) {
			return {
				action: visualWorkerJobNames.generateVisualEmbedding,
				filePath: relative,
				skipped: true,
				reason: "already-vectorized",
			};
		}
	}

	const embedding = await visualEmbedding("image", buffer.toString("base64"));
	if (embedding.model_id !== model) {
		throw new Error("SigLIP model changed during vectorization");
	}

	const collectionKey = `${model}:${embedding.vector.length}`;
	if (!ensuredCollections.has(collectionKey)) {
		await ensureVisualCollection(model, embedding.vector.length);
		ensuredCollections.add(collectionKey);
	}

	await upsertVisualDocument(
		model,
		section.name,
		relative,
		date,
		fingerprint,
		embedding.vector,
	);

	logger.log("visual_worker.vectorized", {
		"visual_worker.result": "succeeded",
		"media.file_path": relative,
		"vector.dimensions": embedding.vector.length,
	});

	return {
		action: visualWorkerJobNames.generateVisualEmbedding,
		filePath: relative,
		dimensions: embedding.vector.length,
		model,
	};
}
