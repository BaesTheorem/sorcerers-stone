// The save files as one zip file: a backup, or a move to a different browser
// or to the desktop build of the engine.
//
// The zip library loads only when the person makes or reads a backup.

import { SAVES } from "./engine.js";

// The names that the engine writes into the save folder of the game
const SAVE_NAME = /^(Save\d{1,3}\.usa(\.old)?|GameSaveInfo\d{1,3})$/i;
// The first four bytes of an Unreal package, which a .usa file is
const PACKAGE_TAG = [0xc1, 0x83, 0x2a, 0x9e];

const MAX_FILE_BYTES = 64 * 1024 * 1024;
const MAX_TOTAL_BYTES = 512 * 1024 * 1024;
const MAX_FILES = 400;

let zipLibrary = null;
function loadZip() {
	if (!zipLibrary) zipLibrary = import("../vendor/fflate/fflate.js");
	return zipLibrary;
}

function isZip(bytes) {
	return bytes.length > 4 && bytes[0] === 0x50 && bytes[1] === 0x4b && (bytes[2] === 0x03 || bytes[2] === 0x05) && (bytes[3] === 0x04 || bytes[3] === 0x06);
}

// The reason why a file is not a save of the game, or "" when it is one
function problem(name, bytes) {
	if (!SAVE_NAME.test(name)) return "not a save file of the game";
	if (bytes.length === 0) return "empty";
	if (bytes.length > MAX_FILE_BYTES) return "too large";
	if (/\.usa(\.old)?$/i.test(name) && !PACKAGE_TAG.every((value, index) => bytes[index] === value)) return "not an Unreal save package";
	return "";
}

// "Save3.usa", in the letter case that the engine uses, so that a file from a
// computer with a different case replaces the file of the same slot
function canonical(name) {
	const match = /^(save|gamesaveinfo)(\d+)(\.usa)?(\.old)?$/i.exec(name);
	const number = String(Number(match[2]));
	if (match[1].toLowerCase() === "save") return "Save" + number + ".usa" + (match[4] ? ".old" : "");
	return "GameSaveInfo" + number;
}

function stamp(date) {
	const two = (value) => String(value).padStart(2, "0");
	return date.getFullYear() + "-" + two(date.getMonth() + 1) + "-" + two(date.getDate()) + "-" + two(date.getHours()) + two(date.getMinutes());
}

// Returns { name, blob, files: [names] }, or null when the store holds no save.
export async function exportSaves(store, prefix = "saves") {
	const entries = await store.list(SAVES);
	if (!entries.length) return null;
	const { zipSync } = await loadZip();
	const files = {};
	const names = [];
	for (const entry of entries) {
		const data = await store.read(SAVES, entry.name);
		if (!data) continue;
		// Save packages have long runs of equal bytes. Level 6 makes them much smaller.
		files[entry.name] = [data, { level: 6, mtime: entry.lastModified || Date.now() }];
		names.push(entry.name);
	}
	if (!names.length) return null;
	const zipped = zipSync(files);
	return {
		name: prefix + "-" + stamp(new Date()) + ".zip",
		blob: new Blob([zipped], { type: "application/zip" }),
		files: names,
	};
}

// Reads a backup (a zip file from exportSaves, or one save file of the game)
// and puts its saves into the store. A save in the store with the same name is
// replaced. Returns { written: [names], skipped: [{ name, reason }] }.
export async function importSaves(store, file) {
	if (file.size > MAX_TOTAL_BYTES) throw new Error("This file is too large for a backup of saves.");
	const bytes = new Uint8Array(await file.arrayBuffer());
	const found = []; // [name, data]
	const skipped = [];

	if (isZip(bytes)) {
		const { unzipSync } = await loadZip();
		let total = 0;
		let count = 0;
		let entries;
		try {
			entries = unzipSync(bytes, {
				// The filter sees each entry before its data is unpacked
				filter(entry) {
					const base = entry.name.split(/[\\/]/).pop();
					if (!base || entry.name.endsWith("/") || entry.name.startsWith("__MACOSX/") || base.startsWith("._")) return false;
					if (!SAVE_NAME.test(base)) {
						skipped.push({ name: entry.name, reason: "not a save file of the game" });
						return false;
					}
					count++;
					total += entry.originalSize;
					if (count > MAX_FILES || entry.originalSize > MAX_FILE_BYTES || total > MAX_TOTAL_BYTES) {
						skipped.push({ name: entry.name, reason: "too large" });
						return false;
					}
					return true;
				},
			});
		} catch (error) {
			throw new Error("The zip file is damaged: " + (error && error.message ? error.message : error));
		}
		for (const [path, data] of Object.entries(entries)) found.push([path.split(/[\\/]/).pop(), data]);
	} else {
		found.push([file.name, bytes]);
	}

	const written = [];
	for (const [name, data] of found) {
		const reason = problem(name, data);
		if (reason) {
			skipped.push({ name, reason });
			continue;
		}
		const target = canonical(name);
		// A store can hold the same slot in a different letter case
		for (const entry of await store.list(SAVES)) {
			if (entry.name !== target && entry.name.toLowerCase() === target.toLowerCase()) await store.remove(SAVES, entry.name);
		}
		await store.write(SAVES, target, data);
		written.push(target);
	}
	if (!written.length && !skipped.length) throw new Error("The file holds no save of the game.");
	return { written, skipped };
}

// The save slots in the store: [{ slot, name, size, lastModified }], by slot number
export async function listSaves(store) {
	const out = [];
	for (const entry of await store.list(SAVES)) {
		const match = /^Save(\d+)\.usa$/i.exec(entry.name);
		if (match) out.push({ slot: Number(match[1]), name: entry.name, size: entry.size, lastModified: entry.lastModified });
	}
	return out.sort((a, b) => a.slot - b.slot);
}
