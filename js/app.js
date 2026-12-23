// The logic of the page, with no layout of its own.
//
// A page makes one App, calls init(), reads app.state and calls the methods.
// The App sends a "change" event after each change of the state. js/ui.js
// connects the elements of a page to it.
//
// The phases of the state:
//   loading      the page starts
//   unsupported  the browser lacks a feature (state.missing)
//   idle         no disc image
//   checking     the page reads a file that the person picked
//   ready        a disc image is there, the game can start
//   copying      the page copies the disc image to this device (state.copy)
//   starting     the engine loads
//   running      the game runs
//   stopped      the game ended (state.exitCode)
//   error        the engine stopped with an error (state.error)

import { BUILD } from "./build.js";
import { Disc, DiscError } from "./disc.js";
import { startEngine, missingFeatures, SAVES, SETTINGS } from "./engine.js";
import { makeSystemIni, makeUserIni } from "./ini.js";
import { IsoError } from "./iso9660.js";
import { Store, STORAGE_ID } from "./store.js";

// The releases of the game that ran in the tests, by the volume label of the disc
export const TESTED_RELEASES = ["HARRY_POTTER_US_3010"];

// Increase this number when a new version of config/system.ini must replace the
// game options that a visitor has from an earlier version. The saves stay.
const CONFIG_VERSION = 2;

const DEFAULT_SETTINGS = { graphics: "auto", keys: "wasd", keepDisc: true, showFps: false };
const CHOICES = { graphics: ["auto", "fast", "best"], keys: ["wasd", "retail"] };
const LOG_LINES = 4000;

// The browser's small key and value store, for the settings of the page.
// A browser can refuse it (a private window, a setting). Then the settings
// last for this visit only.
const memory = {
	get(key) {
		try {
			return JSON.parse(localStorage.getItem(STORAGE_ID + "." + key));
		} catch {
			return null;
		}
	},
	set(key, value) {
		try {
			localStorage.setItem(STORAGE_ID + "." + key, JSON.stringify(value));
		} catch {
			// No storage: the value lasts for this visit
		}
	},
};

// How sharp the picture is, and the mode that makes edges smooth.
//   auto  the density of the display, to a maximum of 2. A dense display needs
//         no smooth edges, and without them it has more frames for each second.
//   fast  one canvas pixel for each CSS pixel, no smooth edges
//   best  the density of the display, to a maximum of 2, with smooth edges
export function graphicsFor(setting, density = window.devicePixelRatio || 1) {
	if (setting === "fast") return { pixelRatio: 1, antialias: "Off" };
	if (setting === "best") return { pixelRatio: 2, antialias: "MSAA4x" };
	return { pixelRatio: 2, antialias: Math.min(density, 2) >= 1.5 ? "Off" : "MSAA4x" };
}

// Why the page cannot read a file, in words for the person who picked it
async function describeBadFile(file, error) {
	const name = file.name.toLowerCase();
	let head = new Uint8Array(0);
	try {
		head = new Uint8Array(await file.slice(0, 8).arrayBuffer());
	} catch {
		return "The browser could not read this file.";
	}
	const starts = (...bytes) => bytes.every((value, index) => head[index] === value);
	if (starts(0x50, 0x4b, 0x03, 0x04) || starts(0x37, 0x7a, 0xbc, 0xaf) || starts(0x52, 0x61, 0x72, 0x21) || starts(0x1f, 0x8b)) {
		return "This file is a compressed archive. Unpack it, then pick the disc image that is inside.";
	}
	if (file.size < 1024 * 1024 && /\.(cue|ccd|mds|sub|toc)$/.test(name)) {
		return "This file is the index of a disc image. Pick the large file that is next to it (.bin, .img or .mdf).";
	}
	if (error instanceof DiscError) return error.message;
	if (error instanceof IsoError) return error.message + " The page reads .iso files, and .bin, .img and .mdf files with one data track.";
	return "The page could not read this file: " + (error && error.message ? error.message : error);
}

function download(name, blob) {
	const url = URL.createObjectURL(blob);
	const link = document.createElement("a");
	link.href = url;
	link.download = name;
	link.hidden = true;
	document.body.append(link);
	link.click();
	link.remove();
	setTimeout(() => URL.revokeObjectURL(url), 60000);
}

export class App extends EventTarget {
	#disc = null; // The Disc that the game starts from
	#copyStop = null; // AbortController of the copy
	#installEvent = null;
	#timer = 0;
	#ticks = 0;
	#wakeLock = null;
	#log = [];
	#changeQueued = false;

	// canvas         the canvas of the game (its id must be "canvas")
	// stage          the element that goes fullscreen (default: the canvas)
	// engineOptions  more options for startEngine (js/engine.js), for tests
	constructor({ canvas, stage = null, engineOptions = {} }) {
		super();
		this.canvas = canvas;
		this.stage = stage || canvas;
		this.engineOptions = engineOptions;
		this.store = null;
		this.engine = null;
		this.state = {
			phase: "loading",
			build: BUILD,
			missing: [],
			// False when the browser gives the page no place for files. Then the saves
			// last only until the page closes.
			canKeep: false,
			// { name, size, label, tested, stored }
			disc: null,
			// Why the page refused the last file
			discProblem: "",
			// { done, total } in bytes
			copy: null,
			settings: { ...DEFAULT_SETTINGS },
			// The save slots: [{ slot, name, size, lastModified }]
			saves: [],
			// { usage, quota } in bytes, for all the sites of this web address. It is
			// an estimate of the browser, and null when the browser gives none
			storage: null,
			// The step of the start, and the data that the game read from the disc
			status: "",
			filesLoaded: 0,
			bytesLoaded: 0,
			fps: 0,
			// The game drew its first frame
			drawing: false,
			// The game wants the mouse and does not have it. A click on the game gives it.
			mouseFree: false,
			fullscreen: false,
			gamepad: "",
			exitCode: null,
			// { title, detail }
			error: null,
			// The result of the last action: { kind: "info" | "warning" | "error", text }
			notice: null,
			// The site is in the browser's store and opens without a network
			offline: false,
			// A new version of the site waits. applyUpdate() starts it.
			update: false,
			// The browser can install the site as an app. install() asks the person.
			installable: false,
		};
	}

	#set(patch) {
		Object.assign(this.state, patch);
		// One event for all the changes of one step
		if (this.#changeQueued) return;
		this.#changeQueued = true;
		queueMicrotask(() => {
			this.#changeQueued = false;
			this.dispatchEvent(new Event("change"));
		});
	}

	#notice(kind, text) {
		this.#set({ notice: { kind, text } });
	}

	clearNotice() {
		this.#set({ notice: null, discProblem: "" });
	}

	get running() {
		return this.state.phase === "starting" || this.state.phase === "running";
	}

	async init() {
		const missing = missingFeatures();
		if (missing.length) {
			this.#set({ phase: "unsupported", missing });
			return;
		}
		const saved = memory.get("settings") || {};
		const settings = { ...DEFAULT_SETTINGS };
		for (const key of Object.keys(DEFAULT_SETTINGS)) {
			if (typeof saved[key] !== typeof DEFAULT_SETTINGS[key]) continue;
			if (CHOICES[key] && !CHOICES[key].includes(saved[key])) continue;
			settings[key] = saved[key];
		}
		this.store = await Store.open();
		this.#set({ settings, canKeep: this.store.persistent });

		// A disc image from an earlier visit
		let phase = "idle";
		try {
			const kept = await this.store.disc();
			if (kept) {
				this.#disc = await Disc.open(kept.file);
				this.#set({ disc: this.#describe(kept.info.name || "disc image", kept.file.size, true) });
				phase = "ready";
			}
		} catch {
			// The copy is damaged. The person picks the file again.
			await this.store.removeDisc().catch(() => {});
		}
		this.#set({ phase });
		await this.refreshStorage();

		this.#watchPage();
		this.#registerWorker();
	}

	#describe(name, size, stored) {
		const label = this.#disc.iso.volumeId;
		return { name, size, label, tested: TESTED_RELEASES.includes(label), stored };
	}

	// --- The disc image ---

	// Takes a file from a file picker or from a drop. Returns true when the file
	// is a disc image of the game.
	async chooseDisc(file) {
		if (!file || this.running || this.state.phase === "copying" || this.state.phase === "checking") return false;
		const before = this.state.phase;
		this.#set({ phase: "checking", discProblem: "", notice: null });
		let disc;
		try {
			disc = await Disc.open(file);
		} catch (error) {
			this.#set({ phase: before, discProblem: await describeBadFile(file, error) });
			return false;
		}
		const hadCopy = !!(this.state.disc && this.state.disc.stored);
		this.#disc = disc;
		this.#set({ phase: "ready", disc: this.#describe(file.name, file.size, false) });
		if (this.state.settings.keepDisc && this.store.persistent) await this.#keep(file);
		else if (hadCopy) {
			// The copy of the earlier disc image is not the game that the person now plays
			await this.store.removeDisc().catch(() => {});
			await this.refreshStorage();
		}
		return true;
	}

	async #keep(file) {
		const stop = new AbortController();
		this.#copyStop = stop;
		this.#set({ phase: "copying", copy: { done: 0, total: file.size } });
		let last = 0;
		try {
			// Firefox asks the person before it answers, and the answer can come late
			// or not at all. The copy does not wait for it.
			this.store.keep();
			const info = { label: this.state.disc.label };
			const kept = await this.store.storeDisc(file, info, (done, total) => {
				const now = performance.now();
				if (now - last < 100 && done < total) return;
				last = now;
				this.#set({ copy: { done, total } });
			}, stop.signal);
			// The game reads the copy, so the file that the person picked can move or go away
			this.#disc = await Disc.open(kept.file);
			this.#set({ disc: { ...this.state.disc, stored: true } });
		} catch (error) {
			const size = Math.round(file.size / 1e6) + " MB";
			if (error && error.name === "AbortError") {
				this.#notice("info", "The copy stopped. The game reads the file that you picked, and you must pick it again at your next visit.");
			} else if (error && error.name === "QuotaExceededError") {
				this.#notice("warning", "The browser gives this page less space than the disc image needs (" + size + "). The game reads the file that you picked, and you must pick it again at your next visit.");
			} else {
				this.#notice("warning", "The page could not keep a copy of the disc image (" + (error && error.message ? error.message : error) + "). The game reads the file that you picked.");
			}
		}
		this.#copyStop = null;
		this.#set({ phase: "ready", copy: null });
		await this.refreshStorage();
	}

	cancelCopy() {
		if (this.#copyStop) this.#copyStop.abort();
	}

	// Removes the disc image from this device. The saves stay.
	async forgetDisc() {
		if (this.running || this.state.phase === "copying") return;
		await this.store.removeDisc().catch(() => {});
		this.#disc = null;
		this.#set({ phase: "idle", disc: null, discProblem: "", notice: null });
		await this.refreshStorage();
	}

	// --- The settings of the page ---

	setSetting(name, value) {
		if (!(name in DEFAULT_SETTINGS) || typeof value !== typeof DEFAULT_SETTINGS[name]) return;
		if (CHOICES[name] && !CHOICES[name].includes(value)) return;
		const settings = { ...this.state.settings, [name]: value };
		memory.set("settings", settings);
		this.#set({ settings });
		// The picture gets sharper or less sharp at once. Smooth edges change at the next start.
		if (name === "graphics" && this.engine) this.engine.setPixelRatio(graphicsFor(value).pixelRatio);
	}

	// --- The game ---

	async start() {
		if (!this.#disc || this.engine || this.state.phase !== "ready") return;
		this.#log = [];
		this.#set({ phase: "starting", status: "Reading the disc image", notice: null, error: null, filesLoaded: 0, bytesLoaded: 0 });
		const disc = this.#disc;
		const settings = this.state.settings;
		try {
			await this.#prepareSettings();
			const systemIni = await makeSystemIni(disc);
			const userIni = await makeUserIni(disc, settings.keys);
			if (this.store.persistent) this.store.keep();
			const graphics = graphicsFor(settings.graphics);
			this.engine = await startEngine({
				...this.engineOptions,
				canvas: this.canvas,
				disc,
				systemIni,
				userIni,
				store: this.store,
				pixelRatio: graphics.pixelRatio,
				antialias: graphics.antialias,
				onLog: (line) => {
					this.#log.push(line);
					if (this.#log.length > LOG_LINES) this.#log.splice(0, LOG_LINES / 4);
				},
				onError: (text) => this.#fail("The engine stopped with an error", text),
				onFileLoad: () => {
					this.state.filesLoaded++;
					this.state.bytesLoaded = disc.bytesLoaded;
				},
				onStatus: (status) => this.#set({ status }),
				onStored: (event) => {
					if (event.kind === SAVES) this.refreshStorage();
				},
				onStoreError: (error, name) => {
					const full = error && error.name === "QuotaExceededError";
					this.#notice("error", "The page could not store " + name + (full ? ": the browser gives this page no more space. Remove the copy of the disc image, or make space on the disk." : ": " + (error && error.message ? error.message : error)));
				},
			});
		} catch (error) {
			this.#fail("The game did not start", String(error && error.stack ? error.stack : error));
			return;
		}
		if (this.state.phase !== "starting") return; // The engine reported an error at its start
		this.#set({ phase: "running", status: "", drawing: false });
		this.#ticks = 0;
		this.#timer = setInterval(() => this.#tick(), 250);
		this.#holdScreen();
		this.engine.done.then((code) => this.#stopped(code));
	}

	// Removes the settings files of the game that are too old to use
	async #prepareSettings() {
		const [gameOptions, keyBindings] = ["SE-HP.ini", "SE-User.ini"];
		const version = memory.get("configVersion");
		if (version !== CONFIG_VERSION) {
			// A number is from an earlier version of the page. The file is in the store
			// after the game stopped one time, or after a change on its options page.
			if (typeof version === "number" && await this.store.read(SETTINGS, gameOptions)) {
				await this.store.remove(SETTINGS, gameOptions);
				this.#notice("info", "This version of the page has new defaults for the game options. The options that you set in the game are back at their defaults. The saves did not change.");
			}
			memory.set("configVersion", CONFIG_VERSION);
		}
		// The engine keeps the key bindings in a file of its own after the first run.
		// That file is from one key layout. A different layout needs a new file.
		const keys = this.state.settings.keys;
		const applied = memory.get("keysApplied");
		if (applied !== keys) {
			if (applied) await this.store.remove(SETTINGS, keyBindings);
			memory.set("keysApplied", keys);
		}
	}

	#tick() {
		if (!this.engine || this.engine.exited) return;
		const patch = { drawing: this.engine.Module.frameCount > 0, mouseFree: this.engine.wantsPointer() };
		// The frame rate comes from one second of frames
		if (++this.#ticks % 4 === 0) patch.fps = Math.round(this.engine.fps());
		this.#set(patch);
	}

	#fail(title, detail) {
		clearInterval(this.#timer);
		this.#releaseScreen();
		// The first error is the cause. Later errors are its results.
		if (this.state.phase === "error") return;
		this.#set({ phase: "error", error: { title, detail }, status: "" });
	}

	async #stopped(code) {
		clearInterval(this.#timer);
		this.#releaseScreen();
		if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
		await this.refreshStorage();
		if (this.state.phase === "error") return;
		if (code === 0) this.#set({ phase: "stopped", exitCode: code });
		else this.#fail("The engine stopped", "Exit code " + code + ". The log has the details.");
	}

	// The engine can start one time for each load of the page
	restart() {
		location.reload();
	}

	// --- Fullscreen ---

	async toggleFullscreen() {
		try {
			if (document.fullscreenElement) await document.exitFullscreen();
			else await this.stage.requestFullscreen({ navigationUI: "hide" });
		} catch {
			// The browser refused (no click, or a setting)
		}
	}

	#fullscreenChanged() {
		const on = !!document.fullscreenElement;
		this.#set({ fullscreen: on });
		// In fullscreen, a browser with this feature gives the Esc key to the game,
		// which opens its menu. The person holds Esc to leave fullscreen.
		const keyboard = navigator.keyboard;
		if (keyboard && keyboard.lock) {
			if (on) keyboard.lock(["Escape"]).catch(() => {});
			else keyboard.unlock();
		}
		if (on) this.canvas.focus({ preventScroll: true });
	}

	// The display stays on while the game runs. A gamepad does not keep it on.
	async #holdScreen() {
		try {
			if (navigator.wakeLock && !document.hidden) this.#wakeLock = await navigator.wakeLock.request("screen");
		} catch {
			// The browser refused (battery saver)
		}
	}

	#releaseScreen() {
		if (this.#wakeLock) this.#wakeLock.release().catch(() => {});
		this.#wakeLock = null;
	}

	#watchPage() {
		document.addEventListener("fullscreenchange", () => this.#fullscreenChanged());
		document.addEventListener("visibilitychange", () => {
			// The browser drops the lock when the tab hides
			if (!document.hidden && this.state.phase === "running") this.#holdScreen();
		});
		// A close of the tab in the middle of a game (Ctrl+W is one key from a move
		// key) asks first
		window.addEventListener("beforeunload", (event) => {
			if (this.state.phase === "running") event.preventDefault();
		});
		window.addEventListener("gamepadconnected", (event) => this.#set({ gamepad: event.gamepad.id }));
		window.addEventListener("gamepaddisconnected", () => {
			const pads = (navigator.getGamepads ? [...navigator.getGamepads()] : []).filter(Boolean);
			this.#set({ gamepad: pads.length ? pads[0].id : "" });
		});
		window.addEventListener("beforeinstallprompt", (event) => {
			event.preventDefault();
			this.#installEvent = event;
			this.#set({ installable: true });
		});
		window.addEventListener("appinstalled", () => {
			this.#installEvent = null;
			this.#set({ installable: false });
		});
	}

	// --- Saves and storage ---

	// Reads the list of the saves and the storage in use. It does not fail: the
	// page calls it from many places, and an old list is better than an error.
	async refreshStorage() {
		if (!this.store) return;
		try {
			const { listSaves } = await import("./saves.js");
			const [saves, storage] = await Promise.all([listSaves(this.store), this.store.estimate()]);
			// The WebKit test build gave 69 GB in use with a limit of 20 GB, after a copy
			// of 552 MB. The page shows no figure that is more than the limit.
			const usage = storage ? storage.usage || 0 : 0;
			const quota = storage ? storage.quota || 0 : 0;
			this.#set({ saves, storage: quota > 0 && usage <= quota ? { usage, quota } : null });
		} catch (error) {
			console.warn("Could not read the store:", error);
		}
	}

	// Gives the person a zip file with all the saves
	async exportSaves() {
		try {
			if (this.engine) await this.engine.flush();
			const { exportSaves } = await import("./saves.js");
			const result = await exportSaves(this.store);
			if (!result) {
				this.#notice("info", "There are no saves to put in a backup.");
				return null;
			}
			download(result.name, result.blob);
			this.#notice("info", "The backup " + result.name + " holds " + result.files.length + " files.");
			return result;
		} catch (error) {
			this.#notice("error", "The backup did not work: " + (error && error.message ? error.message : error));
			return null;
		}
	}

	// Reads a backup file. Not while the game runs: the game has its saves in memory.
	async importSaves(file) {
		if (!file) return null;
		if (this.running) {
			this.#notice("warning", "Stop the game before you read a backup.");
			return null;
		}
		try {
			const { importSaves } = await import("./saves.js");
			const result = await importSaves(this.store, file);
			await this.refreshStorage();
			const slots = result.written.filter((name) => /\.usa$/i.test(name)).length;
			if (!result.written.length) this.#notice("warning", "The file holds no save of the game.");
			else this.#notice("info", "The page read " + slots + (slots === 1 ? " save" : " saves") + " from " + file.name + "." + (result.skipped.length ? " It did not use " + result.skipped.length + " other files." : ""));
			return result;
		} catch (error) {
			this.#notice("error", error && error.message ? error.message : String(error));
			return null;
		}
	}

	async deleteSaves() {
		if (this.running) return;
		await this.store.clear(SAVES);
		await this.refreshStorage();
		this.#notice("info", "The saves are removed from this device.");
	}

	// The key bindings go back to the layout of the settings
	async resetControls() {
		if (this.running) return;
		await this.store.remove(SETTINGS, "SE-User.ini");
		this.#notice("info", "The key bindings are back at their defaults.");
	}

	// The options that the person set in the menu of the game go back to their defaults
	async resetGameOptions() {
		if (this.running) return;
		await this.store.remove(SETTINGS, "SE-HP.ini");
		this.#notice("info", "The game options are back at their defaults.");
	}

	// --- The log, for a report of a problem ---

	logText() {
		const state = this.state;
		// Not the canvas of the game: a context from here has the wrong options for the engine
		const gl = document.createElement("canvas").getContext("webgl2");
		// Firefox gives the name of the graphics processor as RENDERER and warns about
		// the extension. Chrome gives a fixed text as RENDERER and the name through
		// the extension.
		let renderer = gl ? String(gl.getParameter(gl.RENDERER) || "") : "";
		if (gl && (!renderer || renderer === "WebKit WebGL" || renderer === "Mozilla")) {
			const info = gl.getExtension("WEBGL_debug_renderer_info");
			if (info) renderer = String(gl.getParameter(info.UNMASKED_RENDERER_WEBGL) || "");
		}
		if (!renderer) renderer = "unknown";
		const lose = gl && gl.getExtension("WEBGL_lose_context");
		if (lose) lose.loseContext();
		const head = [
			"build: " + state.build,
			"browser: " + navigator.userAgent,
			"graphics: " + renderer,
			"display density: " + (window.devicePixelRatio || 1),
			"disc label: " + (state.disc ? state.disc.label + (state.disc.tested ? "" : " (not a tested release)") : "none"),
			"settings: " + JSON.stringify(state.settings),
			"phase: " + state.phase + (state.error ? "\nerror: " + state.error.title + "\n" + state.error.detail : ""),
			"",
		];
		return head.concat(this.#log).join("\n");
	}

	async copyLog() {
		try {
			await navigator.clipboard.writeText(this.logText());
			this.#notice("info", "The log is on the clipboard.");
		} catch {
			this.saveLog();
		}
	}

	saveLog() {
		download("engine-log.txt", new Blob([this.logText()], { type: "text/plain" }));
	}

	// --- The site as an app, and its updates ---

	async install() {
		const event = this.#installEvent;
		if (!event) return;
		this.#installEvent = null;
		this.#set({ installable: false });
		await event.prompt();
	}

	async #registerWorker() {
		if (BUILD === "dev" || !("serviceWorker" in navigator)) return;
		try {
			const registration = await navigator.serviceWorker.register(new URL("../sw.js", import.meta.url));
			const check = () => {
				// A worker that waits is a new version only when an older one runs this page
				if (registration.waiting && navigator.serviceWorker.controller) this.#set({ update: true });
			};
			registration.addEventListener("updatefound", () => {
				const worker = registration.installing;
				if (worker) worker.addEventListener("statechange", check);
			});
			check();
			navigator.serviceWorker.ready.then((ready) => this.#checkCache(ready.active));
		} catch (error) {
			console.warn("No service worker:", error);
		}
	}

	// The page opens without a network only while the cache of the worker has
	// each file of the build. A different site of the same web address can
	// remove that cache, so the page asks at each visit. The worker then gets
	// the files that are gone, and answers when the cache is complete.
	#checkCache(worker) {
		if (!worker) return;
		const channel = new MessageChannel();
		channel.port1.onmessage = (event) => this.#set({ offline: event.data === true });
		worker.postMessage("check", [channel.port2]);
	}

	// Starts the new version of the site. Not while the game runs.
	async applyUpdate() {
		if (this.running || !("serviceWorker" in navigator)) return;
		const registration = await navigator.serviceWorker.getRegistration();
		if (!registration || !registration.waiting) return;
		navigator.serviceWorker.addEventListener("controllerchange", () => location.reload(), { once: true });
		registration.waiting.postMessage("activate");
	}
}
