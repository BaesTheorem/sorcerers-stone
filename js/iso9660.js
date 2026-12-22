// Reader for ISO 9660 disc images, with the Joliet extension.
//
// It reads the directory tree from a Blob (a File from a file picker, or a file
// in the origin private file system) and gives the byte range of each file.
// It reads only the sectors that it needs, so a 600 MB image opens in milliseconds.
//
// Supported layouts:
//   2048 bytes for each sector (.iso)
//   2352 bytes for each sector, mode 1 or mode 2 form 1 (.bin, .img, .mdf)
//   2448 bytes for each sector: 2352 and 96 bytes of subchannel data (.img, .mdf)

const SECTOR_DATA = 2048;
const FLAG_DIRECTORY = 0x02;
const FLAG_MORE_EXTENTS = 0x80;

const LAYOUTS = [
	{ name: "2048", sectorSize: 2048, header: 0 },
	{ name: "2352 mode 1", sectorSize: 2352, header: 16 },
	{ name: "2352 mode 2", sectorSize: 2352, header: 24 },
	{ name: "2448 mode 1", sectorSize: 2448, header: 16 },
	{ name: "2448 mode 2", sectorSize: 2448, header: 24 },
];

export class IsoError extends Error {}

export class IsoImage {
	// Use IsoImage.open(blob)
	constructor(blob, layout) {
		this.blob = blob;
		this.layout = layout;
		this.volumeId = "";
		this.joliet = false;
		// Lower-case path ("system/hp.exe") to entry
		this.files = new Map();
		// Lower-case path to { path, children: [names] }
		this.directories = new Map();
	}

	static async open(blob) {
		let layout = null;
		for (const candidate of LAYOUTS) {
			const offset = 16 * candidate.sectorSize + candidate.header;
			if (blob.size < offset + SECTOR_DATA) continue;
			const head = new Uint8Array(await blob.slice(offset, offset + 6).arrayBuffer());
			if (head[1] === 0x43 && head[2] === 0x44 && head[3] === 0x30 && head[4] === 0x30 && head[5] === 0x31) {
				layout = candidate;
				break;
			}
		}
		if (!layout) throw new IsoError("This file is not an ISO 9660 disc image.");

		const image = new IsoImage(blob, layout);
		await image.#readVolume();
		return image;
	}

	// Byte offset of a logical block in the blob. A file's data is contiguous in the
	// 2048 layout. In the 2352 layouts each sector has a header and a trailer, so
	// read() copies sector by sector.
	#blockOffset(block) {
		return block * this.layout.sectorSize + this.layout.header;
	}

	async #readBlocks(block, byteLength) {
		if (this.layout.sectorSize === SECTOR_DATA) {
			const offset = this.#blockOffset(block);
			if (offset + byteLength > this.blob.size) throw new IsoError("The disc image is shorter than its directory says.");
			return new Uint8Array(await this.blob.slice(offset, offset + byteLength).arrayBuffer());
		}
		const sectors = Math.ceil(byteLength / SECTOR_DATA);
		const start = block * this.layout.sectorSize;
		const end = start + sectors * this.layout.sectorSize;
		if (end > this.blob.size + this.layout.sectorSize) throw new IsoError("The disc image is shorter than its directory says.");
		const raw = new Uint8Array(await this.blob.slice(start, end).arrayBuffer());
		const out = new Uint8Array(byteLength);
		for (let i = 0; i < sectors; i++) {
			const from = i * this.layout.sectorSize + this.layout.header;
			const count = Math.min(SECTOR_DATA, byteLength - i * SECTOR_DATA);
			out.set(raw.subarray(from, from + count), i * SECTOR_DATA);
		}
		return out;
	}

	async #readVolume() {
		let primary = null;
		let joliet = null;
		for (let sector = 16; sector < 16 + 64; sector++) {
			const d = await this.#readBlocks(sector, SECTOR_DATA);
			const type = d[0];
			if (type === 255) break;
			if (type === 1 && !primary) primary = d;
			if (type === 2 && !joliet) {
				// Escape sequences %/@, %/C and %/E mark UCS-2 names (Joliet levels 1 to 3)
				const e = d.subarray(88, 91);
				if (e[0] === 0x25 && e[1] === 0x2f && (e[2] === 0x40 || e[2] === 0x43 || e[2] === 0x45)) joliet = d;
			}
		}
		if (!primary) throw new IsoError("The disc image has no primary volume descriptor.");

		const descriptor = joliet || primary;
		this.joliet = !!joliet;
		// The label has 32 characters. Spaces fill the rest, or zero bytes on some images.
		this.volumeId = decodeAscii(primary.subarray(40, 72)).replace(/[\0\s]+$/, "").trim();

		const view = new DataView(descriptor.buffer, descriptor.byteOffset, descriptor.byteLength);
		const blockSize = view.getUint16(128, true);
		if (blockSize !== SECTOR_DATA) throw new IsoError("Unsupported block size " + blockSize + ".");

		const root = parseRecord(descriptor, 156, this.joliet);
		this.directories.set("", { path: "", children: [] });
		await this.#readDirectory(root, "", new Set());
	}

	async #readDirectory(record, path, seen) {
		if (seen.has(record.block)) return; // A broken image can point a folder at its parent
		seen.add(record.block);

		const data = await this.#readBlocks(record.block, record.size);
		const here = this.directories.get(path.toLowerCase());
		const subdirs = [];
		let pending = null; // First record of a file with more than one extent

		let pos = 0;
		while (pos < data.length) {
			const length = data[pos];
			if (length === 0) {
				// Records do not cross a sector. The rest of this sector is padding.
				pos = (Math.floor(pos / SECTOR_DATA) + 1) * SECTOR_DATA;
				continue;
			}
			const rec = parseRecord(data, pos, this.joliet);
			pos += length;
			if (rec.name === "\u0000" || rec.name === "\u0001") continue; // This folder and its parent

			const childPath = path ? path + "/" + rec.name : rec.name;
			if (rec.flags & FLAG_DIRECTORY) {
				if (!this.directories.has(childPath.toLowerCase())) {
					this.directories.set(childPath.toLowerCase(), { path: childPath, children: [] });
					here.children.push(rec.name);
					subdirs.push([rec, childPath]);
				}
				continue;
			}

			if (pending) {
				pending.extents.push({ block: rec.block, size: rec.size });
				pending.size += rec.size;
				if (!(rec.flags & FLAG_MORE_EXTENTS)) pending = null;
				continue;
			}

			const entry = { path: childPath, name: rec.name, size: rec.size, extents: [{ block: rec.block, size: rec.size }] };
			if (rec.flags & FLAG_MORE_EXTENTS) pending = entry;
			if (!this.files.has(childPath.toLowerCase())) {
				this.files.set(childPath.toLowerCase(), entry);
				here.children.push(rec.name);
			}
		}

		for (const [rec, childPath] of subdirs) await this.#readDirectory(rec, childPath, seen);
	}

	// The entry for a path, or undefined. The path has no leading slash and no case.
	find(path) {
		return this.files.get(normalize(path));
	}

	// All files below a folder ("" for the whole disc)
	list(folder = "") {
		const prefix = normalize(folder);
		const out = [];
		for (const [key, entry] of this.files) {
			if (!prefix || key.startsWith(prefix + "/")) out.push(entry);
		}
		return out;
	}

	// The data of one file as a Uint8Array
	async read(entry) {
		if (entry.extents.length === 1) return this.#readBlocks(entry.extents[0].block, entry.size);
		const out = new Uint8Array(entry.size);
		let at = 0;
		for (const extent of entry.extents) {
			out.set(await this.#readBlocks(extent.block, extent.size), at);
			at += extent.size;
		}
		return out;
	}
}

function normalize(path) {
	return path.replace(/\\/g, "/").replace(/^\/+|\/+$/g, "").toLowerCase();
}

function decodeAscii(bytes) {
	let s = "";
	for (const b of bytes) s += String.fromCharCode(b);
	return s;
}

function parseRecord(data, pos, joliet) {
	const view = new DataView(data.buffer, data.byteOffset + pos, data[pos]);
	const nameLength = view.getUint8(32);
	const nameBytes = data.subarray(pos + 33, pos + 33 + nameLength);
	let name;
	if (nameLength === 1 && (nameBytes[0] === 0 || nameBytes[0] === 1)) {
		name = String.fromCharCode(nameBytes[0]);
	} else if (joliet) {
		name = "";
		for (let i = 0; i + 1 < nameLength; i += 2) name += String.fromCharCode((nameBytes[i] << 8) | nameBytes[i + 1]);
	} else {
		name = decodeAscii(nameBytes);
	}
	// A file name ends with its version (";1"). A name with no extension can end with a dot.
	const version = name.lastIndexOf(";");
	if (version > 0) name = name.slice(0, version);
	if (!joliet && name.endsWith(".")) name = name.slice(0, -1);
	return {
		block: view.getUint32(2, true) + view.getUint8(1),
		size: view.getUint32(10, true),
		flags: view.getUint8(25),
		name,
	};
}
