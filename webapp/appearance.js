// Appearance: System / Light / Dark and an accent colour, like macOS. A classic (non-module) script,
// loaded in <head> before the page draws, so there is no flash of the wrong theme.
// <html data-theme="light|dark" data-accent="blue|…"> is always the resolved choice; design.css styles from it.
// Pages and modules use window.svAppearance: { get(), set({mode, accent}), dark(), mount(el), onChange(fn) }.
(function () {
  var KEY = "sv.appearance";
  var MODES = ["system", "light", "dark"];
  var ACCENTS = ["blue", "indigo", "purple", "pink", "red", "orange", "green", "graphite"];
  var mq = window.matchMedia ? matchMedia("(prefers-color-scheme: dark)") : { matches: false, addEventListener: function () {} };
  var subs = [];

  function read() {
    var v = {}; try { v = JSON.parse(localStorage.getItem(KEY) || "{}") || {}; } catch (e) { v = {}; }
    return { mode: MODES.indexOf(v.mode) >= 0 ? v.mode : "system", accent: ACCENTS.indexOf(v.accent) >= 0 ? v.accent : "blue" };
  }
  function isDark(v) { return v.mode === "dark" || (v.mode === "system" && mq.matches); }
  function apply() {
    var v = read(), root = document.documentElement, dark = isDark(v);
    root.setAttribute("data-theme", dark ? "dark" : "light");
    root.setAttribute("data-accent", v.accent);
    root.style.colorScheme = dark ? "dark" : "light";
    var meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute("content", dark ? "#1c1c1e" : "#f5f5f7");
    for (var i = 0; i < subs.length; i++) { try { subs[i](dark, v); } catch (e) { /* one bad listener can't break the rest */ } }
  }
  function set(patch) {
    var v = read();
    if (patch && MODES.indexOf(patch.mode) >= 0) v.mode = patch.mode;
    if (patch && ACCENTS.indexOf(patch.accent) >= 0) v.accent = patch.accent;
    try { localStorage.setItem(KEY, JSON.stringify(v)); } catch (e) { /* private mode: still applies for this page */ }
    apply(); syncPickers();
  }

  var LABEL = { system: "System", light: "Light", dark: "Dark" };
  var ICON = { system: "◐", light: "☀︎", dark: "☾" };
  var pickers = [];
  function syncPickers() {
    var v = read();
    pickers.forEach(function (el) {
      el.querySelectorAll("[data-mode]").forEach(function (b) { b.setAttribute("aria-checked", String(b.getAttribute("data-mode") === v.mode)); });
      el.querySelectorAll("[data-accent]").forEach(function (b) { b.setAttribute("aria-checked", String(b.getAttribute("data-accent") === v.accent)); });
    });
  }
  /** A segmented control (System/Light/Dark) and accent swatches, inside `el`. compact: modes only. */
  function mount(el, opts) {
    if (!el) return;
    var compact = opts && opts.compact;
    el.classList.add("sv-appearance");
    el.innerHTML = '<div class="sv-segment" role="radiogroup" aria-label="Appearance">' +
      MODES.map(function (m) { return '<button type="button" role="radio" data-mode="' + m + '" title="' + LABEL[m] + '"><span aria-hidden="true">' + ICON[m] + "</span>" + (compact ? '<span class="sr-only">' + LABEL[m] + "</span>" : " " + LABEL[m]) + "</button>"; }).join("") +
      "</div>" + (compact ? "" : '<div class="sv-accents" role="radiogroup" aria-label="Accent colour">' +
      ACCENTS.map(function (a) { return '<button type="button" role="radio" data-accent="' + a + '" title="' + a[0].toUpperCase() + a.slice(1) + '" aria-label="' + a + '"></button>'; }).join("") + "</div>");
    el.addEventListener("click", function (e) {
      var b = e.target.closest("button"); if (!b) return;
      if (b.hasAttribute("data-mode")) set({ mode: b.getAttribute("data-mode") });
      else if (b.hasAttribute("data-accent")) set({ accent: b.getAttribute("data-accent") });
    });
    pickers.push(el); syncPickers();
  }

  mq.addEventListener && mq.addEventListener("change", apply);
  window.addEventListener("storage", function (e) { if (e.key === KEY) { apply(); syncPickers(); } });   // another tab changed it
  window.svAppearance = {
    get: read, set: set, mount: mount, dark: function () { return isDark(read()); },
    onChange: function (fn) { subs.push(fn); },
    MODES: MODES, ACCENTS: ACCENTS,
  };
  apply();
  document.addEventListener("DOMContentLoaded", apply);   // again once <meta name=theme-color> exists
})();
