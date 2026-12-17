import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { fileURLToPath } from "node:url";
import { createInterface } from "node:readline";
import type { StoredFaceMetadata } from "./files-types.ts";
import {
	getFaceMatchThreshold,
	getFaceModelName,
	getFacePeopleFile,
	getFaceProviders,
} from "./face-jobs.ts";

export interface FaceAnalyzeRequest {
	id?: string;
	imagePath?: string;
	imageBase64?: string;
	relativeParts: string[];
}

export interface FaceAnalyzer {
	analyze(request: FaceAnalyzeRequest): Promise<StoredFaceMetadata>;
	close(): Promise<void>;
}

interface PendingRequest {
	resolve: (value: StoredFaceMetadata) => void;
	reject: (error: Error) => void;
}

interface WorkerResponse {
	ready?: boolean;
	error?: string;
	model?: string;
	people?: number;
	id?: string;
	ok?: boolean;
	data?: StoredFaceMetadata;
}

export interface FaceAnalyzerReadyInfo {
	model: string;
	peopleCount: number;
}

const defaultScriptPath = fileURLToPath(
	new URL("../../scripts/index-faces.py", import.meta.url),
);

export class PythonFaceClient {
	private child: ChildProcessWithoutNullStreams | null = null;
	private readyPromise: Promise<void> | null = null;
	private pending = new Map<string, PendingRequest>();
	private nextId = 1;
	private closed = false;
	readyInfo: FaceAnalyzerReadyInfo | null = null;

	constructor(
		private readonly options: {
			pythonBin?: string;
			scriptPath?: string;
			model?: string;
			providers?: string;
			peopleFile?: string;
			matchThreshold?: number;
			detSize?: number;
			ctxId?: number;
		} = {},
	) {}

	private spawnClient() {
		const pythonBin =
			this.options.pythonBin ??
			process.env.FACE_PYTHON_BIN?.trim() ??
			"python3";
		const scriptPath =
			this.options.scriptPath ??
			process.env.FACE_SCRIPT_PATH?.trim() ??
			defaultScriptPath;
		const model = this.options.model ?? getFaceModelName();
		const providers = this.options.providers ?? getFaceProviders();
		const peopleFile = this.options.peopleFile ?? getFacePeopleFile();
		const matchThreshold =
			this.options.matchThreshold ?? getFaceMatchThreshold();
		const args = [
			scriptPath,
			"--worker",
			"--model",
			model,
			"--providers",
			providers,
			"--match-threshold",
			String(matchThreshold),
		];
		if (this.options.detSize)
			args.push("--det-size", String(this.options.detSize));
		if (this.options.ctxId !== undefined)
			args.push("--ctx-id", String(this.options.ctxId));
		if (peopleFile) args.push("--people-file", peopleFile);

		const child = spawn(pythonBin, args, {
			env: process.env,
			stdio: ["pipe", "pipe", "pipe"],
		});
		this.child = child;
		let stderrBuffer = "";
		child.stderr.on("data", (chunk: Buffer) => {
			stderrBuffer = `${stderrBuffer}${chunk.toString()}`.slice(-4000);
		});

		let resolveReady!: () => void;
		let rejectReady!: (error: Error) => void;
		const readyPromise = new Promise<void>((resolve, reject) => {
			resolveReady = resolve;
			rejectReady = reject;
		});
		this.readyPromise = readyPromise;

		const lines = createInterface({ input: child.stdout });
		lines.on("line", (line) => {
			let message: WorkerResponse;
			try {
				message = JSON.parse(line) as WorkerResponse;
			} catch {
				return;
			}
			if (message.ready === true) {
				this.readyInfo = {
					model: typeof message.model === "string" ? message.model : "",
					peopleCount: typeof message.people === "number" ? message.people : 0,
				};
				resolveReady();
				return;
			}
			if (message.ready === false) {
				rejectReady(
					new Error(message.error || "Face analyzer failed to start"),
				);
				return;
			}
			if (typeof message.id !== "string") {
				return;
			}
			const pending = this.pending.get(message.id);
			if (!pending) {
				return;
			}
			this.pending.delete(message.id);
			if (message.ok && message.data) {
				pending.resolve(message.data);
			} else {
				pending.reject(new Error(message.error || "Face analysis failed"));
			}
		});

		const failAll = (error: Error) => {
			if (this.readyPromise === readyPromise) {
				rejectReady(error);
			}
			for (const pending of this.pending.values()) {
				pending.reject(error);
			}
			this.pending.clear();
			if (this.child === child) {
				this.child = null;
				this.readyPromise = null;
			}
		};

		child.once("error", (error) => {
			failAll(new Error(`Unable to start face analyzer: ${error.message}`));
		});
		child.once("exit", (code, signal) => {
			const detail = stderrBuffer.trim().split("\n").slice(-3).join(" | ");
			failAll(
				new Error(
					`Face analyzer exited (${signal ?? code ?? "unknown"})${detail ? `: ${detail}` : ""}`,
				),
			);
		});
	}

	async ensureReady() {
		if (!this.child) {
			this.spawnClient();
		}
		await this.readyPromise;
	}

	async analyze(request: FaceAnalyzeRequest): Promise<StoredFaceMetadata> {
		if (this.closed) {
			throw new Error("Face analyzer is closed");
		}
		await this.ensureReady();
		const child = this.child;
		if (!child) {
			throw new Error("Face analyzer is not running");
		}
		const id = request.id ?? String(this.nextId++);
		return await new Promise<StoredFaceMetadata>((resolve, reject) => {
			this.pending.set(id, { resolve, reject });
			child.stdin.write(
				`${JSON.stringify({
					id,
					imagePath: request.imagePath,
					imageBase64: request.imageBase64,
					relativeParts: request.relativeParts,
				})}\n`,
				(error) => {
					if (!error) return;
					this.pending.delete(id);
					reject(error);
				},
			);
		});
	}

	async close() {
		this.closed = true;
		const child = this.child;
		this.child = null;
		this.readyPromise = null;
		if (!child) return;
		child.stdin.end();
		child.kill("SIGTERM");
		await new Promise<void>((resolve) => {
			if (child.exitCode !== null || child.signalCode !== null) {
				resolve();
				return;
			}
			const timer = setTimeout(() => {
				child.kill("SIGKILL");
				resolve();
			}, 2000);
			child.once("exit", () => {
				clearTimeout(timer);
				resolve();
			});
		});
	}
}

/**
 * Pool of persistent Python analyzer subprocesses. Each slot processes one
 * image at a time so BullMQ concurrency maps to independent Python workers.
 */
export class PythonFaceAnalyzerPool implements FaceAnalyzer {
	private readonly clients: PythonFaceClient[];
	private readonly busy: boolean[];
	private readonly waiters: Array<(index: number) => void> = [];

	constructor(
		size: number,
		private readonly options: ConstructorParameters<
			typeof PythonFaceClient
		>[0] = {},
	) {
		const count = Number.isInteger(size) && size > 0 ? size : 1;
		this.clients = Array.from(
			{ length: count },
			() => new PythonFaceClient(this.options),
		);
		this.busy = Array.from({ length: count }, () => false);
	}

	async start() {
		await Promise.all(this.clients.map((client) => client.ensureReady()));
	}

	getReadyInfo(): FaceAnalyzerReadyInfo {
		const info = this.clients[0]?.readyInfo;
		return info ?? { model: getFaceModelName(), peopleCount: 0 };
	}

	private async acquire() {
		const free = this.busy.indexOf(false);
		if (free >= 0) {
			this.busy[free] = true;
			return free;
		}
		return await new Promise<number>((resolve) => {
			this.waiters.push(resolve);
		});
	}

	private release(index: number) {
		const next = this.waiters.shift();
		if (next) {
			next(index);
			return;
		}
		this.busy[index] = false;
	}

	async analyze(request: FaceAnalyzeRequest): Promise<StoredFaceMetadata> {
		const index = await this.acquire();
		try {
			return await this.clients[index].analyze(request);
		} finally {
			this.release(index);
		}
	}

	async close() {
		await Promise.allSettled(this.clients.map((client) => client.close()));
	}
}
