import "../lib/system/load-env.ts";
import { spawn } from "node:child_process";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const children = [
	spawn(
		process.execPath,
		[require.resolve("next/dist/bin/next"), "dev", ...process.argv.slice(2)],
		{
			stdio: "inherit",
		},
	),
	spawn(
		process.execPath,
		["--import", "tsx", "scripts/description-worker.ts"],
		{
			stdio: "inherit",
		},
	),
];
let stopping = false;

function stop(exitCode: number, signal: NodeJS.Signals = "SIGTERM") {
	if (stopping) return;
	stopping = true;
	process.exitCode = exitCode;
	for (const child of children) {
		if (child.exitCode === null && child.signalCode === null)
			child.kill(signal);
	}
}

for (const child of children) {
	child.on("error", (error) => {
		console.error("Development process failed to start:", error);
		stop(1);
	});
	child.on("exit", (code, signal) => {
		if (!stopping) {
			console.error(
				`Development process exited (${signal ?? code ?? "unknown"})`,
			);
			stop(code || 1);
		}
	});
}

process.on("SIGINT", () => stop(130, "SIGINT"));
process.on("SIGTERM", () => stop(143));
