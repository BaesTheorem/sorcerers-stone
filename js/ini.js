// Makes the two ini files of the game from the files on the disc.
//
// The retail installer wrote Default.ini and User.ini. The disc holds only their
// sources: System/0/Default.ini (English) and System/DefUser.ini. This module
// reads those two files from the visitor's disc image and applies the settings
// of this site (config/system.ini, config/keys-wasd.ini) on top. The site
// itself holds no ini file of the game.

// One byte for each character, in both directions. The files are Windows-1252
// text, and this mapping gives back the same bytes for the lines that the merge
// does not change.
export function bytesToText(bytes) {
	let out = "";
	for (let i = 0; i < bytes.length; i += 0x8000) out += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
	return out;
}

export function textToBytes(text) {
	const bytes = new Uint8Array(text.length);
	for (let i = 0; i < text.length; i++) bytes[i] = text.charCodeAt(i) & 0xff;
	return bytes;
}

const SECTION = /^\s*\[(.+?)\]\s*$/;

function keyOf(line) {
	const text = line.trim();
	if (text === "" || text.startsWith(";")) return null;
	const at = text.indexOf("=");
	return at > 0 ? text.slice(0, at).trim().toLowerCase() : null;
}

// Splits ini text into sections: [{ name, header, lines }]. The lines before
// the first section header are in a section with the name "".
function parse(text) {
	const sections = [{ name: "", header: null, lines: [] }];
	for (const line of text.split(/\r\n|\n|\r/)) {
		const match = SECTION.exec(line);
		if (match) sections.push({ name: match[1].trim(), header: line, lines: [] });
		else sections[sections.length - 1].lines.push(line);
	}
	return sections;
}

// Puts the settings of `changes` into `base` and returns the new text.
//
// A key of `changes` replaces all the lines of the same key in the same section
// (an ini array is a key that occurs more than one time). A key or a section
// that `base` does not have goes to the end of its section or of the file.
// A line "-Key" removes the key. Names compare without case.
export function mergeIni(base, changes) {
	const sections = parse(base);
	for (const change of parse(changes)) {
		const order = [];
		const values = new Map();
		for (const line of change.lines) {
			const text = line.trim();
			if (text.startsWith("-") && !text.includes("=")) {
				const key = text.slice(1).trim().toLowerCase();
				if (!values.has(key)) order.push(key);
				values.set(key, []);
				continue;
			}
			const key = keyOf(line);
			if (key === null) continue;
			if (!values.has(key)) {
				order.push(key);
				values.set(key, []);
			}
			values.get(key).push(text);
		}
		if (!order.length) continue;

		let target = sections.find((s) => s.header !== null && s.name.toLowerCase() === change.name.toLowerCase());
		if (!target) {
			if (change.header === null) continue;
			target = { name: change.name, header: "[" + change.name + "]", lines: [] };
			// One empty line between the last section and the new one
			const last = sections[sections.length - 1];
			if (last.lines.length && last.lines[last.lines.length - 1].trim() !== "") last.lines.push("");
			sections.push(target);
		}

		for (const key of order) {
			const lines = values.get(key);
			const first = target.lines.findIndex((line) => keyOf(line) === key);
			if (first < 0) {
				// At the end of the section, before its empty lines
				let end = target.lines.length;
				while (end > 0 && target.lines[end - 1].trim() === "") end--;
				target.lines.splice(end, 0, ...lines);
			} else {
				const kept = target.lines.filter((line, index) => index < first || keyOf(line) !== key);
				kept.splice(first, 0, ...lines);
				target.lines = kept;
			}
		}
	}

	const out = [];
	for (const section of sections) {
		if (section.header !== null) out.push(section.header);
		out.push(...section.lines);
	}
	return out.join("\r\n");
}

// Reads one value. Returns null if the section or the key is not there.
export function iniValue(text, sectionName, keyName) {
	const section = parse(text).find((s) => s.name.toLowerCase() === sectionName.toLowerCase());
	if (!section) return null;
	const key = keyName.toLowerCase();
	const line = section.lines.find((l) => keyOf(l) === key);
	return line === undefined ? null : line.slice(line.indexOf("=") + 1).trim();
}

async function fetchText(url) {
	const response = await fetch(url);
	if (!response.ok) throw new Error("Could not load " + url + " (" + response.status + ")");
	return response.text();
}

const CONFIG = new URL("../config/", import.meta.url);

// The system ini: Default.ini of the disc with the settings of this site.
// Returns bytes.
export async function makeSystemIni(disc, language = "0") {
	const data = await disc.read("System/" + language + "/Default.ini");
	if (!data) throw new Error("The disc image has no System/" + language + "/Default.ini.");
	const changes = await fetchText(new URL("system.ini", CONFIG));
	return textToBytes(mergeIni(bytesToText(data), changes));
}

// The user ini (key bindings): DefUser.ini of the disc. With keys = "wasd", the
// W, A, S and D keys also move the player. Returns bytes.
export async function makeUserIni(disc, keys = "wasd") {
	const data = await disc.read("System/DefUser.ini");
	if (!data) throw new Error("The disc image has no System/DefUser.ini.");
	let text = bytesToText(data);
	if (keys === "wasd") text = mergeIni(text, await fetchText(new URL("keys-wasd.ini", CONFIG)));
	return textToBytes(text);
}
