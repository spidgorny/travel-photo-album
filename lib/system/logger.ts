export class Logger {
	constructor(private readonly moduleName: string) {}
	log(...args: unknown[]) {
		const timestamp = new Date().toISOString();
		console.log(`[${timestamp}] ${this.moduleName}`, ...args);
	}
}
