import assert from "node:assert/strict";
import { test } from "node:test";
import { PHASE_DEVELOPMENT_SERVER, PHASE_PRODUCTION_BUILD } from "next/constants";
import nextConfig from "../next.config.ts";

test("development queue defaults to Compose Redis without overriding configuration", () => {
	const previousThumb = process.env.THUMB_QUEUE_URL;
	const previousBullmq = process.env.BULLMQ_REDIS_URL;
	try {
		delete process.env.THUMB_QUEUE_URL;
		delete process.env.BULLMQ_REDIS_URL;
		nextConfig(PHASE_PRODUCTION_BUILD);
		assert.equal(process.env.BULLMQ_REDIS_URL, undefined);
		nextConfig(PHASE_DEVELOPMENT_SERVER);
		assert.equal(process.env.BULLMQ_REDIS_URL, "redis://127.0.0.1:6399");

		process.env.BULLMQ_REDIS_URL = "redis://example.test:1234";
		nextConfig(PHASE_DEVELOPMENT_SERVER);
		assert.equal(process.env.BULLMQ_REDIS_URL, "redis://example.test:1234");

		delete process.env.BULLMQ_REDIS_URL;
		process.env.THUMB_QUEUE_URL = "redis://example.test:5678";
		nextConfig(PHASE_DEVELOPMENT_SERVER);
		assert.equal(process.env.BULLMQ_REDIS_URL, undefined);
	} finally {
		if (previousThumb === undefined) delete process.env.THUMB_QUEUE_URL;
		else process.env.THUMB_QUEUE_URL = previousThumb;
		if (previousBullmq === undefined) delete process.env.BULLMQ_REDIS_URL;
		else process.env.BULLMQ_REDIS_URL = previousBullmq;
	}
});
