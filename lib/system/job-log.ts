import type { Job, Queue } from "bullmq";

export async function writeJobLog(queue: Queue, job: Job, message: string) {
	if (!job.id) {
		console.error("job_log.write", { "job_log.result": "failed", "job_log.reason": "missing_id" });
		return;
	}
	try {
		await queue.addJobLog(
			job.id,
			`${new Date().toISOString()} ${message.slice(0, 1000)}`,
			50,
		);
	} catch (error) {
		console.error("job_log.write", {
			"job_log.result": "failed",
			"job.id": job.id,
			"error.message": error instanceof Error ? error.message : String(error),
		});
	}
}
