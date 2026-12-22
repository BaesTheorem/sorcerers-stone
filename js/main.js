// The script of the public page (index.html).
import { App } from "./app.js";
import { bind } from "./ui.js";

const app = new App({
	canvas: document.getElementById("canvas"),
	stage: document.getElementById("stage"),
});

// The question before an action that removes data. The answer is true for Yes.
// Esc and No give false.
const dialog = document.getElementById("confirm");
document.getElementById("confirm-yes").addEventListener("click", () => dialog.close("yes"));
document.getElementById("confirm-no").addEventListener("click", () => dialog.close("no"));

function confirm(question) {
	document.getElementById("confirm-text").textContent = question;
	return new Promise((resolve) => {
		dialog.returnValue = "";
		dialog.addEventListener("close", () => resolve(dialog.returnValue === "yes"), { once: true });
		dialog.showModal();
	});
}

bind(app, document, { confirm });

// The page is short while the game runs, and long before and after. Each of
// the two starts at its top.
let playing = false;
app.addEventListener("change", () => {
	if (app.running === playing) return;
	playing = app.running;
	window.scrollTo(0, 0);
});

// For the tests, and for a look at the state with the tools of the browser
window.app = app;
await app.init();
window.appReady = true;
