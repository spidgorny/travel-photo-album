// @ts-nocheck
import invariant from "tiny-invariant";
import { getConfig } from "../config/config.ts";
import { descriptionJobActions } from "../media/description-jobs.ts";
import {
	buildImageMetaData,
	getStoredMetaDate,
	normalizeStoredDescription,
	readStoredMetaForFile,
	writeStoredMetaForFile,
} from "../media/file-meta.ts";
import { isAutoDescriptionEnabled, maybeGenerateImageDescription } from "../media/image-description.ts";
import { hasHiddenPathSegment, joinSectionPath } from "../media/files.ts";
import {
	getEnsureSectionThumbVariant,
	normalizeFilePath,
	resolveSection,
} from "../media/media-worker.ts";
import { upsertSearchEntryFromStoredMeta } from "../search/search-index.ts";
import { ensureSectionThumb, getMediaKind, isVideoPath } from "../media/thumb-store.ts";
import { serializeSectionForWorker } from "../media/thumb-jobs.ts";

export const descriptionWorkerJobNames = {
	generateImageDescription: descriptionJobActions.generateImageDescription,
} as const;

const defaultDescriptionWorkerLockDurationMs = 30 * 60 * 1000;

export function getDescriptionWorkerLockDurationMs() {
	const parsedLockDuration = Number(
		process.env.DESCRIPTION_WORKER_LOCK_DURATION_MS ??
			process.env.BULLMQ_WORKER_LOCK_DURATION_MS ??
			defaultDescriptionWorkerLockDurationMs,
	);
	return Number.isInteger(parsedLockDuration) && parsedLockDuration >= 30_000
		? parsedLockDuration
		: defaultDescriptionWorkerLockDurationMs;
}

export function resolveDescriptionJobName(jobName, payload) {
	return payload?.action || jobName;
}

export function resolveDescriptionSection(section, localSection) {
	if (
		section &&
		localSection?.name === section.name &&
		serializeSectionForWorker(localSection).path === section.path
	) {
		return { ...section, path: localSection.path };
	}
	return section;
}

export async function processDescriptionJob(jobName, payload) {
	const resolvedJobName = resolveDescriptionJobName(jobName, payload);
	invariant(resolvedJobName, "job name is required");

	switch (resolvedJobName) {
		case descriptionWorkerJobNames.generateImageDescription:
			return warmImageDescription(payload);
		default:
			invariant(false, `no handler for ${resolvedJobName}`);
	}
}

async function warmImageDescription(payload) {
	const sectionId = Number(payload?.sectionId);
	const section = resolveDescriptionSection(
		resolveSection(sectionId, payload?.section),
		getConfig().sections?.[sectionId],
	);
	const filePath = normalizeFilePath(payload?.filePath);
	invariant(Number.isInteger(sectionId), "sectionId is required for generate-image-description");
	invariant(section, "section not found");
	invariant(section.path, "section.path");
	if (hasHiddenPathSegment(filePath)) {
		return {
			action: descriptionWorkerJobNames.generateImageDescription,
			filePath: filePath.join("/"),
			skipped: true,
			reason: "hidden-path",
		};
	}
	if (!isAutoDescriptionEnabled()) {
		throw new Error("Description generation requires OLLAMA_BASE_URL and OLLAMA_MODEL");
	}
	if (getMediaKind(filePath) !== "image" || isVideoPath(filePath)) {
		return {
			action: descriptionWorkerJobNames.generateImageDescription,
			filePath: filePath.join("/"),
			skipped: true,
			reason: "unsupported-media",
		};
	}
	const variant = getEnsureSectionThumbVariant(payload);
	const existingMeta = await readStoredMetaForFile(section, filePath);
	if (!(payload?.force ?? false) && normalizeStoredDescription(existingMeta?.description)) {
		return {
			action: descriptionWorkerJobNames.generateImageDescription,
			filePath: filePath.join("/"),
			skipped: true,
			reason: "already-described",
		};
	}
	const thumb = await ensureSectionThumb(section, filePath, variant);
	const metaData = existingMeta ?? (await buildImageMetaData(section, filePath));
	const generatedDescription = await maybeGenerateImageDescription({
		thumb,
		metaData,
	});
	if (!generatedDescription) {
		throw new Error("Ollama returned an empty description");
	}
	const nextMeta = {
		...metaData,
		date: getStoredMetaDate(joinSectionPath(section.path, filePath), metaData),
		description: generatedDescription,
	};
	await writeStoredMetaForFile(section, filePath, nextMeta);
	try {
		await upsertSearchEntryFromStoredMeta(
			{ ...section, id: sectionId },
			filePath,
			nextMeta,
		);
	} catch (error) {
		console.warn("Non-fatal description worker search index update failed", {
			filePath: filePath.join("/"),
			error,
		});
	}
	return {
		action: descriptionWorkerJobNames.generateImageDescription,
		filePath: filePath.join("/"),
		description: generatedDescription,
	};
}
