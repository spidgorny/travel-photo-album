import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import type { ConfigSection } from "../config/config.ts";
import { getStoredMetaDate } from "../media/file-meta.ts";
import type { StoredDirectoryMetaEntry } from "../media/files-types.ts";
import { joinContainedSectionPath } from "../media/files.ts";
import {
	exportLegacyVisualDocuments,
	getVisualModelId,
	importVisualDocuments,
	recreateVisualCollection,
	visualEmbedding,
	upsertVisualDocument,
} from "./visual-search.ts";
import { visualDocumentId } from "./visual-document.ts";
import {
	scanStoredVisualRecords,
	readStoredVisualRecord,
	writeStoredVisualRecord,
} from "./visual-store.ts";
import { readStoredSectionThumb } from "../media/thumb-store.ts";
export interface StoredThumbLike {
	kind: string;
	buffer?: Buffer;
	path?: string;
	mimeType?: string;
}

export async function readThumbnailBuffer(thumb: StoredThumbLike): Promise<Buffer> {
	if (thumb.kind === "buffer" && thumb.buffer?.length) {
		return thumb.buffer;
	}
	if (thumb.path) {
		return fs.readFile(thumb.path);
	}
	throw new Error("Thumbnail payload missing");
}

export function computeVisualFingerprint(model: string, date: string, buffer: Buffer): string {
	return createHash("sha256").update(model).update(date).update(buffer).digest("hex");
}

export async function resolveVisualDate({
	section,
	filePath,
	meta,
	allowFileStat = false,
}: {
	section: ConfigSection;
	filePath: string[];
	meta: StoredDirectoryMetaEntry | null | undefined;
	allowFileStat?: boolean;
}): Promise<string> {
	const relative = filePath.join("/");
	const storedOrFilenameDate = getStoredMetaDate(relative, meta ?? undefined);
	if (storedOrFilenameDate) {
		return storedOrFilenameDate;
	}
	if (allowFileStat && section.path) {
		try {
			const fullPath = joinContainedSectionPath(section.path, filePath);
			const stat = await fs.stat(fullPath).catch(() => null);
			if (stat) {
				return stat.mtime.toISOString().slice(0, 10);
			}
		} catch {
			// Original media mount may be offline; fall through to "undated".
		}
	}
	return "undated";
}

export interface IndexVisualThumbnailResult {
	status: "indexed" | "unchanged";
	model: string;
	dimensions: number;
	fingerprint: string;
	embedding: number[] | null;
}

export interface VisualIndexStatus {
	complete: boolean;
	reason: "unchanged" | "missing-thumbnail" | "missing-record" | "changed";
	model?: string;
	fingerprint?: string;
}

/**
 * Cheap pre-enqueue check: does the authoritative visual record match the
 * current model, date and stored thumbnail bytes?
 */
export async function getVisualIndexStatus({
	section,
	filePath,
	variant,
	meta,
	model,
}: {
	section: ConfigSection;
	filePath: string[];
	variant?: string;
	meta: StoredDirectoryMetaEntry | null | undefined;
	model?: string;
}): Promise<VisualIndexStatus> {
	const storedThumb = await readStoredSectionThumb(section, filePath, variant, undefined);
	if (!storedThumb) {
		return { complete: false, reason: "missing-thumbnail" };
	}
	let buffer: Buffer;
	try {
		buffer = await readThumbnailBuffer(storedThumb);
	} catch {
		return { complete: false, reason: "missing-thumbnail" };
	}
	const date = await resolveVisualDate({
		section,
		filePath,
		meta,
		allowFileStat: false,
	});
	const resolvedModel = model ?? (await getVisualModelId());
	const id = visualDocumentId(section.name, filePath.join("/"));
	const fingerprint = computeVisualFingerprint(resolvedModel, date, buffer);
	const record = await readStoredVisualRecord(resolvedModel, id);
	if (!record) {
		return { complete: false, reason: "missing-record", model: resolvedModel, fingerprint };
	}
	if (record.fingerprint !== fingerprint) {
		return { complete: false, reason: "changed", model: resolvedModel, fingerprint };
	}
	return { complete: true, reason: "unchanged", model: resolvedModel, fingerprint };
}

export async function indexVisualThumbnail({
	section,
	filePath,
	date,
	buffer,
	force = false,
	model,
}: {
	section: ConfigSection;
	filePath: string[];
	date: string;
	buffer: Buffer;
	force?: boolean;
	model?: string;
}): Promise<IndexVisualThumbnailResult> {
	const resolvedModel = model ?? (await getVisualModelId());
	const relative = filePath.join("/");
	const id = visualDocumentId(section.name, relative);
	const fingerprint = computeVisualFingerprint(resolvedModel, date, buffer);
	let record = !force ? await readStoredVisualRecord(resolvedModel, id) : null;
	let status: IndexVisualThumbnailResult["status"] = "indexed";

	if (record?.fingerprint === fingerprint) {
		status = "unchanged";
	} else {
		const embedding = await visualEmbedding("image", buffer.toString("base64"));
		if (embedding.model_id !== resolvedModel) {
			throw new Error("SigLIP model changed during vectorization");
		}

		// Kvrocks is authoritative: commit the complete vector and searchable
		// metadata before attempting the disposable Typesense projection.
		record = await writeStoredVisualRecord({
			id,
			modelId: resolvedModel,
			sectionName: section.name,
			filePath: relative,
			date,
			fingerprint,
			vector: embedding.vector,
		});
	}

	if (!record) {
		throw new Error("Visual vector record missing after Kvrocks persistence");
	}

	// Always upsert to Typesense, including unchanged Kvrocks records: this
	// repairs a missing/recreated Typesense collection without rerunning SigLIP.
	await upsertVisualDocument(record);

	return {
		status,
		model: resolvedModel,
		dimensions: record.dimensions,
		fingerprint,
		embedding: record.vector,
	};
}

export async function rebuildVisualTypesenseFromKvrocks(modelId?: string) {
	const model = modelId ?? (await getVisualModelId());
	const iterator = scanStoredVisualRecords(model)[Symbol.asyncIterator]();
	const first = await iterator.next();
	if (first.done || !first.value.length) {
		// An empty Kvrocks registry is authoritative too: clear any orphaned Typesense
		// projection so it cannot continue serving vectors that have no source record.
		const probe = await visualEmbedding("text", "a photo");
		await recreateVisualCollection(model, probe.vector.length);
		return { model, records: 0 };
	}

	const dimensions = first.value[0].dimensions;
	await recreateVisualCollection(model, dimensions);
	let records = await importVisualDocuments(first.value);
	while (true) {
		const next = await iterator.next();
		if (next.done) break;
		records += await importVisualDocuments(next.value);
	}
	return { model, records };
}

export async function migrateLegacyTypesenseVisualsToKvrocks({
	modelId,
	limit = 0,
	dryRun = true,
}: {
	modelId?: string;
	limit?: number;
	dryRun?: boolean;
}) {
	const model = modelId ?? (await getVisualModelId());
	let scanned = 0;
	let migrated = 0;
	let skipped = 0;
	for await (const document of exportLegacyVisualDocuments(model)) {
		if (limit > 0 && scanned >= limit) break;
		scanned += 1;
		if (!document.embedding.length || !document.section_name || !document.file_path) {
			skipped += 1;
			continue;
		}
		if (dryRun) {
			migrated += 1;
			continue;
		}
		await writeStoredVisualRecord({
			id: document.id,
			modelId: model,
			sectionName: document.section_name,
			filePath: document.file_path,
			date: document.date || "undated",
			fingerprint: document.fingerprint || "legacy-typesense",
			vector: document.embedding,
		});
		migrated += 1;
	}
	return { model, scanned, migrated, skipped, dryRun };
}
