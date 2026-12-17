import "../lib/system/load-env.ts";
import { spawn } from "node:child_process";

async function composeUp(args: string[]) {
	const child = spawn(
		"docker",
		["compose", ...args],
		{
			stdio: "inherit",
		},
	);
	await new Promise<void>((resolve, reject) => {
		child.once("error", reject);
		child.once("exit", (code, signal) => {
			if (code === 0) resolve();
			else
				reject(
					new Error(`Docker Compose failed (${signal ?? code ?? "unknown"})`),
				);
		});
	});
}

const baseUrl = process.env.OLLAMA_BASE_URL?.trim();
const model = process.env.OLLAMA_MODEL?.trim();
if (!baseUrl || !model) {
	throw new Error(
		"Set OLLAMA_BASE_URL and OLLAMA_MODEL before starting development",
	);
}
const url = new URL(baseUrl);
await composeUp(["up", "-d", "--wait", "typesense", "kvrocks", "redis"]);

try {
	await fetch(new URL("api/tags", `${baseUrl.replace(/\/+$/, "")}/`), {
		signal: AbortSignal.timeout(3000),
	});
} catch (error) {
	if (
		url.protocol !== "http:" ||
		!["127.0.0.1", "localhost"].includes(url.hostname) ||
		url.port !== "11434"
	) {
		throw new Error("Configured Ollama server is unreachable", {
			cause: error,
		});
	}
	await composeUp(["--profile", "ollama", "up", "-d", "--wait", "ollama"]);
}
