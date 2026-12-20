import crypto from "node:crypto";
import { createReadStream } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import mime from "mime-types";
import type { ConfigSection } from "../config/config.ts";
import { writeStoredMetaForFile } from "../media/file-meta.ts";
import { formatDayKey, joinContainedSectionPath } from "../media/files.ts";
import { ThumbQueue } from "../media/thumb-queue.ts";
import { serializeSectionForWorker, thumbJobActions } from "../media/thumb-jobs.ts";
import {
	clearTimelineCache,
	buildTimelineItemLinks,
	getSectionTimeline,
} from "../media/timeline.ts";

const DEFAULT_MAX_UPLOAD_BYTES = 200 * 1024 * 1024;
const DEFAULT_CHUNK_SIZE = 4 * 1024 * 1024;
const MAX_CHUNK_BYTES = 16 * 1024 * 1024;
const SESSION_TTL_MS = 72 * 60 * 60 * 1000;
const ALLOWED_EXTENSIONS = new Set([".jpg", ".jpeg", ".png", ".webp", ".heic", ".heif"]);

export interface UploadSession {
	uploadId: string;
	sectionName: string;
	fileName: string;
	totalSize: number;
	sha256?: string;
	takenAt?: string;
	receivedBytes: number;
	createdAt: string;
	updatedAt: string;
}

export class UploadHttpError extends Error {
	status: number;
	extra: Record<string, unknown>;

	constructor(status: number, message: string, extra: Record<string, unknown> = {}) {
		super(message);
		this.status = status;
		this.extra = extra;
	}
}

export function getUploadMaxBytes() {
	const configured = Number(process.env.UPLOAD_MAX_BYTES ?? DEFAULT_MAX_UPLOAD_BYTES);
	return Number.isFinite(configured) && configured > 0
		? Math.floor(configured)
		: DEFAULT_MAX_UPLOAD_BYTES;
}

export function getUploadChunkSize() {
	const configured = Number(process.env.UPLOAD_CHUNK_SIZE ?? DEFAULT_CHUNK_SIZE);
	const value =
		Number.isFinite(configured) && configured > 0
			? Math.floor(configured)
			: DEFAULT_CHUNK_SIZE;
	return Math.min(MAX_CHUNK_BYTES, value);
}

export function getUploadStagingDir() {
	return (
		process.env.UPLOAD_STAGING_PATH?.trim() ||
		path.join(process.cwd(), "data", "uploads")
	);
}

function sessionPath(uploadId: string) {
	return path.join(getUploadStagingDir(), `${uploadId}.json`);
}

function partPath(uploadId: string) {
	return path.join(getUploadStagingDir(), `${uploadId}.part`);
}

export function validateUploadId(uploadId: string) {
	return /^[0-9a-f-]{36}$/i.test(uploadId);
}

export function sanitizeUploadFileName(value: unknown) {
	if (typeof value !== "string") {
		throw new UploadHttpError(400, "fileName is required");
	}
	const filename = value.trim();
	if (
		!filename ||
		filename === "." ||
		filename === ".." ||
		filename.startsWith(".") ||
		filename.includes("/") ||
		filename.includes("\\") ||
		filename.includes("\0") ||
		filename !== path.posix.basename(filename)
	) {
		throw new UploadHttpError(400, "Invalid fileName");
	}
	const extension = path.extname(filename).toLowerCase();
	if (!ALLOWED_EXTENSIONS.has(extension)) {
		throw new UploadHttpError(
			415,
			`Unsupported file type: ${extension || "(none)"}. Allowed: jpg, jpeg, png, webp, heic, heif`,
		);
	}
	return filename;
}

async function ensureStagingDir() {
	await fs.mkdir(getUploadStagingDir(), { recursive: true });
}

async function readSession(uploadId: string): Promise<UploadSession> {
	if (!validateUploadId(uploadId)) {
		throw new UploadHttpError(400, "Invalid uploadId");
	}
	const raw = await fs.readFile(sessionPath(uploadId), "utf8").catch(() => null);
	if (!raw) {
		throw new UploadHttpError(404, "Upload session not found");
	}
	const session = JSON.parse(raw) as UploadSession;
	if (Date.now() - Date.parse(session.updatedAt) > SESSION_TTL_MS) {
		await cleanupSession(uploadId).catch(() => {});
		throw new UploadHttpError(410, "Upload session expired");
	}
	return session;
}

async function writeSession(session: UploadSession) {
	await ensureStagingDir();
	const target = sessionPath(session.uploadId);
	const temp = `${target}.${crypto.randomUUID()}.tmp`;
	await fs.writeFile(temp, JSON.stringify(session), "utf8");
	await fs.rename(temp, target);
}

async function cleanupSession(uploadId: string) {
	await Promise.all([
		fs.rm(sessionPath(uploadId), { force: true }),
		fs.rm(partPath(uploadId), { force: true }),
	]);
}

export async function initUpload({
	section,
	sectionId,
	fileName,
	totalSize,
	sha256,
	takenAt,
}: {
	section: ConfigSection;
	sectionId: number;
	fileName: unknown;
	totalSize: unknown;
	sha256?: unknown;
	takenAt?: unknown;
}) {
	const safeName = sanitizeUploadFileName(fileName);
	const size = Number(totalSize);
	const maxBytes = getUploadMaxBytes();
	if (!Number.isSafeInteger(size) || size <= 0) {
		throw new UploadHttpError(400, "totalSize must be a positive integer");
	}
	if (size > maxBytes) {
		throw new UploadHttpError(413, `Upload too large; maximum is ${maxBytes} bytes`);
	}
	const hash =
		typeof sha256 === "string" && /^[0-9a-f]{64}$/i.test(sha256.trim())
			? sha256.trim().toLowerCase()
			: undefined;
	const date =
		typeof takenAt === "string" &&
		/^\d{4}-\d{2}-\d{2}/.test(takenAt.trim())
			? takenAt.trim().slice(0, 10)
			: undefined;
	const now = new Date().toISOString();
	const uploadId = crypto.randomUUID();
	const session: UploadSession = {
		uploadId,
		sectionName: section.name,
		fileName: safeName,
		totalSize: size,
		sha256: hash,
		takenAt: date,
		receivedBytes: 0,
		createdAt: now,
		updatedAt: now,
	};
	await ensureStagingDir();
	await fs.writeFile(partPath(uploadId), "");
	await writeSession(session);
	return {
		uploadId,
		sectionId,
		sectionName: section.name,
		fileName: safeName,
		totalSize: size,
		chunkSize: getUploadChunkSize(),
		offset: 0,
		takenAt: date ?? null,
	};
}

export async function getUploadStatus(uploadId: string) {
	const session = await readSession(uploadId);
	return {
		uploadId: session.uploadId,
		sectionName: session.sectionName,
		fileName: session.fileName,
		totalSize: session.totalSize,
		offset: session.receivedBytes,
		receivedBytes: session.receivedBytes,
		complete: session.receivedBytes >= session.totalSize,
		takenAt: session.takenAt ?? null,
	};
}

export async function appendUploadChunk({
	uploadId,
	offset,
	chunk,
}: {
	uploadId: string;
	offset: number;
	chunk: Buffer;
}) {
	const session = await readSession(uploadId);
	if (!Number.isSafeInteger(offset) || offset < 0) {
		throw new UploadHttpError(400, "offset must be a non-negative integer");
	}
	if (offset !== session.receivedBytes) {
		throw new UploadHttpError(409, "Offset mismatch", {
			offset: session.receivedBytes,
			receivedBytes: session.receivedBytes,
		});
	}
	if (!chunk.length) {
		throw new UploadHttpError(400, "Empty upload chunk");
	}
	if (chunk.length > MAX_CHUNK_BYTES) {
		throw new UploadHttpError(413, `Chunk too large; maximum is ${MAX_CHUNK_BYTES} bytes`);
	}
	if (session.receivedBytes + chunk.length > session.totalSize) {
		throw new UploadHttpError(400, "Chunk exceeds declared totalSize");
	}
	await fs.appendFile(partPath(uploadId), chunk);
	session.receivedBytes += chunk.length;
	session.updatedAt = new Date().toISOString();
	await writeSession(session);
	return {
		uploadId: session.uploadId,
		offset: session.receivedBytes,
		receivedBytes: session.receivedBytes,
		totalSize: session.totalSize,
		complete: session.receivedBytes >= session.totalSize,
	};
}

async function hashFile(filePath: string) {
	const hash = crypto.createHash("sha256");
	await pipeline(createReadStream(filePath), hash);
	return hash.digest("hex");
}

async function resolveUploadDate(stagingFilePath: string, session: UploadSession) {
	try {
		const exifrModule = await import("exifr");
		const exifr = exifrModule.default ?? exifrModule;
		const exif = (await exifr.parse(stagingFilePath, {
			pick: ["DateTimeOriginal", "CreateDate", "ModifyDate"],
		})) as Record<string, unknown> | null;
		const candidate = exif?.DateTimeOriginal ?? exif?.CreateDate ?? exif?.ModifyDate;
		if (candidate instanceof Date && !Number.isNaN(candidate.getTime())) {
			const year = candidate.getFullYear();
			if (year >= 1900 && year <= 2200) return candidate;
		}
	} catch {}
	if (session.takenAt) {
		const parsed = new Date(`${session.takenAt}T12:00:00Z`);
		if (!Number.isNaN(parsed.getTime())) return parsed;
	}
	return new Date();
}

function buildUploadedAsset({
	section,
	sectionId,
	relativePath,
	fileName,
	sizeBytes,
	date,
	mimeType,
}: {
	section: ConfigSection;
	sectionId: number;
	relativePath: string;
	fileName: string;
	sizeBytes: number;
	date: string;
	mimeType: string;
}) {
	return {
		status: "ok" as const,
		sectionId,
		sectionName: section.name,
		filePath: relativePath,
		filePathSegments: relativePath.split("/"),
		fileName,
		mimeType,
		sizeBytes,
		width: null,
		height: null,
		date,
		dominantColor: null,
		description: null,
		personNames: [],
		faces: [],
		location: null,
		gps: null,
		phash: null,
		metadata: {},
		...buildTimelineItemLinks(section.name, relativePath),
	};
}

export async function completeUpload({
	uploadId,
	section,
	sectionId,
}: {
	uploadId: string;
	section: ConfigSection;
	sectionId: number;
}) {
	const session = await readSession(uploadId);
	if (session.sectionName !== section.name) {
		throw new UploadHttpError(
			409,
			`Upload session belongs to section ${session.sectionName}`,
		);
	}
	if (session.receivedBytes !== session.totalSize) {
		throw new UploadHttpError(
			409,
			`Upload incomplete: ${session.receivedBytes}/${session.totalSize} bytes received`,
			{ offset: session.receivedBytes, receivedBytes: session.receivedBytes, totalSize: session.totalSize },
		);
	}
	const stagingPath = partPath(uploadId);
	const stagingStat = await fs.stat(stagingPath).catch(() => null);
	if (!stagingStat || stagingStat.size !== session.totalSize) {
		throw new UploadHttpError(409, "Staging file size does not match session");
	}
	const sha256 = await hashFile(stagingPath);
	if (session.sha256 && session.sha256 !== sha256) {
		throw new UploadHttpError(400, "Upload checksum mismatch", { sha256 });
	}

	const date = await resolveUploadDate(stagingPath, session);
	const dateKey = formatDayKey(date);
	const year = dateKey.slice(0, 4);
	const monthKey = dateKey.slice(0, 7);
	const relativePath = `${year}/${monthKey}/${session.fileName}`;
	if (!section.path) {
		throw new UploadHttpError(500, "Section has no configured path");
	}
	const destinationPath = joinContainedSectionPath(section.path, [
		year,
		monthKey,
		session.fileName,
	]);
	const mimeType =
		mime.lookup(session.fileName) || "application/octet-stream";

	const existingStat = await fs.stat(destinationPath).catch(() => null);
	if (existingStat?.isFile()) {
		const existingHash = await hashFile(destinationPath);
		if (existingHash !== sha256) {
			throw new UploadHttpError(409, "Destination file already exists", {
				existingPath: relativePath,
				sha256,
				existingSha256: existingHash,
			});
		}
		await cleanupSession(uploadId);
		return {
			status: 200,
			duplicate: true,
			asset: buildUploadedAsset({
				section,
				sectionId,
				relativePath,
				fileName: session.fileName,
				sizeBytes: session.totalSize,
				date: dateKey,
				mimeType,
			}),
		};
	}

	await fs.mkdir(path.dirname(destinationPath), { recursive: true });
	const tempDestination = path.join(
		path.dirname(destinationPath),
		`.${session.fileName}.${crypto.randomUUID()}.uploading`,
	);
	try {
		await fs.copyFile(stagingPath, tempDestination);
		await fs.rename(tempDestination, destinationPath);
	} catch (error) {
		await fs.rm(tempDestination, { force: true }).catch(() => {});
		throw error;
	}

	const filePathSegments = relativePath.split("/").filter(Boolean);
	try {
		await writeStoredMetaForFile(section, filePathSegments, {
			COMPUTED: {},
			FileName: session.fileName,
			MimeType: mimeType,
			FileSize: session.totalSize,
			date: dateKey,
		});
	} catch (error) {
		console.warn("upload.metadata_write", {
			"upload.result": "failed",
			"media.file_path": relativePath,
			"error.message": error instanceof Error ? error.message : String(error),
		});
	}
	clearTimelineCache(section.name);
	await cleanupSession(uploadId);

	try {
		const queue = new ThumbQueue();
		await queue.enqueue({
			action: thumbJobActions.warmSectionFile,
			sectionId,
			section: serializeSectionForWorker(section),
			filePath: filePathSegments,
		});
	} catch (error) {
		console.warn("upload.queue_warm", {
			"upload.result": "failed",
			"media.file_path": relativePath,
			"error.message": error instanceof Error ? error.message : String(error),
		});
	}

	return {
		status: 201,
		duplicate: false,
		asset: buildUploadedAsset({
			section,
			sectionId,
			relativePath,
			fileName: session.fileName,
			sizeBytes: session.totalSize,
			date: dateKey,
			mimeType,
		}),
	};
}

export async function cancelUpload(uploadId: string) {
	await readSession(uploadId);
	await cleanupSession(uploadId);
}

export interface UploadCheckEntry {
	fileName: string;
	sizeBytes: number;
}

export function compareUploadEntries(
	serverItems: Array<{ fileName: string; sizeBytes?: number | null }>,
	entries: UploadCheckEntry[],
) {
	const exactKeys = new Set<string>();
	const nameOnlyKeys = new Set<string>();
	const allNames = new Set<string>();
	for (const item of serverItems) {
		if (!item.fileName) continue;
		allNames.add(item.fileName);
		if (typeof item.sizeBytes === "number" && item.sizeBytes > 0) {
			exactKeys.add(`${item.fileName}\u0000${item.sizeBytes}`);
		} else {
			nameOnlyKeys.add(item.fileName);
		}
	}
	return entries.map((entry) => {
		if (!entry.fileName) return false;
		if (entry.sizeBytes <= 0) return allNames.has(entry.fileName);
		return (
			exactKeys.has(`${entry.fileName}\u0000${entry.sizeBytes}`) ||
			nameOnlyKeys.has(entry.fileName)
		);
	});
}

export async function checkUploadedFiles({
	section,
	files,
}: {
	section: ConfigSection & { id: number };
	files: UploadCheckEntry[];
}) {
	const serverItems = await getSectionTimeline(section);
	const statuses = compareUploadEntries(serverItems, files);
	const uploaded = statuses.filter(Boolean).length;
	return {
		sectionId: section.id,
		sectionName: section.name,
		total: files.length,
		uploaded,
		pending: files.length - uploaded,
		statuses,
	};
}
