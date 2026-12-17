import type { Metadata } from "next";
import { getConfig } from "../../lib/config/config";
import { getSystemHealth } from "../../lib/system/service-health";
import type { UISection } from "../_components/ui-types";
import { HealthDashboard } from "./health-dashboard";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const metadata: Metadata = {
	title: "System health",
	description:
		"Live health dashboard for Kvrocks, Redis, BullMQ queues, Typesense, Ollama, SigLIP 2, InsightFace, and media collections.",
};

export default async function HealthPage() {
	const config = getConfig();
	const sections = (Array.isArray(config?.sections) ? config.sections : []).map(
		(section, index) => ({
			...section,
			id: index,
		}),
	) as UISection[];
	const initialData = await getSystemHealth();

	return <HealthDashboard sections={sections} initialData={initialData} />;
}
