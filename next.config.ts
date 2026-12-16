import type { NextConfig } from "next";
import { PHASE_DEVELOPMENT_SERVER } from "next/constants";

const nextConfig = (phase: string): NextConfig => {
	if (
		phase === PHASE_DEVELOPMENT_SERVER &&
		!process.env.THUMB_QUEUE_URL?.trim() &&
		!process.env.BULLMQ_REDIS_URL?.trim()
	) {
		process.env.BULLMQ_REDIS_URL = "redis://127.0.0.1:6399";
	}

	return { reactStrictMode: true };
};

export default nextConfig;
