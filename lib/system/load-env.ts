import fs from "node:fs";
import path from "node:path";
import dotenv from "dotenv";

const inDocker =
	process.env.DOCKER_CONTAINER?.trim() === "1" || fs.existsSync("/.dockerenv");

// Compose already injects the correct container env (e.g. redis://redis:6379).
// Never let a synced host .env/.env.local override it with host values such as
// redis://127.0.0.1:6399 when running inside Docker.
dotenv.config({ path: path.join(process.cwd(), ".env"), override: false });
dotenv.config({
	path: path.join(process.cwd(), ".env.local"),
	override: !inDocker,
});
