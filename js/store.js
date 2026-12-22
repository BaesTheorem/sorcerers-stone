// Keeps the disc image, the saves and the settings on the visitor's device.
//
// Everything goes into the origin private file system of the browser (OPFS):
// a folder on the visitor's own disk that only pages of this web address can
// read. Nothing goes to a server.
//
//   se-web/disc/image.iso    the copy of the disc image (optional)
//   se-web/disc/info.json    its name, size and volume label
//   se-web/saves/            the save files of the game, as the engine wrote them
//   se-web/settings/         SE-HP.ini and SE-User.ini (options and key bindings)
//
// Without OPFS the store keeps saves and settings in memory, so the game still
// runs, and `persistent` is false.

// A host such as GitHub Pages gives all the sites of one account the same web
// address, and the browser has one private file system for each address. So
// the data of this site has a folder of its own. The name must not change:
// a different name hides the saves of each person who played before.
export const STORAGE_ID = "se-web";
const DISC_DIR = "disc";
const DISC_FILE = "image.iso";
const DISC_INFO = "info.json";

export class Store {
	constructor(root) {
		this.root = root; // FileSystemDirectoryHandle, or null
		this.memory = new Map(); // "dir/name" -> Uint8Array, when there is no OPFS
	}

	static async open() {
		try {
			if (navigator.storage && navigator.storage.getDirectory) {
				const origin = await navigator.storage.getDirectory();
				const root = await origin.getDirectoryHandle(STORAGE_ID, { create: true });
				// Safari had OPFS for years with no way to write from a page
				const probe = await root.getFileHandle(".probe", { create: true });
				if (typeof probe.createWritable === "function") {
					await root.removeEntry(".probe").catch(() => {});
					return new Store(root);
				}
			}
		} catch {
			// A private window, or storage that the browser settings turned off
		}
		return new Store(null);
	}

	get persistent() {
		return this.root !== null;
	}

	async dir(name, create = false) {
		try {
			return await this.root.getDirectoryHandle(name, { create });
		} catch (error) {
			if (error && error.name === "NotFoundError") return null;
			throw error;
		}
	}

	// [{ name, size, lastModified }], sorted by name
	async list(dirName) {
		const out = [];
		if (!this.root) {
			for (const [key, data] of this.memory) {
				if (key.startsWith(dirName + "/")) out.push({ name: key.slice(dirName.length + 1), size: data.length, lastModified: 0 });
			}
		} else {
			const dir = await this.dir(dirName);
			if (dir) {
				for await (const [name, handle] of dir.entries()) {
					if (handle.kind !== "file") continue;
					try {
						const file = await handle.getFile();
						out.push({ name, size: file.size, lastModified: file.lastModified });
					} catch (error) {
						// The engine removed the file while this loop ran (a save replaces its files)
						if (!error || error.name !== "NotFoundError") throw error;
					}
				}
			}
		}
		return out.sort((a, b) => a.name.localeCompare(b.name));
	}

	async read(dirName, name) {
		if (!this.root) return this.memory.get(dirName + "/" + name) || null;
		const dir = await this.dir(dirName);
		if (!dir) return null;
		try {
			const file = await (await dir.getFileHandle(name)).getFile();
			return new Uint8Array(await file.arrayBuffer());
		} catch (error) {
			if (error && error.name === "NotFoundError") return null;
			throw error;
		}
	}

	// The browser puts the new data in place only when the write is complete,
	// so a page that closes in the middle leaves the file as it was.
	async write(dirName, name, bytes) {
		if (!this.root) {
			this.memory.set(dirName + "/" + name, bytes.slice());
			return;
		}
		const dir = await this.dir(dirName, true);
		const writable = await (await dir.getFileHandle(name, { create: true })).createWritable();
		try {
			await writable.write(bytes);
			await writable.close();
		} catch (error) {
			await writable.abort().catch(() => {});
			throw error;
		}
	}

	async remove(dirName, name) {
		if (!this.root) {
			this.memory.delete(dirName + "/" + name);
			return;
		}
		const dir = await this.dir(dirName);
		if (dir) await dir.removeEntry(name).catch(() => {});
	}

	async clear(dirName) {
		if (!this.root) {
			for (const key of [...this.memory.keys()]) if (key.startsWith(dirName + "/")) this.memory.delete(key);
			return;
		}
		await this.root.removeEntry(dirName, { recursive: true }).catch(() => {});
	}

	// --- The disc image ---

	// { file, info } of the stored copy, or null
	async disc() {
		if (!this.root) return null;
		const dir = await this.dir(DISC_DIR);
		if (!dir) return null;
		try {
			// The info file is written last. A copy that stopped early has none, or has
			// a size that does not agree, and is not a disc image that the page can use.
			const info = JSON.parse(await (await (await dir.getFileHandle(DISC_INFO)).getFile()).text());
			const file = await (await dir.getFileHandle(DISC_FILE)).getFile();
			if (!file.size || info.size !== file.size) return null;
			return { file, info };
		} catch (error) {
			if (error && (error.name === "NotFoundError" || error instanceof SyntaxError)) return null;
			throw error;
		}
	}

	// Copies the picked file into the store. onProgress(bytesDone, bytesTotal).
	// signal (AbortSignal) stops the copy.
	async storeDisc(file, info = {}, onProgress = null, signal = undefined) {
		if (!this.root) throw new Error("This browser gives the page no storage for the disc image.");
		const dir = await this.dir(DISC_DIR, true);
		await dir.removeEntry(DISC_INFO).catch(() => {});
		const writable = await (await dir.getFileHandle(DISC_FILE, { create: true })).createWritable();
		let done = 0;
		const counter = new TransformStream({
			transform(chunk, controller) {
				done += chunk.byteLength;
				if (onProgress) onProgress(done, file.size);
				controller.enqueue(chunk);
			},
		});
		try {
			// pipeTo closes the file at the end, and drops what it wrote if the copy stops
			await file.stream().pipeThrough(counter).pipeTo(writable, { signal });
		} catch (error) {
			// The disk is full, the browser gives this site too little space (a private
			// window gives approximately 100 MB), or the person stopped the copy
			await dir.removeEntry(DISC_FILE).catch(() => {});
			throw error;
		}
		await this.write(DISC_DIR, DISC_INFO, new TextEncoder().encode(JSON.stringify({ ...info, name: file.name, size: file.size, storedAt: Date.now() })));
		return this.disc();
	}

	async removeDisc() {
		await this.clear(DISC_DIR);
	}

	// --- The browser's own limits ---

	// { usage, quota } in bytes, or null
	async estimate() {
		try {
			return await navigator.storage.estimate();
		} catch {
			return null;
		}
	}

	// Asks the browser to keep the data when the disk is almost full. Without this
	// the browser can remove the data of sites that the person did not open for
	// some time. Returns true when the browser agreed.
	async keep() {
		try {
			if (await navigator.storage.persisted()) return true;
			return await navigator.storage.persist();
		} catch {
			return false;
		}
	}
}
