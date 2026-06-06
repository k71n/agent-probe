/**
 * Golden demo frontend — hand-transpiled twin of main.ts (types stripped,
 * nothing else changed). Checked in so the demo runs with zero build steps:
 * keep this file in sync with main.ts line for line.
 */
const form = document.querySelector("#entry-form");
const titleInput = document.querySelector("#title");
const categorySelect = document.querySelector("#category");
const list = document.querySelector("#entries");
const status = document.querySelector("#status");

async function refresh() {
  const category = categorySelect.value;
  const res = await fetch(`/entries?category=${encodeURIComponent(category)}`);
  const entries = await res.json();
  list.innerHTML = "";
  for (const entry of entries) {
    const li = document.createElement("li");
    li.textContent = entry.title;
    list.appendChild(li);
  }
  status.textContent = entries.length === 0 ? `no entries in "${category}"` : "";
}

form.addEventListener("submit", (event) => {
  event.preventDefault();
  void (async () => {
    await fetch("/entries", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ title: titleInput.value, category: categorySelect.value }),
    });
    titleInput.value = "";
    await refresh();
  })();
});

categorySelect.addEventListener("change", () => void refresh());
void refresh();
