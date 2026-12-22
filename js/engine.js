// Starts the engine (WebAssembly) on a canvas, with a disc image as the game folder.

import { Disc, GAME_ROOT } from "./disc.js";

export const SAVE_DIR = GAME_ROOT + "/Save";
const SYSTEM_DIR = GAME_ROOT + "/System";
const HOME_DIR = "/home/web_user";
// The engine writes these two files into the System folder of the game:
// the options of the game, and the key bindings
export const SETTINGS_FILES = ["SE-HP.ini", "SE-User.ini"];
// The folders of the store (js/store.js)
export const SAVES = "saves";
export const SETTINGS = "settings";

// What the browser must have. Returns a list of the missing features.
export function missingFeatures() {
	const missing = [];
	if (typeof WebAssembly !== "object") missing.push("WebAssembly");
	else if (typeof WebAssembly.Suspending !== "function") missing.push("WebAssembly JSPI");
	const canvas = document.createElement("canvas");
	if (!canvas.getContext("webgl2")) missing.push("WebGL 2");
	return missing;
}

// The largest side of a drawing buffer that this browser can make, in pixels
let maxBufferSide = 0;
function maxDrawingBufferSide() {
	if (maxBufferSide) return maxBufferSide;
	maxBufferSide = 4096;
	const gl = document.createElement("canvas").getContext("webgl2");
	if (gl) {
		const dims = gl.getParameter(gl.MAX_VIEWPORT_DIMS);
		maxBufferSide = Math.min(gl.getParameter(gl.MAX_RENDERBUFFER_SIZE), gl.getParameter(gl.MAX_TEXTURE_SIZE), dims[0], dims[1]);
		const lose = gl.getExtension("WEBGL_lose_context");
		if (lose) lose.loseContext();
	}
	return maxBufferSide;
}

// How many canvas pixels each CSS pixel gets. maxRatio 1 gives the least work for
// the graphics processor. A larger value gives sharp frames on a dense display.
function canvasPixelRatio(canvas, maxRatio) {
	let ratio = Math.min(window.devicePixelRatio || 1, maxRatio);
	const side = Math.max(canvas.clientWidth, canvas.clientHeight, 1);
	ratio = Math.min(ratio, maxDrawingBufferSide() / side);
	return Math.max(ratio, 0.25);
}

// The mouse and the keyboard of the canvas.
//
// The engine sets Module.pointerLockWanted while the game turns the camera with
// the mouse. A browser locks the pointer only in answer to an action of the
// person, and the Esc key always releases it. The game gets no Esc key event
// for that release. So this code asks for the lock at each click that needs it,
// and gives the game an Esc key when the browser took the pointer back. The
// game then opens its menu, where the pointer must be free.
function attachInput(Module, canvas) {
	const controller = new AbortController();
	const signal = controller.signal;
	let lastEscape = -1e9;
	let hadLock = false;

	const key = (type) => canvas.dispatchEvent(new KeyboardEvent(type, { key: "Escape", code: "Escape", bubbles: true, cancelable: true }));

	// The engine's own library also asks for the lock, and it does not read the
	// answer. A browser refuses a request that comes with no action of the person.
	// Chromium also refuses one in the 1.25 s after the person released the lock
	// with Esc. Such a refusal is not an error of the page.
	const browserRequest = canvas.requestPointerLock;
	canvas.requestPointerLock = function (...parameters) {
		try {
			const request = browserRequest.apply(this, parameters);
			if (request && request.catch) request.catch(() => {});
			return request;
		} catch {
			// An old browser reports the refusal with an exception
			return undefined;
		}
	};
	signal.addEventListener("abort", () => {
		delete canvas.requestPointerLock;
	});

	canvas.addEventListener("mousedown", () => {
		if (document.activeElement !== canvas) canvas.focus({ preventScroll: true });
		if (Module.pointerLockWanted && document.pointerLockElement !== canvas) canvas.requestPointerLock();
	}, { signal });

	canvas.addEventListener("keydown", (event) => {
		if (event.code === "Escape" && event.isTrusted) lastEscape = performance.now();
	}, { signal, capture: true });

	document.addEventListener("pointerlockchange", () => {
		const locked = document.pointerLockElement === canvas;
		if (hadLock && !locked && Module.pointerLockWanted) {
			// Some browsers also give the Esc key to the page. Then the game has it already.
			setTimeout(() => {
				if (!Module.pointerLockWanted || performance.now() - lastEscape < 400) return;
				key("keydown");
				setTimeout(() => key("keyup"), 60);
			}, 60);
		}
		hadLock = locked;
	}, { signal });

	// The right mouse button is a game control
	canvas.addEventListener("contextmenu", (event) => event.preventDefault(), { signal });

	return () => controller.abort();
}

// options:
//   canvas        the canvas element (its id must be "canvas")
//   disc          a Disc
//   systemIni     Default.ini and HP.ini, text or bytes (the page makes it from the disc, js/ini.js)
//   userIni       User.ini with the key bindings, text or bytes. Without it the engine
//                 reads DefUser.ini of the disc.
//   pixelRatio    largest number of canvas pixels for each CSS pixel (default 2)
//   antialias     "Off", "MSAA2x" or "MSAA4x" (default), the multisample mode of the scene
//   args          more engine arguments (for tests)
//   mkdirs        folders to make in the virtual file system (for tests)
//   env           more environment variables (for tests)
//   store         a Store (js/store.js) that keeps the saves and the settings.
//                 Without it they stay in memory for this run only (tests).
//   framePacing   "raf" (default) or "timeout" (tests in a tab that is not visible)
//   engineUrl     URL of SurrealEngine.js
//   onLog(line), onError(text), onFileLoad(entry), onStatus(text)
//   onStored({ kind, name, op })   a save or a settings file went into the store
//   onStoreError(error, name)      the store did not take a file
export async function startEngine(options) {
	const {
		canvas, disc, systemIni, userIni = null, args = [], env = {}, mkdirs = [], store = null,
		framePacing = "raf", engineUrl = new URL("../engine/SurrealEngine.js", import.meta.url).href,
		onLog = () => {}, onError = () => {}, onFileLoad = null, onStatus = () => {},
		onStored = () => {}, onStoreError = (error, name) => console.error("Could not store " + name + ":", error),
	} = options;
	let maxPixelRatio = Number(options.pixelRatio) > 0 ? Number(options.pixelRatio) : 2;
	const antialias = ["Off", "MSAA2x", "MSAA4x"].includes(options.antialias) ? options.antialias : "MSAA4x";

	if (canvas.id !== "canvas") throw new Error("The canvas element must have the id \"canvas\".");

	onStatus("Loading the engine");
	const { default: createModule } = await import(engineUrl);

	const Module = await createModule({
		canvas,
		framePacing,
		// The C library copies the environment when the runtime starts, which is
		// before createModule returns. A value that is set later has no effect.
		preRun: [(module) => Object.assign(module.ENV, { HOME: HOME_DIR }, env)],
		canvasPixelRatio: canvasPixelRatio(canvas, maxPixelRatio),
		pointerLockWanted: false,
		frameCount: 0,
		print: (text) => onLog(text),
		printErr: (text) => onLog(text),
		locateFile: (file) => new URL(file, engineUrl).href,
		ensureRemoteFile: (path) => disc.ensure(path),
		callbacks: {
			onFileWrite: (event) => fileChanged(event),
			onFatalError: (text) => onError(text),
		},
	});
	const FS = Module.FS;
	const exists = (path) => {
		try {
			FS.stat(path);
			return true;
		} catch {
			return false;
		}
	};

	// Saves and settings go to the store. The engine reports each file that it
	// wrote, moved or removed (Module.callbacks.onFileWrite). Each report copies
	// that one file. The copies run one after the other, in the order of the reports.
	let storeChain = Promise.resolve();
	function toStore(kind, name, op, path) {
		if (!store) return;
		// Read the data now: the engine can write the file again before the copy starts
		let data = null;
		if (op !== "delete") {
			try {
				data = FS.readFile(path);
			} catch {
				return; // The engine removed the file again
			}
		}
		storeChain = storeChain
			.then(() => (data ? store.write(kind, name, data) : store.remove(kind, name)))
			.then(() => onStored({ kind, name, op }), (error) => onStoreError(error, name));
	}

	function fileChanged(event) {
		const path = event.path.replace(/\\/g, "/");
		const slash = path.lastIndexOf("/");
		const folder = path.slice(0, slash).toLowerCase();
		const name = path.slice(slash + 1);
		if (folder === SYSTEM_DIR.toLowerCase()) {
			const settings = SETTINGS_FILES.find((f) => f.toLowerCase() === name.toLowerCase());
			if (settings) toStore(SETTINGS, settings, event.op, path);
		} else if (folder === SAVE_DIR.toLowerCase()) {
			toStore(SAVES, name, event.op, path);
		}
	}

	onStatus("Reading the disc image");
	disc.onLoad = onFileLoad;
	disc.mount(FS);
	FS.mkdirTree(SAVE_DIR);
	for (const folder of mkdirs) FS.mkdirTree(folder);

	// The disc holds no Default.ini in the System folder. The installer made it.
	FS.writeFile(GAME_ROOT + "/System/Default.ini", systemIni);
	FS.writeFile(GAME_ROOT + "/System/HP.ini", systemIni);
	if (userIni) FS.writeFile(GAME_ROOT + "/System/User.ini", userIni);

	if (store) {
		// Options and key bindings from an earlier session. The engine reads them
		// in place of the files above.
		for (const name of SETTINGS_FILES) {
			const data = await store.read(SETTINGS, name);
			if (data) FS.writeFile(SYSTEM_DIR + "/" + name, data);
		}
		// Saves from earlier sessions
		for (const entry of await store.list(SAVES)) {
			const data = await store.read(SAVES, entry.name);
			if (data) FS.writeFile(SAVE_DIR + "/" + entry.name, data);
		}
	}

	// The pictures of the empty save slots are on the disc, in its save folder
	for (const entry of disc.iso.list("save")) {
		const target = SAVE_DIR + "/" + entry.name;
		if (!exists(target)) FS.writeFile(target, await disc.iso.read(entry));
	}

	// The engine reads its render settings from this file at the start. The values
	// are the engine's own defaults, except the multisample mode.
	FS.mkdirTree(HOME_DIR + "/.config/SurrealEngine");
	FS.writeFile(HOME_DIR + "/.config/SurrealEngine/Settings.json", JSON.stringify({
		RenderDevice: {
			Type: "Vulkan", Antialias: antialias, Light: "Normal", Gamma: "D3D9",
			GammaCorrectScreenshots: false, UseVSync: true, Hdr: false, HdrScale: 128,
			Bloom: false, BloomAmount: 128, UseDebugLayer: false,
		},
		Games: { SearchList: [], LastSelected: -1 },
	}));

	// The engine reads Module.canvasPixelRatio at each frame and makes the drawing
	// buffer of the canvas fit. The value changes with the size of the canvas and
	// when the window moves to a display with a different density.
	const updateRatio = () => {
		Module.canvasPixelRatio = canvasPixelRatio(canvas, maxPixelRatio);
	};
	const sizeWatch = new ResizeObserver(updateRatio);
	sizeWatch.observe(canvas);
	window.addEventListener("resize", updateRatio);
	const detachInput = attachInput(Module, canvas);
	// The engine reads the keyboard from the canvas, so the canvas must be able to
	// have the focus, and it gets the focus at the start
	if (!canvas.hasAttribute("tabindex")) canvas.tabIndex = 0;
	canvas.focus({ preventScroll: true });

	// The browser stops the frames of a tab that the person cannot see, and the
	// game stops with them. The sound device runs on its own clock, so the page
	// stops it for that time. If not, the sounds and the music play to their end
	// while the game stands still.
	const audioContext = () => (Module.AL && Module.AL.currentCtx && Module.AL.currentCtx.audioCtx) || null;
	const visibilityChanged = () => {
		const context = audioContext();
		if (!context || framePacing !== "raf") return;
		if (document.hidden) context.suspend().catch(() => {});
		else context.resume().catch(() => {});
	};
	document.addEventListener("visibilitychange", visibilityChanged);

	let fpsFrames = 0;
	let fpsTime = performance.now();

	const state = {
		Module,
		FS,
		disc,
		exited: false,
		exitCode: null,
		// Resolves when the store has each file that the engine wrote until now
		flush: () => storeChain,
		// Resolves when the engine stops
		done: null,
		// The Web Audio context of the engine, or null before the engine made it
		audioContext,
		// True while the game wants the mouse for the camera and the browser did not
		// give it. A click on the canvas gives it.
		wantsPointer: () => !!Module.pointerLockWanted && document.pointerLockElement !== canvas,
		setPixelRatio(value) {
			maxPixelRatio = Number(value) > 0 ? Number(value) : 2;
			updateRatio();
		},
		// Frames for each second since the last call
		fps() {
			const now = performance.now();
			const frames = Module.frameCount - fpsFrames;
			const seconds = (now - fpsTime) / 1000;
			fpsFrames = Module.frameCount;
			fpsTime = now;
			return seconds > 0 ? frames / seconds : 0;
		},
	};

	onStatus("Starting the game");
	state.done = (async () => {
		try {
			state.exitCode = await Module.callMain(["--log", ...args, GAME_ROOT]);
		} catch (error) {
			// Emscripten ends the program with an ExitStatus exception
			if (error && error.name === "ExitStatus") state.exitCode = error.status;
			else {
				onError(String(error && error.stack ? error.stack : error));
				state.exitCode = -1;
			}
		}
		state.exited = true;
		window.removeEventListener("resize", updateRatio);
		document.removeEventListener("visibilitychange", visibilityChanged);
		sizeWatch.disconnect();
		detachInput();
		if (document.pointerLockElement === canvas) document.exitPointerLock();
		await storeChain;
		return state.exitCode;
	})();

	return state;
}

export { Disc };
