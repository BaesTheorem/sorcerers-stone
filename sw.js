// The service worker: it keeps the site in the browser, so the page opens
// without a network, and so that all its files are from one build.
//
// scripts/web-build.py puts the id of the build and the list of the files
// into the copy that it publishes. The page from the source folder does not
// register this file.
//
// Rules:
// - A build is in the cache only when each file has the SHA-256 of the list.
//   A host that gives an old file for some minutes after an upload cannot mix
//   two builds.
// - A new build waits until no page uses the old one, or until the person
//   asks for it on the start page. A game that runs keeps its engine.
// - Other sites of the same web address have caches too. This worker touches
//   only the caches whose names start with its own prefix.
// - A different site of the same web address can remove the cache of this one.
//   The page asks at each visit, and the worker gets the files that are gone.

const BUILD = "f624789fa604";
const PREFIX = "se-web-";
const CACHE = PREFIX + BUILD;
// [[path from the folder of the site, SHA-256 in hexadecimal], ...]. "./" is the page.
const FILES = [
	[
		"config/keys-wasd.ini",
		"4c9644c4df2d0a88478b72539768e530d46e2075f8f90c13aea3d8dfc6d34f05"
	],
	[
		"config/system.ini",
		"f63243636cdc83f278d5e617ebf63fa9832ad8984c237cc953f662342f73f593"
	],
	[
		"css/site.css",
		"95d5889a1892b854c0ee1285c2d4e88a6fb24073a91a000098d61972ad825428"
	],
	[
		"engine/SurrealEngine.js",
		"bbf695e0507530821e9644da87d9d6147c2e16c7bc18bc1044c9bd628af24b92"
	],
	[
		"engine/SurrealEngine.wasm",
		"07f604b5e2f212412773a5b8af82f5db37517d33e1f81be409966c619c5da32b"
	],
	[
		"fonts/CREDITS.txt",
		"29773b71fe2f769e2f3bd42d961b61bdcfd85644b4988c30a318cbffa076e691"
	],
	[
		"fonts/OFL-cinzel.txt",
		"f2b3029aba64c378bf0963b62945eee15e564fe4330b934c8f2eb058282b5e83"
	],
	[
		"fonts/OFL-ebgaramond.txt",
		"0985066662eb755ed3683ae5482a81a9195b49ce3f7e165cc2388b3dbece7dd7"
	],
	[
		"fonts/cinzel.woff2",
		"b10b69715a4f1e4f3877c9a4f87ac8c148e64037a598d4f48904e49b5c127f98"
	],
	[
		"fonts/eb-garamond.woff2",
		"f161dde2c52ee56647766582c54ff62b3ba0e4474a776906d6c32dc8b95234aa"
	],
	[
		"icons/icon-192.png",
		"2488fb6e57586d1d2255214e1e03944fa947117e1b16fb1abe54f0bc8fd2e490"
	],
	[
		"icons/icon-512.png",
		"99064ced5f1bf722cb9dde73eb8cf8f1781f9cf4cc2d7dbfffef278ae514d45c"
	],
	[
		"icons/icon-maskable-512.png",
		"7b378f36e696bc2a4d5b12178324227c9e8fb608879a52c10ff63ed0ec6608d7"
	],
	[
		"img/CREDITS.txt",
		"5882cdd3fe345b58180b845549d3eac4e2d67e2cc62598da2ace00f1b1fe5c50"
	],
	[
		"img/moon.webp",
		"04184d6cbda9af478550b4f80ec37905f4463fd9522bc6365e94d178daf31183"
	],
	[
		"img/paper.webp",
		"5a15ef9a79ce79f3189ebcaf9c0698e501406be43e05f1aa2eaa36e941b60e93"
	],
	[
		"./",
		"3fb8afd462e0ccbe6c0dfd46aeecda215688674c3fd190380599dffda7f27958"
	],
	[
		"js/app.js",
		"b8b34108a9ab571efadb7286d57329646cee35bf69d1f03adb6a8b858bc9d178"
	],
	[
		"js/build.js",
		"4e5e0352a176eec0fd23834137b76f9448002fd356550eda67d1492a00446278"
	],
	[
		"js/disc.js",
		"cd60489a0b6db608ab09fbaf7e10423027c7c64f06ef84ba2b41e75821297dbf"
	],
	[
		"js/engine.js",
		"e598df2a00b3b8d4fe3fc3d75608e085fc9c18d8014bce736770a8799841e594"
	],
	[
		"js/ini.js",
		"b10b68b5d3870318b49fc20ea2f073ca12dd15fe58d3d9cce56e7813f80c8a7e"
	],
	[
		"js/iso9660.js",
		"f4f376462625f278b9f1641b7754b5747839fa75284c516809c2a856fc8a3f49"
	],
	[
		"js/main.js",
		"e849e67fcbead76a4478c6d7679646a277bf91fd02ad82eba2df431e439b75a9"
	],
	[
		"js/saves.js",
		"a13bd8ed5744c0fcc182e93826e1a1983380ce93dfc7b17c38175aef4c990eee"
	],
	[
		"js/store.js",
		"31c1aa2296f1482a5cf7ed224839787ff17a08559ce6a72402212fc5f967318e"
	],
	[
		"js/ui.js",
		"2ab61e505f45f32611c453b8bb8f00f10ae400c26ff23dc6b7bb475b8ff3bef7"
	],
	[
		"licenses.txt",
		"87ce039e1e36d4a3a4ad13d3080640958906b1a2de7678767c7c101e1113d372"
	],
	[
		"manifest.webmanifest",
		"3addd74690b2191f09110f9819b905d46961aceeeb001272e7e660457ac0537c"
	],
	[
		"vendor/fflate/LICENSE",
		"0a1df3a083d0c010560aa342e87959c8c1070e6fd54545741f083f22d0c8b551"
	],
	[
		"vendor/fflate/fflate.js",
		"5b481cfde32ce03ade6f88e8be3561ffacb56962ae4451da4506b0ed3a6c378c"
	]
];

const ROOT = new URL("./", self.location.href);

async function sha256(buffer) {
	const hash = await crypto.subtle.digest("SHA-256", buffer);
	return [...new Uint8Array(hash)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

// One file of the build, checked. The second try asks with a new address, which
// a cache between the host and the browser does not have.
async function fetchChecked(path, hash) {
	const url = new URL(path, ROOT);
	const tries = [
		() => fetch(url, { cache: "no-cache" }),
		() => fetch(url + "?build=" + BUILD, { cache: "reload" }),
	];
	let problem = "";
	for (const attempt of tries) {
		const response = await attempt();
		if (!response.ok) {
			problem = "status " + response.status;
			continue;
		}
		const body = await response.arrayBuffer();
		if ((await sha256(body)) !== hash) {
			problem = "not the file of build " + BUILD;
			continue;
		}
		// The type is the one header that the page needs (the browser compiles a
		// WebAssembly file only with its type). The other headers of the host are
		// for its own transfer, and do not go with the stored data.
		return new Response(body, { status: 200, headers: { "Content-Type": response.headers.get("Content-Type") || "application/octet-stream" } });
	}
	throw new Error(path + ": " + problem);
}

// The files of the build that the cache cannot give
async function missing(cache) {
	const found = await Promise.all(FILES.map(([path]) => cache.match(new URL(path, ROOT))));
	return FILES.filter((item, index) => !found[index]);
}

// Gets each file of the build that the cache does not have. The files go into
// the cache only when all of them came with the right hash. A repair that
// stops thus leaves the cache as it was, and the page never gets some files
// from the cache and the others from a later build on the host.
async function fill() {
	const cache = await caches.open(CACHE);
	const queue = await missing(cache);
	if (!queue.length) return;
	const got = [];
	// Four at a time: the engine is large, the other files are small
	const worker = async () => {
		for (let item = queue.shift(); item; item = queue.shift()) {
			const [path, hash] = item;
			got.push([new URL(path, ROOT), await fetchChecked(path, hash)]);
		}
	};
	await Promise.all([worker(), worker(), worker(), worker()]);
	for (const [url, response] of got) await cache.put(url, response);
	// A put can end with no error in a browser that then keeps nothing. The
	// WebKit of Playwright 1.60 did that for a profile on the disk.
	if ((await missing(cache)).length) throw new Error("the cache did not keep the files");
}

// One repair at a time, for the pages that ask together
let repair = null;

self.addEventListener("install", (event) => {
	event.waitUntil((async () => {
		try {
			await fill();
		} catch (error) {
			// Half a build is no build. The next visit tries again.
			await caches.delete(CACHE);
			throw error;
		}
	})());
});

self.addEventListener("activate", (event) => {
	event.waitUntil((async () => {
		for (const name of await caches.keys()) {
			if (name.startsWith(PREFIX) && name !== CACHE) await caches.delete(name);
		}
		// The first visit: the page that installed the worker gets its files from it
		await self.clients.claim();
	})());
});

self.addEventListener("message", (event) => {
	if (event.data === "activate") self.skipWaiting();
	// The answer is true when the cache has each file of the build
	if (event.data === "check" && event.ports[0]) {
		const port = event.ports[0];
		event.waitUntil((async () => {
			if (!repair) repair = fill().finally(() => { repair = null; });
			port.postMessage(await repair.then(() => true, () => false));
		})());
	}
});

self.addEventListener("fetch", (event) => {
	const request = event.request;
	if (request.method !== "GET") return;
	const url = new URL(request.url);
	if (url.origin !== ROOT.origin || !url.pathname.startsWith(ROOT.pathname)) return;
	event.respondWith((async () => {
		const cache = await caches.open(CACHE);
		// "index.html" and the folder are the same page
		let key = url.origin + url.pathname;
		if (key.endsWith("/index.html")) key = key.slice(0, -"index.html".length);
		const hit = await cache.match(key);
		if (hit) return hit;
		return fetch(request);
	})());
});
