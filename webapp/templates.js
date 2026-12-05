// Starter templates for the low-code gallery (files live in ./templates/). No AI needed.
export const TEMPLATES = [
  { id: "todo", icon: "✅", name: "To-do list", desc: "Add, tick off and filter tasks. Saved in the browser.", files: ["todo.html"] },
  { id: "landing", icon: "🚀", name: "Landing page", desc: "Hero, features, pricing and a sign-up form, as HTML + CSS + JS files.", files: ["landing/index.html", "landing/style.css", "landing/app.js"], names: ["landing.html", "landing.css", "landing.js"] },
  { id: "dashboard", icon: "📊", name: "Dashboard", desc: "Stat cards and a bar chart that update as you edit the data.", files: ["dashboard.html"] },
  { id: "form", icon: "📝", name: "Form to CSV", desc: "A validated sign-up form that lists entries and downloads them as CSV.", files: ["form.html"] },
  { id: "calculator", icon: "🧮", name: "Calculator", desc: "Keyboard-friendly calculator with a safe expression parser.", files: ["calculator.html"] },
  { id: "python", icon: "🐍", name: "Python data script", desc: "Totals per category and a text bar chart from CSV data.", files: ["sales.py"] },
];

/** Ideas for "describe your app". */
export const IDEAS = [
  "A recipe helper: type what is in my fridge and get 3 Indian recipes (uses AI)",
  "An expense tracker with categories, monthly totals and a pie chart",
  "A Pomodoro timer with a task list and a sound when time is up",
  "A landing page for my home bakery with a menu and WhatsApp order button",
  "A BMI calculator that explains the result in simple words",
  "A flashcard app to learn Hindi words, with a quiz mode",
  "A habit tracker with a 30-day streak calendar",
];

/** Fetch a template's files. `rename(name)` picks a free file name; references are rewritten to match. */
export async function loadTemplate(t, rename, fetchFn = fetch) {
  const out = await Promise.all(t.files.map(async (path, i) => {
    const r = await fetchFn(`./templates/${path}`);
    if (!r.ok) throw new Error(`Couldn't load ${path}`);
    return { from: path.split("/").pop(), name: rename(t.names?.[i] ?? path.split("/").pop()), content: await r.text() };
  }));
  for (const f of out) for (const g of out) if (g !== f && /\.html?$/.test(f.name))
    f.content = f.content.replace(new RegExp(`((?:src|href)=["'](?:\\./)?)${g.from.replace(/\./g, "\\.")}(["'?#])`, "g"), `$1${g.name}$2`);
  return out.map(({ name, content }) => ({ name, content }));
}
