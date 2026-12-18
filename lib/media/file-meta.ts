import crypto from "crypto";
import fs from "fs";
import path from "path";
import sizeOf from "image-size";
import mime from "mime-types";
import sharp from "sharp";
import { getNearestCity } from "offline-geocode-city";
import invariant from "tiny-invariant";
import type { ConfigSection } from "../config/config.ts";
import { formatDayKey, getFileDate, joinContainedSectionPath, joinSectionPath, parseDayKey } from "../media/files.ts";
import { getThumbKvClient, thumbKvPrefix } from "../media/thumb-store.ts";
import {
	getLegacyMetadataDirectoryKeys,
	getSectionKeyAliases,
	getV2MetadataDirectoryKey,
	getV2MetadataFileKey,
	listV2MetadataFilePaths,
	readKvMetadataDirectory,
	readKvMetadataFile,
	updateKvMetadataFile,
} from "./metadata-dao.ts";
import type {
	FileGpsCoordinates,
	FileLocationLabel,
	StoredDirectoryMetaEntry,
	StoredFaceMatch,
	StoredFaceMetadata,
} from "../media/files-types.ts";
import type { ThumbImageMetaData } from "../media/thumb-jobs.ts";

export type DirectoryMetaData = Record<string, StoredDirectoryMetaEntry>;
const fallbackDimensions = { width: 3, height: 2 };
const phashSize = 8;
const phashSampleSize = 32;

const locationCache = new Map<string, FileLocationLabel | null>();
let exifrModulePromise: Promise<typeof import("exifr").default> | null = null;
let faceKvClientProvider: typeof getThumbKvClient | null = null;

/** Test seam for a small in-memory Redis-compatible fake. */
export function setFaceKvClientProvider(provider: typeof getThumbKvClient | null) {
	faceKvClientProvider = provider;
}

async function getFaceKvClient() {
	return faceKvClientProvider ? faceKvClientProvider() : getThumbKvClient();
}

export function getMetaFilePath(section: ConfigSection, filePath: string[]): string {
	const metaRoot = section.thumbPath;
	invariant(metaRoot, "section.path");
	joinSectionPath(metaRoot, filePath);
	return joinContainedSectionPath(metaRoot, [...filePath.slice(0, -1), "meta.json"]);
}

export function readDirectoryMetaFile(metaFile: string): DirectoryMetaData {
	try {
		const value: unknown = JSON.parse(fs.readFileSync(metaFile, "utf8"));
		if (!value || typeof value !== "object" || Array.isArray(value)) {
			throw new Error(`Invalid metadata directory: ${metaFile}`);
		}
		return value as DirectoryMetaData;
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return {};
		throw error;
	}
}

export function getStoredMetaDirectoryKey(
	section: ConfigSection,
	filePath: string[],
): string {
	if (section.thumbPath) {
		return getMetaFilePath(section, filePath);
	}

	return getV2MetadataDirectoryKey(section, filePath);
}

export function getStoredMetaDirectoryKeys(
	section: ConfigSection,
	filePath: string[],
): string[] {
	if (section.thumbPath) {
		return [getMetaFilePath(section, filePath)];
	}

	return [getV2MetadataFileKey(section, filePath), ...getLegacyMetadataDirectoryKeys(section, filePath)];
}

function buildSearchRegistryKey(sectionKey: string) {
	const hash = crypto
		.createHash("sha1")
		.update(JSON.stringify({ sectionKey, kind: "search-registry" }))
		.digest("hex");
	return `${thumbKvPrefix}:search-registry:${hash}`;
}

function buildStoredFaceKey(sectionKey: string, filePath: string) {
	const hash = crypto
		.createHash("sha1")
		.update(JSON.stringify({ sectionKey, filePath, kind: "face-meta" }))
		.digest("hex");
	return `${thumbKvPrefix}:face-meta:${hash}`;
}

function buildFaceRegistryKey(sectionKey: string) {
	const hash = crypto
		.createHash("sha1")
		.update(JSON.stringify({ sectionKey, kind: "face-registry" }))
		.digest("hex");
	return `${thumbKvPrefix}:face-registry:${hash}`;
}

export async function readStoredMetaDirectory(
	section: ConfigSection,
	filePath: string[],
): Promise<DirectoryMetaData> {
	if (section.thumbPath) {
		return readDirectoryMetaFile(getMetaFilePath(section, filePath));
	}

	return readKvMetadataDirectory(section, filePath);
}

export async function readStoredMetaForFile(
	section: ConfigSection,
	filePath: string[],
): Promise<StoredDirectoryMetaEntry | null> {
	const fileName = path.basename(filePath.join("/"));
	const storedMeta = section.thumbPath
		? (await readStoredMetaDirectory(section, filePath))[fileName] ?? null
		: await readKvMetadataFile(section, filePath);
	const faceMeta = await readStoredFaceDataForFile(section, filePath);
	return mergeStoredMetaWithFaceData(storedMeta, faceMeta);
}

export async function writeStoredMetaForFile(
	section: ConfigSection,
	filePath: string[],
	metaEntry: StoredDirectoryMetaEntry,
) {
	const { metaFile, baseName } = await updateStoredMetaForFile(section, filePath, () => metaEntry);
	return { metaFile, baseName };
}

export async function updateStoredMetaForFile(
	section: ConfigSection,
	filePath: string[],
	update: (current: StoredDirectoryMetaEntry | null) => StoredDirectoryMetaEntry,
) {
	const baseName = path.basename(filePath.join("/"));

	if (section.thumbPath) {
		const metaFile = getMetaFilePath(section, filePath);
		await fs.promises.mkdir(path.dirname(metaFile), { recursive: true });
		const lockPath = `${metaFile}.lock`;
		const deadline = Date.now() + 10_000;
		for (;;) {
			try {
				await fs.promises.mkdir(lockPath);
				break;
			} catch (error) {
				if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
				if (Date.now() >= deadline) throw new Error(`Metadata lock timed out: ${metaFile}`);
				await new Promise((resolve) => setTimeout(resolve, 25));
			}
		}
		const temporaryFile = `${metaFile}.${crypto.randomUUID()}.tmp`;
		try {
			const metadata = readDirectoryMetaFile(metaFile);
			const entry = stripStoredFaceFields(update(metadata[baseName] ?? null));
			metadata[baseName] = entry;
			await fs.promises.writeFile(temporaryFile, JSON.stringify(metadata, null, 2), { flag: "wx" });
			await fs.promises.rename(temporaryFile, metaFile);
			return { metaFile, baseName, entry };
		} finally {
			await fs.promises.rm(temporaryFile, { force: true });
			await fs.promises.rmdir(lockPath);
		}
	}

	const client = await getThumbKvClient();
	invariant(client, "thumb KV is required to store metadata for sections without thumbPath");
	const { key: metaFile, entry } = await updateKvMetadataFile(section, filePath, (current) =>
		stripStoredFaceFields(update(current)),
	);
	for (const registryKey of getSearchRegistryKeys(section)) {
		await client.sAdd(registryKey, filePath.join("/"));
	}
	return { metaFile, baseName, entry };
}

export async function readStoredFaceDataForFile(
	section: ConfigSection,
	filePath: string[],
): Promise<StoredFaceMetadata | null> {
	// Embeddings stay in Kvrocks; callers/APIs only see boxes and names.
	return readStoredFaceData(section, filePath, { includeEmbeddings: false });
}

/** Internal helper for clustering/rematching; never expose results through APIs. */
export async function readStoredFaceDataForFileRaw(
	section: ConfigSection,
	filePath: string[],
): Promise<StoredFaceMetadata | null> {
	return readStoredFaceData(section, filePath, { includeEmbeddings: true });
}

async function readStoredFaceData(
	section: ConfigSection,
	filePath: string[],
	options: { includeEmbeddings: boolean },
): Promise<StoredFaceMetadata | null> {
	const client = await getFaceKvClient();
	if (!client) {
		return null;
	}

	for (const faceKey of getStoredFaceKeys(section, filePath)) {
		const raw = await client.get(faceKey);
		if (typeof raw !== "string" || raw.length === 0) {
			continue;
		}
		return normalizeStoredFaceMetadata(JSON.parse(raw) as unknown, options);
	}

	return null;
}

export async function writeStoredFaceDataForFile(
	section: ConfigSection,
	filePath: string[],
	faceMeta: StoredFaceMetadata,
) {
	const client = await getFaceKvClient();
	invariant(client, "thumb KV is required to store face metadata");

	const normalized = normalizeStoredFaceMetadata(faceMeta, {
		includeEmbeddings: true,
	});
	const encoded = JSON.stringify(normalized);
	for (const faceKey of getStoredFaceKeys(section, filePath)) {
		await client.set(faceKey, encoded);
	}

	const registryValue = filePath.join("/");
	for (const registryKey of getFaceRegistryKeys(section)) {
		await client.sAdd(registryKey, registryValue);
	}

	return { faceKey: getStoredFaceKeys(section, filePath)[0] };
}

function getSearchRegistryKeys(section: ConfigSection): string[] {
	return getSectionKeyAliases(section).map((sectionKey) => buildSearchRegistryKey(sectionKey));
}

function getStoredFaceKeys(section: ConfigSection, filePath: string[]): string[] {
	const relativePath = filePath.join("/");
	return getSectionKeyAliases(section).map((sectionKey) =>
		buildStoredFaceKey(sectionKey, relativePath),
	);
}

function getFaceRegistryKeys(section: ConfigSection): string[] {
	return getSectionKeyAliases(section).map((sectionKey) => buildFaceRegistryKey(sectionKey));
}

function stripStoredFaceFields(metaEntry: StoredDirectoryMetaEntry): StoredDirectoryMetaEntry {
	const rest = { ...metaEntry };
	delete (rest as Record<string, unknown>).faces;
	delete (rest as Record<string, unknown>).personNames;
	return rest as StoredDirectoryMetaEntry;
}

function mergeStoredMetaWithFaceData(
	metaEntry: StoredDirectoryMetaEntry | null,
	faceMeta: StoredFaceMetadata | null,
): StoredDirectoryMetaEntry | null {
	if (!metaEntry && !faceMeta) {
		return null;
	}

	const nextMeta: StoredDirectoryMetaEntry = {
		...(metaEntry ?? {}),
		COMPUTED: metaEntry?.COMPUTED ?? {},
	};
	if (faceMeta?.faces?.length) {
		nextMeta.faces = faceMeta.faces;
	}

	const personNames = normalizeStoredPersonNames(
		faceMeta?.personNames ??
			faceMeta?.faces
				?.map((face) => face.personName)
				.filter((value): value is string => typeof value === "string" && value.length > 0),
	);
	if (personNames.length > 0) {
		nextMeta.personNames = personNames;
	}

	return nextMeta;
}

function normalizeStoredFaceMetadata(
	value: unknown,
	options: { includeEmbeddings?: boolean } = {},
): StoredFaceMetadata {
	if (!value || typeof value !== "object") {
		return {};
	}

	const record = value as Record<string, unknown>;
	const nextValue: StoredFaceMetadata = {};
	if (typeof record.model === "string" && record.model.length > 0) {
		nextValue.model = record.model;
	}
	if (typeof record.analyzedAt === "string" && record.analyzedAt.length > 0) {
		nextValue.analyzedAt = record.analyzedAt;
	}
	if (typeof record.imageSha1 === "string" && record.imageSha1.length > 0) {
		nextValue.imageSha1 = record.imageSha1;
	}

	const faces = normalizeStoredFaceMatches(record.faces, options);
	if (faces.length > 0) {
		nextValue.faces = faces;
	}

	const personNames = normalizeStoredPersonNames(record.personNames);
	if (personNames.length > 0) {
		nextValue.personNames = personNames;
	}

	return nextValue;
}

function normalizeStoredFaceMatches(
	value: unknown,
	options: { includeEmbeddings?: boolean } = {},
): StoredFaceMatch[] {
	if (!Array.isArray(value)) {
		return [];
	}

	return value.flatMap((candidate, index) => {
		if (!candidate || typeof candidate !== "object") {
			return [];
		}

		const record = candidate as Record<string, unknown>;
		const box = normalizeStoredFaceBoundingBox(record.box);
		if (!box) {
			return [];
		}

		const nextFace: StoredFaceMatch = {
			faceId:
				typeof record.faceId === "string" && record.faceId.length > 0
					? record.faceId
					: `face-${index + 1}`,
			box,
		};
		if (typeof record.detectorScore === "number" && Number.isFinite(record.detectorScore)) {
			nextFace.detectorScore = record.detectorScore;
		}
		if (typeof record.matchScore === "number" && Number.isFinite(record.matchScore)) {
			nextFace.matchScore = record.matchScore;
		}
		if (typeof record.personId === "string" && record.personId.length > 0) {
			nextFace.personId = record.personId;
		}
		if (typeof record.personName === "string" && record.personName.trim().length > 0) {
			nextFace.personName = record.personName.trim();
		}
		if (options.includeEmbeddings && Array.isArray(record.embedding)) {
			const embedding = record.embedding.filter(
				(part): part is number => typeof part === "number" && Number.isFinite(part),
			);
			if (embedding.length > 0) {
				nextFace.embedding = embedding;
			}
		}
		return [nextFace];
	});
}

function normalizeStoredFaceBoundingBox(value: unknown) {
	if (!value || typeof value !== "object") {
		return null;
	}

	const record = value as Record<string, unknown>;
	const x = normalizeFiniteNumber(record.x);
	const y = normalizeFiniteNumber(record.y);
	const width = normalizeFiniteNumber(record.width);
	const height = normalizeFiniteNumber(record.height);
	if (x === null || y === null || width === null || height === null) {
		return null;
	}

	return { x, y, width, height };
}

function normalizeStoredPersonNames(value: unknown): string[] {
	if (!Array.isArray(value)) {
		return [];
	}

	return [
		...new Set(
			value
				.filter((candidate): candidate is string => typeof candidate === "string")
				.map((candidate) => candidate.trim())
				.filter((candidate) => candidate.length > 0),
		),
	];
}

function normalizeFiniteNumber(value: unknown) {
	return typeof value === "number" && Number.isFinite(value) ? value : null;
}

export async function listStoredMetaFilePaths(
	section: ConfigSection,
	options: { includeLegacySearchRegistry?: boolean } = {},
): Promise<string[][]> {
	const client = await getThumbKvClient();
	if (!client) {
		return [];
	}

	const entries = new Set<string>();
	for (const member of await listV2MetadataFilePaths(section)) {
		entries.add(member);
	}
	if (options.includeLegacySearchRegistry !== false) {
		for (const registryKey of getSearchRegistryKeys(section)) {
			const members = await client.sMembers(registryKey);
			for (const member of members) {
				if (typeof member === "string" && member.length > 0) {
					entries.add(member);
				}
			}
		}
	}
	for (const registryKey of getFaceRegistryKeys(section)) {
		const members = await client.sMembers(registryKey);
		for (const member of members) {
			if (typeof member === "string" && member.length > 0) {
				entries.add(member);
			}
		}
	}

	return [...entries]
		.map((entry) => entry.split("/").filter(Boolean))
		.filter((entry) => entry.length > 0);
}

export function getStoredMetaDate(
	fullPath: string,
	metaEntry?: StoredDirectoryMetaEntry | null,
): string | undefined {
	const storedDate = parseDayKey(typeof metaEntry?.date === "string" ? metaEntry.date : "");
	if (storedDate) {
		return storedDate;
	}
	const inferredDate = getFileDate(fullPath, null);
	return inferredDate ? formatDayKey(inferredDate) : undefined;
}

export function normalizeStoredDescription(value: unknown): string | undefined {
	if (typeof value !== "string") {
		return undefined;
	}
	const normalized = value.trim();
	return normalized.length ? normalized : undefined;
}

export function normalizeStoredPhash(value: unknown): string | undefined {
	if (typeof value !== "string") {
		return undefined;
	}
	const normalized = value.trim().toLowerCase();
	return /^[0-9a-f]{16}$/.test(normalized) ? normalized : undefined;
}

export function normalizeStoredGps(value: unknown): FileGpsCoordinates | undefined {
	if (!value || typeof value !== "object") {
		return undefined;
	}
	const candidate = value as Partial<FileGpsCoordinates>;
	const latitude = normalizeCoordinate(candidate.latitude);
	const longitude = normalizeCoordinate(candidate.longitude);
	if (latitude === null || longitude === null) {
		return undefined;
	}
	return { latitude, longitude };
}

export function geocodeGpsCoordinates(
	gps: FileGpsCoordinates | null | undefined,
): FileLocationLabel | undefined {
	if (!gps) {
		return undefined;
	}
	return reverseGeocodeLocation(gps) ?? undefined;
}

export async function updateStoredDescriptionForFile(
	section: ConfigSection,
	filePath: string[],
	description: string | null | undefined,
) {
	const normalizedDescription = normalizeStoredDescription(description);
	return updateStoredMetaForFile(section, filePath, (current) => {
		const nextMeta: StoredDirectoryMetaEntry = {
			...(current ?? {}),
			COMPUTED: current?.COMPUTED ?? {},
		};
		if (normalizedDescription) nextMeta.description = normalizedDescription;
		else delete nextMeta.description;
		return nextMeta;
	});
}

export async function buildImageMetaData(
	section: ConfigSection,
	filePath: string[],
	options: {
		sourceBuffer?: Buffer;
		phashSourceBuffer?: Buffer;
		existingMeta?: StoredDirectoryMetaEntry | null;
		onTiming?: (timing: {
			label: string;
			status: "done" | "failed" | "skipped";
			durationMs: number;
			detail?: string;
		}) => void;
		onPhashTiming?: (timing: {
			label: string;
			status: "done" | "failed" | "skipped";
			durationMs: number;
			detail?: string;
		}) => void;
	} = {},
): Promise<ThumbImageMetaData> {
	invariant(section.path, "section.path");
	const fullPath = joinContainedSectionPath(section.path, filePath);
	const sourceInput = options.sourceBuffer ?? fullPath;
	const dimensionsStartedAt = Date.now();
	const dimensions = await getImageDimensions(sourceInput);
	options.onTiming?.({
		label: "parse image dimensions",
		status: "done",
		durationMs: Date.now() - dimensionsStartedAt,
	});
	const gpsStartedAt = Date.now();
	const gps = await extractGpsCoordinates(sourceInput);
	options.onTiming?.({
		label: "extract GPS / EXIF",
		status: "done",
		durationMs: Date.now() - gpsStartedAt,
		detail: gps ? undefined : "no GPS found",
	});
	const geocodeStartedAt = Date.now();
	const location = geocodeGpsCoordinates(gps);
	options.onTiming?.({
		label: "reverse geocode GPS",
		status: gps ? "done" : "skipped",
		durationMs: Date.now() - geocodeStartedAt,
		detail: gps ? undefined : "no GPS coordinates",
	});
	let existingMeta = options.existingMeta;
	if (existingMeta == null) {
		const storedMetaStartedAt = Date.now();
		existingMeta = await readStoredMetaForFile(section, filePath);
		options.onTiming?.({
			label: "read stored metadata",
			status: "done",
			durationMs: Date.now() - storedMetaStartedAt,
		});
	} else {
		options.onTiming?.({
			label: "read stored metadata",
			status: "skipped",
			durationMs: 0,
			detail: "metadata supplied by caller",
		});
	}
	const description = normalizeStoredDescription(existingMeta?.description);
	const phashSourceBuffer = options.phashSourceBuffer ?? options.sourceBuffer;
	const phash = await buildImagePhash(fullPath, phashSourceBuffer, existingMeta, options.onPhashTiming);
	const storedDate = getStoredMetaDate(fullPath, existingMeta);

	return {
		FileName: path.basename(fullPath),
		MimeType: mime.lookup(fullPath),
		FileSize: options.sourceBuffer?.length ?? fs.statSync(fullPath).size,
		date: storedDate,
		COMPUTED: {
			Width: dimensions.width,
			Height: dimensions.height,
		},
		dimensions,
		...(description ? { description } : {}),
		...(phash ? { phash } : {}),
		...(gps ? { GPS: gps } : {}),
		...(location ? { location } : {}),
	};
}

async function buildImagePhash(
	fullPath: string,
	phashSourceBuffer: Buffer | undefined,
	existingMeta: StoredDirectoryMetaEntry | null,
	onPhashTiming?: (timing: {
		label: string;
		status: "done" | "failed" | "skipped";
		durationMs: number;
		detail?: string;
	}) => void,
) {
	if (phashSourceBuffer) {
		const startedAt = Date.now();
		const phashFromBuffer = await buildPerceptualHashFromBuffer(phashSourceBuffer);
		onPhashTiming?.({
			label: "calculate pHash from thumbnail",
			status: phashFromBuffer ? "done" : "failed",
			durationMs: Date.now() - startedAt,
			detail: phashFromBuffer ? undefined : "thumbnail hash failed",
		});
		if (phashFromBuffer) {
			return phashFromBuffer;
		}
	}

	const startedAt = Date.now();
	const phashFromFile = await buildPerceptualHashFromFile(fullPath);
	onPhashTiming?.({
		label: "calculate pHash from source",
		status: phashFromFile ? "done" : "failed",
		durationMs: Date.now() - startedAt,
		detail: phashFromFile ? undefined : "source hash failed",
	});
	if (phashFromFile) {
		return phashFromFile;
	}

	const storedPhash = normalizeStoredPhash(existingMeta?.phash);
	if (storedPhash) {
		onPhashTiming?.({
			label: "calculate pHash",
			status: "skipped",
			durationMs: 0,
			detail: "using stored pHash",
		});
	}
	return storedPhash;
}

export async function hasExifOrientationTransform(
	section: ConfigSection,
	filePath: string[],
): Promise<boolean> {
	invariant(section.path, "section.path");
	const fullPath = joinContainedSectionPath(section.path, filePath);
	try {
		const metadata = await sharp(fullPath).metadata();
		return (metadata.orientation ?? 1) > 1;
	} catch {
		return false;
	}
}

async function getImageDimensions(input: string | Buffer) {
	try {
		const metadata = await sharp(input).metadata();
		const width = metadata.width ?? fallbackDimensions.width;
		const height = metadata.height ?? fallbackDimensions.height;
		const orientation = metadata.orientation;
		const shouldSwapSides = orientation !== undefined && orientation >= 5 && orientation <= 8;
		return {
			width: shouldSwapSides ? height : width,
			height: shouldSwapSides ? width : height,
		};
	} catch {
		const fileBuffer = Buffer.isBuffer(input) ? input : fs.readFileSync(input);
		const dimensions = sizeOf(fileBuffer);
		const orientation = dimensions.orientation;
		const shouldSwapSides = orientation !== undefined && orientation >= 5 && orientation <= 8;
		return {
			width: shouldSwapSides
				? (dimensions.height ?? fallbackDimensions.height)
				: (dimensions.width ?? fallbackDimensions.width),
			height: shouldSwapSides
				? (dimensions.width ?? fallbackDimensions.width)
				: (dimensions.height ?? fallbackDimensions.height),
		};
	}
}

export function buildBasicFileMetaData(
	section: ConfigSection,
	filePath: string[],
): ThumbImageMetaData {
	invariant(section.path, "section.path");
	const fullPath = joinContainedSectionPath(section.path, filePath);
	return {
		FileName: path.basename(fullPath),
		MimeType: mime.lookup(fullPath),
		FileSize: fs.statSync(fullPath).size,
		COMPUTED: {
			Width: fallbackDimensions.width,
			Height: fallbackDimensions.height,
		},
		dimensions: fallbackDimensions,
	};
}

async function extractGpsCoordinates(input: string | Buffer): Promise<FileGpsCoordinates | null> {
	try {
		const exifr = await getExifr();
		const gps = await exifr.gps(input);
		if (!gps) {
			return null;
		}
		const latitude = normalizeCoordinate(gps.latitude);
		const longitude = normalizeCoordinate(gps.longitude);
		if (latitude === null || longitude === null) {
			return null;
		}
		return { latitude, longitude };
	} catch (error) {
		console.warn("metadata.gps_extract", {
			"metadata.result": "failed",
			"error.message": error instanceof Error ? error.message : String(error),
		});
		return null;
	}
}

async function getExifr() {
	if (!exifrModulePromise) {
		exifrModulePromise = import("exifr").then((module) => module.default ?? module);
	}
	return exifrModulePromise;
}

function normalizeCoordinate(value: unknown): number | null {
	if (typeof value !== "number" || !Number.isFinite(value)) {
		return null;
	}
	return value;
}

function reverseGeocodeLocation(gps: FileGpsCoordinates): FileLocationLabel | null {
	const cacheKey = `${gps.latitude.toFixed(4)},${gps.longitude.toFixed(4)}`;
	if (locationCache.has(cacheKey)) {
		return locationCache.get(cacheKey) ?? null;
	}

	try {
		const nearestCity = getNearestCity(gps.latitude, gps.longitude);
		const locality = nearestCity?.cityName?.trim();
		if (!locality) {
			locationCache.set(cacheKey, null);
			return null;
		}
		const location = {
			label: locality,
			locality,
			countryIso2: nearestCity.countryIso2 || undefined,
			countryName: nearestCity.countryName || undefined,
		} satisfies FileLocationLabel;
		locationCache.set(cacheKey, location);
		return location;
	} catch {
		locationCache.set(cacheKey, null);
		return null;
	}
}

export async function buildPerceptualHashFromFile(fullPath: string): Promise<string | null> {
	try {
		return await buildPerceptualHashFromSharpInput(fullPath);
	} catch {
		return null;
	}
}

export async function buildPerceptualHashFromBuffer(buffer: Buffer): Promise<string | null> {
	try {
		return await buildPerceptualHashFromSharpInput(buffer);
	} catch {
		return null;
	}
}

async function buildPerceptualHashFromSharpInput(input: string | Buffer) {
	const buffer = await sharp(input)
		.rotate()
		.resize(phashSampleSize, phashSampleSize, { fit: "fill" })
		.grayscale()
		.raw()
		.toBuffer();
	const matrix = new Array(phashSampleSize)
		.fill(null)
		.map((_, rowIndex) =>
			new Array(phashSampleSize)
				.fill(0)
				.map((__, columnIndex) => buffer[rowIndex * phashSampleSize + columnIndex] ?? 0),
		);
	const coefficients = discreteCosineTransform(matrix, phashSize);
	const values = coefficients.flat();
	const threshold = median(values.slice(1));
	const bits = values.map((value) => (value > threshold ? "1" : "0")).join("");
	return bitsToHex(bits);
}

function discreteCosineTransform(matrix: number[][], sampleCount: number) {
	const sourceSize = matrix.length;
	const result = Array.from({ length: sampleCount }, () => Array(sampleCount).fill(0));

	for (let u = 0; u < sampleCount; u += 1) {
		for (let v = 0; v < sampleCount; v += 1) {
			let sum = 0;
			for (let i = 0; i < sourceSize; i += 1) {
				for (let j = 0; j < sourceSize; j += 1) {
					sum +=
						matrix[i][j] *
						Math.cos(((2 * i + 1) * u * Math.PI) / (2 * sourceSize)) *
						Math.cos(((2 * j + 1) * v * Math.PI) / (2 * sourceSize));
				}
			}
			const alphaU = u === 0 ? Math.SQRT1_2 : 1;
			const alphaV = v === 0 ? Math.SQRT1_2 : 1;
			result[u][v] = (0.25 * alphaU * alphaV * sum) / sourceSize;
		}
	}

	return result;
}

function median(values: number[]) {
	const sorted = [...values].sort((left, right) => left - right);
	const middle = Math.floor(sorted.length / 2);
	if (sorted.length % 2 === 0) {
		return (sorted[middle - 1] + sorted[middle]) / 2;
	}
	return sorted[middle];
}

function bitsToHex(bits: string) {
	let hex = "";
	for (let index = 0; index < bits.length; index += 4) {
		hex += Number.parseInt(bits.slice(index, index + 4), 2).toString(16);
	}
	return hex;
}
