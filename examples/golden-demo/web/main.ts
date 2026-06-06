/**
 * Golden demo frontend (vanilla TS). The checked-in main.js is the
 * hand-transpiled twin of this file — keep the two in sync line for line.
 * The form saves with `category`; whether the saved entry ever shows up in
 * the filtered list below is... the whole story.
 */
interface Entry {
  id: number;
  title: string;
}

const form = document.querySelector<HTMLFormElement>("#entry-form")!;
const titleInput = document.querySelector<HTMLInputElement>("#title")!;
const categorySelect = document.querySelector<HTMLSelectElement>("#category")!;
const list = document.querySelector<HTMLUListElement>("#entries")!;
const status = document.querySelector<HTMLParagraphElement>("#status")!;

async function refresh(): Promise<void> {
  const category = categorySelect.value;
  const res = await fetch(`/entries?category=${encodeURIComponent(category)}`);
  const entries = (await res.json()) as Entry[];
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
