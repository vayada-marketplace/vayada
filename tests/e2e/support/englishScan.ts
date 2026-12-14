import type { Page } from "@playwright/test";

// VAY-2676: everyday English words in all a guest sees or a screen reader says on a page in
// another language, except `hotelsOwn` and the footer: the hotel's texts stay as it wrote them.
const english =
  /\b(the|your|you|we|our|and|with|for|of|by|is|are|to|until|pay|paying|confirm|booking|continue|loading|room|rooms|guests?|nights?|person|stay|add|remove|fewer|more|all|optional|choose|card|held)\b/gi;
// Words of the page's own language that look the same.
const same: Record<string, readonly string[]> = {
  de: ["person", "optional"],
  nl: ["we", "is", "of"],
};

export async function englishWords(page: Page, hotelsOwn: string[] = []): Promise<string[]> {
  const texts = await page.evaluate(() => {
    const seen: string[] = [];
    const visible = (element: Element) => {
      const box = element.getBoundingClientRect();
      return box.width > 0 && box.height > 0 && getComputedStyle(element).visibility !== "hidden";
    };
    for (const element of Array.from(document.body.querySelectorAll("*"))) {
      if (element.closest("footer, script, style, nextjs-portal") || !visible(element)) continue;
      for (const name of ["aria-label", "placeholder", "title", "alt"]) {
        const value = element.getAttribute(name);
        if (value) seen.push(value);
      }
      for (const node of Array.from(element.childNodes))
        if (node.nodeType === Node.TEXT_NODE && node.textContent?.trim())
          seen.push(node.textContent.trim());
    }
    return seen;
  });
  const own = same[(await page.locator("html").getAttribute("lang")) ?? ""] ?? [];
  return texts.filter(
    (text) =>
      !hotelsOwn.includes(text) &&
      (text.match(english) ?? []).some((word) => !own.includes(word.toLowerCase())),
  );
}
