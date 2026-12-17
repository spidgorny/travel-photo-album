import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import type { ConfigSection } from "../config/config.ts";
import { getStoredMetaDate } from "../media/file-meta.ts";
import type { StoredDirectoryMetaEntry } from "../media/files-types.ts";
import { joinContainedSectionPath } from "../media/files.ts";
import {
	ensureVisualCollection,
	getVisualFingerprint,
	getVisualModelId,
	upsertVisualDocument,
	visualDocumentId,
	visualEmbedding,
} from "./visual-search.ts";

const ensuredCollections = new Set<string>();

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
	const fingerprint = computeVisualFingerprint(resolvedModel, date, buffer);

	if (!force) {
		const existingFingerprint = await getVisualFingerprint(
			resolvedModel,
			visualDocumentId(section.name, relative),
		).catch(() => null);
		if (existingFingerprint === fingerprint) {
			return {
				status: "unchanged",
				model: resolvedModel,
				dimensions: 0,
				fingerprint,
				embedding: null,
			};
		}
	}

	const embedding = await visualEmbedding("image", buffer.toString("base64"));
	if (embedding.model_id !== resolvedModel) {
		throw new Error("SigLIP model changed during vectorization");
	}

	const collectionKey = `${resolvedModel}:${embedding.vector.length}`;
	if (!ensuredCollections.has(collectionKey)) {
		await ensureVisualCollection(resolvedModel, embedding.vector.length);
		ensuredCollections.add(collectionKey);
	}

	await upsertVisualDocument(
		resolvedModel,
		section.name,
		relative,
		date,
		fingerprint,
		embedding.vector,
	);

	return {
		status: "indexed",
		model: resolvedModel,
		dimensions: embedding.vector.length,
		fingerprint,
		embedding: embedding.vector,
	};
}
