import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import { test } from "node:test";
import { ensureOllamaModel } from "../lib/system/ollama-model";

test("uses installed models and never downloads missing models", async (t) => {
	let installed = true;
	let pulls = 0;
	const server = createServer((request, response) => {
		response.setHeader("Content-Type", "application/json");
		if (request.url === "/api/tags") {
			response.end(
				JSON.stringify({
					models: installed ? [{ name: "vision:latest" }] : [],
				}),
			);
		} else {
			pulls++;
			response.writeHead(404).end();
		}
	});
	server.listen(0, "127.0.0.1");
	await once(server, "listening");
	t.after(() => server.close());
	const address = server.address();
	assert(address && typeof address !== "string");
	const base = `http://127.0.0.1:${address.port}`;

	await ensureOllamaModel(base, "vision");
	assert.equal(pulls, 0);
	installed = false;
	await assert.rejects(ensureOllamaModel(base, "vision"), /model vision is not installed/);
	assert.equal(pulls, 0);
});

test("reports an unavailable model list", async (t) => {
	const server = createServer((_request, response) => {
		response.setHeader("Content-Type", "application/json");
		response.writeHead(503).end(JSON.stringify({ error: "unavailable" }));
	});
	server.listen(0, "127.0.0.1");
	await once(server, "listening");
	t.after(() => server.close());
	const address = server.address();
	assert(address && typeof address !== "string");
	await assert.rejects(
		ensureOllamaModel(`http://127.0.0.1:${address.port}`, "missing"),
		/model list returned HTTP 503/,
	);
});
