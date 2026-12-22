// Shows the game folders of a disc image to the engine.
//
// The engine sees a normal game folder at /game. Each file starts as an empty
// placeholder, so that folder scans find every name. The engine asks for a file
// before it opens it (Module.ensureRemoteFile), and the data comes from the disc
// image at that moment. A session reads only the files that it uses.

import { IsoImage } from "./iso9660.js";

export const GAME_ROOT = "/game";

// The folders of the disc that hold the game. The other folders hold the
// installer, DirectX and the autorun menu.
const GAME_FOLDERS = ["System", "Maps", "Music", "Sounds", "Textures"];

// Windows program files. The engine does not run them. It reads HP.exe to identify
// the release, and no other file of these types.
const SKIP = /\.(dll|exe|ico)$/i;
const KEEP = /^system\/hp\.exe$/i;

export class DiscError extends Error {}

export class Disc {
	constructor(iso) {
		this.iso = iso;
		this.loaded = new Set(); // Lower-case paths whose data is in the virtual file system
		this.bytesLoaded = 0;
		this.onLoad = null; // (entry) => void, for a progress display
	}

	static async open(blob) {
		const iso = await IsoImage.open(blob);
		const disc = new Disc(iso);
		for (const name of ["System/HarryPotter.u", "System/Engine.u", "Maps/Startup.unr"]) {
			if (!iso.find(name)) {
				throw new DiscError("This disc image does not hold the game. It has no " + name + ".");
			}
		}
		return disc;
	}

	// The files that the engine can open
	gameFiles() {
		const out = [];
		for (const folder of GAME_FOLDERS) {
			for (const entry of this.iso.list(folder)) {
				if (SKIP.test(entry.path) && !KEEP.test(entry.path)) continue;
				out.push(entry);
			}
		}
		return out;
	}

	// Make the folder tree and one empty file for each game file
	mount(FS) {
		this.FS = FS;
		FS.mkdirTree(GAME_ROOT);
		for (const folder of GAME_FOLDERS) FS.mkdirTree(GAME_ROOT + "/" + folder);
		for (const entry of this.gameFiles()) {
			const full = GAME_ROOT + "/" + entry.path;
			FS.mkdirTree(full.slice(0, full.lastIndexOf("/")));
			FS.writeFile(full, new Uint8Array(0));
		}
	}

	// Read one file of the disc into memory, by its path on the disc
	async read(path) {
		const entry = this.iso.find(path);
		if (!entry) return null;
		return this.iso.read(entry);
	}

	async readText(path) {
		const data = await this.read(path);
		return data ? new TextDecoder("windows-1252").decode(data) : null;
	}

	// Module.ensureRemoteFile. The engine calls it with the path that it is about
	// to open. Returns 0 always: a path that is not on the disc is a file of the
	// engine's own (a save, an ini file), or a name that the engine only tries.
	async ensure(path) {
		const key = toDiscKey(path);
		if (key === null || this.loaded.has(key)) return 0;
		const entry = this.iso.find(key);
		if (!entry) return 0;
		const full = GAME_ROOT + "/" + entry.path;
		// A file that is not empty came from the engine or from the page, and stays
		let size = -1;
		try {
			size = this.FS.stat(full).size;
		} catch {
			// The engine removed the placeholder
		}
		if (size !== 0) {
			this.loaded.add(key);
			return 0;
		}
		const data = await this.iso.read(entry);
		this.FS.writeFile(full, data, { canOwn: true });
		this.loaded.add(key);
		this.bytesLoaded += data.length;
		if (this.onLoad) this.onLoad(entry);
		return 0;
	}
}

// "/game/System/../Maps/Startup.unr" becomes "maps/startup.unr".
// Returns null for a path outside the game folder.
function toDiscKey(path) {
	const parts = [];
	for (const part of path.replace(/\\/g, "/").split("/")) {
		if (part === "" || part === ".") continue;
		if (part === "..") parts.pop();
		else parts.push(part);
	}
	const root = GAME_ROOT.slice(1).toLowerCase();
	if (parts.length < 2 || parts[0].toLowerCase() !== root) return null;
	return parts.slice(1).join("/").toLowerCase();
}
