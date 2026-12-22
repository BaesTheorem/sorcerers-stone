// Connects the elements of a page to an App (js/app.js). The page says what each
// element shows or does with data attributes, so this file knows no layout.
//
//   data-phase="idle ready"    the element shows only in these phases
//   data-if="disc.stored"      the element shows only when the value is true
//   data-if="!canKeep"         the element shows only when the value is false
//   data-text="disc.name"      the text of the element is the value
//   data-format="bytes"        how to write the value: bytes, percent, date, list, plain (default)
//   data-action="start"        a click calls app.start()
//   data-confirm="Question"    with data-action: the page asks first
//   data-setting="graphics"    a select, a radio button or a checkbox of a setting
//   data-file="chooseDisc"     a file input: a pick calls app.chooseDisc(file)
//   data-drop="chooseDisc"     a dropped file calls app.chooseDisc(file). The element
//                              has the attribute data-dragging while a file is above it.
//   data-progress="copy"       a <progress> element of a { done, total } value
//   data-list="saves"          the element holds one <template>. Each item of the list
//                              gets a copy, and the paths inside it start at the item.
//
// The root element of the document gets data-phase, and data-notice with the kind
// of the notice ("" with no notice), for the style sheet.
// The style sheet must have: [hidden] { display: none !important; }

function lookup(source, path) {
	let value = source;
	for (const part of path.split(".")) {
		if (value === null || value === undefined) return undefined;
		value = value[part];
	}
	return value;
}

const FORMATS = {
	plain: (value) => (value === null || value === undefined ? "" : String(value)),
	bytes(value) {
		const bytes = Number(value) || 0;
		if (bytes >= 1e9) return (bytes / 1e9).toFixed(1) + " GB";
		if (bytes >= 1e7) return Math.round(bytes / 1e6) + " MB";
		if (bytes >= 1e5) return (bytes / 1e6).toFixed(1) + " MB";
		return Math.max(1, Math.round(bytes / 1e3)) + " kB";
	},
	percent(value) {
		if (!value || !value.total) return "0%";
		return Math.floor((100 * value.done) / value.total) + "%";
	},
	date(value) {
		if (!value) return "";
		return new Date(value).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
	},
	list: (value) => (Array.isArray(value) ? value.join(", ") : FORMATS.plain(value)),
};

function truth(source, expression) {
	const negate = expression.startsWith("!");
	const value = lookup(source, negate ? expression.slice(1) : expression);
	const on = Array.isArray(value) ? value.length > 0 : !!value;
	return negate ? !on : on;
}

// options.confirm(question) returns a promise of true or false (default: the
// browser's own dialog)
export function bind(app, root = document, options = {}) {
	const confirm = options.confirm || ((question) => Promise.resolve(window.confirm(question)));
	const all = (selector, from = root) => [...from.querySelectorAll(selector)];

	function fill(scope, source, phase) {
		for (const el of all("[data-phase], [data-if]", scope)) {
			let show = true;
			if (el.dataset.phase !== undefined && phase !== null) show = el.dataset.phase.split(/\s+/).includes(phase);
			if (show && el.dataset.if !== undefined) show = el.dataset.if.split(/\s+/).every((item) => truth(source, item));
			if (el.hidden === show) el.hidden = !show;
		}
		for (const el of all("[data-text]", scope)) {
			const text = (FORMATS[el.dataset.format] || FORMATS.plain)(lookup(source, el.dataset.text));
			if (el.textContent !== text) el.textContent = text;
		}
		for (const el of all("[data-progress]", scope)) {
			const value = lookup(source, el.dataset.progress);
			el.max = value && value.total ? value.total : 1;
			el.value = value ? value.done : 0;
		}
	}

	function render() {
		const state = app.state;
		document.documentElement.dataset.phase = state.phase;
		document.documentElement.dataset.notice = state.notice ? state.notice.kind : "";

		// Lists first, so the rules below also apply to their items
		for (const el of all("[data-list]")) {
			const items = lookup(state, el.dataset.list) || [];
			const template = el.querySelector(":scope > template");
			const key = JSON.stringify(items);
			if (!template || el.dataset.rendered === key) continue;
			el.dataset.rendered = key;
			for (const child of [...el.children]) if (child !== template) child.remove();
			for (const item of items) {
				const copy = template.content.cloneNode(true);
				fill(copy, item, null);
				el.append(copy);
			}
		}

		// An element inside a list item reads the item, and not the state
		const outside = (el) => !el.closest("[data-list]") || el.matches("[data-list]");
		const scope = { querySelectorAll: (selector) => all(selector).filter(outside) };
		fill(scope, state, state.phase);

		for (const el of all("[data-setting]")) {
			const value = state.settings[el.dataset.setting];
			if (el.type === "checkbox") el.checked = !!value;
			else if (el.type === "radio") el.checked = el.value === value;
			else if (el.value !== value) el.value = value;
		}
	}

	root.addEventListener("click", async (event) => {
		const el = event.target.closest ? event.target.closest("[data-action]") : null;
		if (!el || el.disabled || typeof app[el.dataset.action] !== "function") return;
		if (el.dataset.confirm && !(await confirm(el.dataset.confirm))) return;
		app[el.dataset.action]();
	});

	root.addEventListener("change", (event) => {
		const el = event.target;
		if (!el.matches) return;
		if (el.matches("input[type=file][data-file]")) {
			const file = el.files && el.files[0];
			// The same file can be picked again after a problem
			const method = el.dataset.file;
			if (file && typeof app[method] === "function") app[method](file);
			el.value = "";
		} else if (el.matches("[data-setting]")) {
			if (el.type === "radio" && !el.checked) return;
			app.setSetting(el.dataset.setting, el.type === "checkbox" ? el.checked : el.value);
		}
	});

	// A file that drops outside a drop zone must not replace the page
	window.addEventListener("dragover", (event) => event.preventDefault());
	window.addEventListener("drop", (event) => event.preventDefault());
	for (const zone of all("[data-drop]")) {
		let depth = 0;
		const hasFile = (event) => event.dataTransfer && [...event.dataTransfer.types].includes("Files");
		zone.addEventListener("dragenter", (event) => {
			if (!hasFile(event)) return;
			depth++;
			zone.dataset.dragging = "";
		});
		zone.addEventListener("dragleave", () => {
			depth = Math.max(0, depth - 1);
			if (!depth) delete zone.dataset.dragging;
		});
		zone.addEventListener("drop", (event) => {
			depth = 0;
			delete zone.dataset.dragging;
			const file = event.dataTransfer && event.dataTransfer.files[0];
			const method = zone.dataset.drop;
			if (file && typeof app[method] === "function") app[method](file);
		});
	}

	app.addEventListener("change", render);
	render();
	return render;
}
