import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import {
	mkdtemp,
	mkdir,
	readFile,
	rm,
	symlink,
	writeFile,
} from "node:fs/promises";
import { createServer } from "node:net";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const root = fileURLToPath(new URL("../", import.meta.url));

test(
	"development launcher starts Next.js and the description worker, then stops both",
	{ timeout: 45_000 },
	async () => {
		const fixture = await mkdtemp(path.join(os.tmpdir(), "photo-dev-"));
		await mkdir(path.join(fixture, "app"));
		await mkdir(path.join(fixture, "scripts"));
		await symlink(
			path.join(root, "node_modules"),
			path.join(fixture, "node_modules"),
			"dir",
		);
		await writeFile(
			path.join(fixture, "package.json"),
			'{"private":true,"type":"module"}',
		);
		await writeFile(
			path.join(fixture, "app", "layout.js"),
			"export default function Layout({children}) { return <html><body>{children}</body></html> }",
		);
		await writeFile(
			path.join(fixture, "app", "page.js"),
			"export default function Page() { return <h1>Fixture</h1> }",
		);
		await writeFile(
			path.join(fixture, "scripts", "description-worker.ts"),
			`
		import { writeFileSync } from "node:fs";
		process.on("SIGTERM", () => { writeFileSync("worker-stopped", "yes"); process.exit(0); });
		console.log("description fixture ready");
		setInterval(() => {}, 1000);
	`,
		);
		const listener = createServer();
		await new Promise<void>((resolve) =>
			listener.listen(0, "127.0.0.1", resolve),
		);
		const address = listener.address();
		assert(address && typeof address !== "string");
		const port = address.port;
		await new Promise<void>((resolve) => listener.close(() => resolve()));

		const child = spawn(
			process.execPath,
			[
				"--import",
				require.resolve("tsx"),
				path.join(root, "scripts", "dev.ts"),
				"--webpack",
			],
			{
				cwd: fixture,
				env: {
					...process.env,
					PORT: String(port),
					NEXT_TELEMETRY_DISABLED: "1",
				},
				stdio: ["ignore", "pipe", "pipe"],
			},
		);
		let output = "";
		const collect = (chunk: Buffer) => {
			output += chunk.toString();
		};
		child.stdout.on("data", collect);
		child.stderr.on("data", collect);
		try {
			const deadline = Date.now() + 30_000;
			while (
				(!output.includes("description fixture ready") ||
					!output.includes("Ready in")) &&
				child.exitCode === null &&
				Date.now() < deadline
			) {
				await new Promise((resolve) => setTimeout(resolve, 100));
			}
			assert.match(output, /description fixture ready/);
			assert.match(output, /Ready in/);
			const response = await fetch(`http://127.0.0.1:${port}/`);
			assert.equal(response.status, 200, output);
			assert.match(await response.text(), /Fixture/);
			child.kill("SIGTERM");
			await once(child, "exit");
			assert.equal(
				await readFile(path.join(fixture, "worker-stopped"), "utf8"),
				"yes",
			);
		} finally {
			if (child.exitCode === null && child.signalCode === null) {
				child.kill("SIGTERM");
				await once(child, "exit");
			}
			await rm(fixture, { recursive: true, force: true });
		}
	},
);
