// @ts-nocheck
import "../lib/system/load-env.ts";
import process from "process";
import { closeRedisClient } from "../lib/system/cache.ts";
import {
	closeThumbKvClient,
	getThumbKvClient,
} from "../lib/media/thumb-store.ts";
import {
	geocodeGpsCoordinates,
	normalizeStoredGps,
} from "../lib/media/file-meta.ts";
import { compareAndSetMetaBlobs } from "../lib/media/meta-cas.ts";
import {
	getLegacyMetadataDirectoryPattern,
	getMetadataVersion,
	replaceV2MetadataIfUnchanged,
	scanV2MetadataEntries,
} from "../lib/media/metadata-dao.ts";
import { Logger } from "../lib/system/logger.ts";

const logger = new Logger("index-geolocation");

async function main() {
	const { force } = parseArgs(process.argv.slice(2));
	const client = await getThumbKvClient();
	if (!client) {
		throw new Error("Kvrocks is not configured or unavailable");
	}
	if (getMetadataVersion() === "2") {
		await indexV2Locations(force);
		return;
	}

	let scannedKeys = 0;
	let updatedKeys = 0;
	let scannedEntries = 0;
	let filesWithStoredMeta = 0;
	let filesWithGps = 0;
	let filesWithResolvedCity = 0;
	let filesWithExistingLocation = 0;
	let skippedAlreadyHasLocation = 0;
	let skippedNoCityMatch = 0;
	let skippedUnchanged = 0;
	let updatedEntries = 0;
	let invalidJsonKeys = 0;
	const match = getLegacyMetadataDirectoryPattern();

	logger.log(`Scanning ${match}...`);

	for await (const batch of client.scanIterator({ MATCH: match, COUNT: 200 })) {
		const keys = Array.isArray(batch) ? batch : [batch];
		for (const key of keys) {
			if (typeof key !== "string" || !key.length) {
				continue;
			}
			scannedKeys += 1;
			const raw = await client.get(key);
			if (!raw) {
				continue;
			}

			let parsed;
			try {
				parsed = JSON.parse(raw);
			} catch {
				invalidJsonKeys += 1;
				console.warn(`skip ${key} (invalid JSON)`);
				continue;
			}
			if (!parsed || typeof parsed !== "object") {
				continue;
			}

			let keyChanged = false;
			for (const [fileName, entry] of Object.entries(parsed)) {
				if (!entry || typeof entry !== "object") {
					continue;
				}
				scannedEntries += 1;
				filesWithStoredMeta += 1;
				const gps = normalizeStoredGps(entry.GPS);
				if (!gps) {
					continue;
				}
				filesWithGps += 1;
				const location = geocodeGpsCoordinates(gps);
				const gpsLabel = `${gps.latitude.toFixed(6)}, ${gps.longitude.toFixed(6)}`;
				const locationLabel = location
					? [location.label, location.countryName].filter(Boolean).join(", ")
					: "no city match";
				if (location) {
					filesWithResolvedCity += 1;
				}
				if (!force && entry.location && typeof entry.location === "object") {
					filesWithExistingLocation += 1;
					skippedAlreadyHasLocation += 1;
					logger.log(
						`skip ${key} :: ${fileName} :: GPS ${gpsLabel} -> ${locationLabel} (already has location)`,
					);
					continue;
				}
				if (!location) {
					skippedNoCityMatch += 1;
					logger.log(`skip ${key} :: ${fileName} :: GPS ${gpsLabel} -> no city match`);
					continue;
				}
				const previousLocation = JSON.stringify(entry.location ?? null);
				const nextLocation = JSON.stringify(location);
				if (previousLocation === nextLocation) {
					skippedUnchanged += 1;
					logger.log(
						`skip ${key} :: ${fileName} :: GPS ${gpsLabel} -> ${locationLabel} (unchanged)`,
					);
					continue;
				}
				parsed[fileName] = {
					...entry,
					location,
				};
				keyChanged = true;
				updatedEntries += 1;
				logger.log(`update ${key} :: ${fileName} :: GPS ${gpsLabel} -> ${locationLabel}`);
			}

			if (!keyChanged) {
				continue;
			}

			if (!(await compareAndSetMetaBlobs(client, [key], [raw], JSON.stringify(parsed)))) {
				throw new Error(`Metadata changed while indexing ${key}; rerun geolocation indexing`);
			}
			updatedKeys += 1;
			logger.log(`updated ${key}`);
		}
	}

	logger.log("Geolocation index complete:");
	logger.log(`  keys scanned: ${scannedKeys}`);
	logger.log(`  keys updated: ${updatedKeys}`);
	logger.log(`  keys with invalid JSON: ${invalidJsonKeys}`);
	logger.log(`  files scanned: ${scannedEntries}`);
	logger.log(`  files with stored metadata: ${filesWithStoredMeta}`);
	logger.log(`  files with GPS EXIF: ${filesWithGps}`);
	logger.log(`  files with detected city: ${filesWithResolvedCity}`);
	logger.log(`  files already containing location: ${filesWithExistingLocation}`);
	logger.log(`  files updated: ${updatedEntries}`);
	logger.log(`  skipped (already has location): ${skippedAlreadyHasLocation}`);
	logger.log(`  skipped (no city match): ${skippedNoCityMatch}`);
	logger.log(`  skipped (unchanged): ${skippedUnchanged}`);
}

async function indexV2Locations(force: boolean) {
	let scanned = 0;
	let withGps = 0;
	let updated = 0;
	for await (const { key, raw, entry } of scanV2MetadataEntries()) {
		scanned++;
		const gps = normalizeStoredGps(entry.GPS);
		if (!gps) continue;
		withGps++;
		if (!force && entry.location) continue;
		const location = geocodeGpsCoordinates(gps);
		if (!location || JSON.stringify(location) === JSON.stringify(entry.location)) continue;
		if (!(await replaceV2MetadataIfUnchanged(key, raw, { ...entry, location }))) {
			throw new Error(`Metadata changed while indexing ${key}; rerun geolocation indexing`);
		}
		updated++;
	}
	logger.log(`V2 geolocation: ${scanned} files scanned, ${withGps} with GPS, ${updated} updated`);
	logger.log("Only v2 metadata was indexed; migrate legacy entries first.");
}

function parseArgs(args) {
	return {
		force: args.includes("--force"),
	};
}

main()
	.catch((error) => {
		console.error(error instanceof Error ? error.message : String(error));
		process.exitCode = 1;
	})
	.finally(async () => {
		await Promise.allSettled([closeThumbKvClient(), closeRedisClient()]);
	});
