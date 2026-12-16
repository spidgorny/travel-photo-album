import type { Job, Queue } from "bullmq";

export async function writeJobLog(queue: Queue, job: Job, message: string) {
	if (!job.id) {
		console.error("job-log: cannot record log for job without an id");
		return;
	}
	try {
		await queue.addJobLog(
			job.id,
			`${new Date().toISOString()} ${message.slice(0, 1000)}`,
			50,
		);
	} catch (error) {
		console.error("job-log: unable to record job log", error);
	}
}
