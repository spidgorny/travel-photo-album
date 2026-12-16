import type { Job } from "bullmq";
import {
	scanCollection,
	type ScanCollectionOptions,
} from "../../scripts/enqueue-collection-scan.ts";
import type { ScanData } from "./scan-queue.ts";

export function createScanProcessor(
	runScan: typeof scanCollection = scanCollection,
) {
	return async (job: Job<ScanData>) => {
		await job.log(
			`Starting recursive scan (attempt ${job.attemptsMade + 1}): ${job.data.section}/${job.data.folder.join("/")}`,
		);
		try {
			const options: ScanCollectionOptions = {
				collectionInput: job.data.section,
				folder: job.data.folder,
				structuredLogs: true,
				onProgress: async (progress, message) => {
					await job.updateProgress(progress);
					await job.log(message);
				},
			};
			const result = await runScan(options);
			await job.log(
				"Discovery and enqueue complete; downstream jobs may still be running.",
			);
			return result;
		} catch (error) {
			await job.log(
				`Scan failed: ${error instanceof Error ? error.message : String(error)}`,
			);
			throw error;
		}
	};
}

export const processScanJob = createScanProcessor();
