import { expect, test, type Page } from "@playwright/test";
import { api, fulfillJson, signIn } from "./payoutsFixtures";

// VAY-2553 (decision 255, layout A of decision 259): staff find a guest's Concierge chats at every
// hotel by Instagram username and delete the one the guest's email names. Example data only.

const SERENO = "c0000000-0000-4000-8000-000000000001";
const LUMEN = "c0000000-0000-4000-8000-000000000002";
const chats = [
  {
    conversationId: SERENO,
    propertyId: "a0000000-0000-4000-8000-000000000001",
    hotelName: "Villa Sereno",
    hotelAccount: "villasereno",
    guestUsername: "mara.travels",
    guestName: "Mara T.",
    status: "handed_over",
    lastGuestMessageAt: "2026-12-03T10:00:00.000Z",
    messages: 12,
  },
  {
    conversationId: LUMEN,
    propertyId: "a0000000-0000-4000-8000-000000000002",
    hotelName: "Casa Lumen",
    hotelAccount: "casalumen",
    guestUsername: "mara.travels",
    guestName: "Mara T.",
    status: "handed_over",
    lastGuestMessageAt: "2026-11-18T10:00:00.000Z",
    messages: 4,
  },
];

async function openPage(
  page: Page,
  baseURL: string | undefined,
  answers: { search?: number; delete?: number; unnamed?: number } = {},
) {
  const { adminBaseURL, origin } = await signIn(page, baseURL);
  const searches: unknown[] = [];
  const deletes: string[] = [];
  await page.route(api("/api/platform/admin/concierge/guest-chats/search"), (route) => {
    if (route.request().method() === "OPTIONS") return fulfillJson(route, origin, {});
    const body = route.request().postDataJSON() as { username: string };
    searches.push(body);
    if (answers.search) return fulfillJson(route, origin, { code: "forbidden" }, answers.search);
    const left = chats.filter((chat) => !deletes.includes(chat.conversationId));
    return fulfillJson(route, origin, {
      chats: body.username === "mara.travels" ? left : [],
      unnamed: answers.unnamed ?? 0,
    });
  });
  await page.route(api("/api/platform/admin/concierge/guest-chats/[^/]+/delete"), (route) => {
    if (route.request().method() === "OPTIONS") return fulfillJson(route, origin, {});
    const id = new URL(route.request().url()).pathname.split("/").at(-2)!;
    const status = answers.delete ?? 200;
    if (status !== 200)
      return fulfillJson(
        route,
        origin,
        { code: status === 404 ? "guest_chat_not_found" : "x" },
        status,
      );
    deletes.push(id);
    return fulfillJson(route, origin, { deleted: true, propertyId: chats[1]!.propertyId });
  });
  await page.goto(new URL("/dashboard/privacy-requests", adminBaseURL).toString());
  return { searches, deletes };
}

const find = async (page: Page, username: string) => {
  await page.getByLabel("Guest's Instagram username").fill(username);
  await page.getByRole("button", { name: "Find chats" }).click();
};
const deleteButton = (page: Page, hotel: string) =>
  page.getByRole("button", { name: `Delete the chat with ${hotel}` });

test("staff find a guest's chats at every hotel and delete the one the email names", async ({
  page,
  baseURL,
}) => {
  const { searches, deletes } = await openPage(page, baseURL);
  await expect(page.getByRole("link", { name: "Privacy requests", exact: true })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Privacy requests" })).toBeVisible();

  await find(page, "  @Mara.Travels ");
  await expect(page.getByText("2 chats with @mara.travels")).toBeVisible();
  expect(searches).toEqual([{ username: "mara.travels" }]);
  const sereno = page.getByRole("row", { name: /Villa Sereno/ });
  await expect(sereno).toContainText("@villasereno");
  await expect(sereno).toContainText("Mara T. · @mara.travels");
  await expect(sereno).toContainText("3 Dec 2026");
  await expect(sereno).toContainText("12");
  await expect(page.getByRole("row", { name: /Casa Lumen/ })).toContainText("18 Nov 2026");

  await deleteButton(page, "Casa Lumen").click();
  const dialog = page.getByRole("alertdialog", {
    name: "Delete @mara.travels's chat with Casa Lumen?",
  });
  await expect(dialog).toContainText("the text of all 4 messages and replies");
  await expect(dialog).toContainText("the guest's Instagram ID, name and username");
  await expect(dialog).toContainText("The messages stay in Instagram itself.");
  await expect(dialog).toContainText("This can't be undone.");
  // Cancel deletes nothing, and focus goes back to the row's button.
  await expect(dialog.getByRole("button", { name: "Cancel" })).toBeFocused();
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(dialog).toBeHidden();
  await expect(deleteButton(page, "Casa Lumen")).toBeFocused();
  expect(deletes).toEqual([]);

  await deleteButton(page, "Casa Lumen").click();
  await dialog.getByRole("button", { name: "Delete chat" }).click();
  await expect(
    page.getByText("Deleted. The chat with Casa Lumen has no guest details left."),
  ).toBeVisible();
  await expect(
    page.getByText("Tell Casa Lumen that the guest's Concierge chat was deleted."),
  ).toBeVisible();
  await expect(page.getByText("Reply to the guest's email to confirm it is done.")).toBeVisible();
  expect(deletes).toEqual([LUMEN]);
  await expect(page.getByRole("row", { name: /Casa Lumen/ })).toHaveCount(0);
  await expect(page.getByRole("row", { name: /Villa Sereno/ })).toBeVisible();
  // The list is read again after a deletion; the reminders stay until the next search.
  await expect.poll(() => searches.length).toBe(2);
  await expect(page.getByText("1 chat with @mara.travels")).toBeVisible();
  await find(page, "mara.travels");
  await expect(page.getByText(/Tell Casa Lumen/)).toHaveCount(0);
});

test("a chat that is already gone still leaves both reminders; a failed delete can be tried again", async ({
  page,
  baseURL,
}) => {
  const failed = await openPage(page, baseURL, { delete: 500 });
  await find(page, "mara.travels");
  await deleteButton(page, "Villa Sereno").click();
  const dialog = page.getByRole("alertdialog");
  await dialog.getByRole("button", { name: "Delete chat" }).click();
  await expect(dialog.getByRole("alert")).toHaveText(
    "The chat may not have been deleted. Try again.",
  );
  await expect(dialog.getByRole("button", { name: "Delete chat" })).toBeEnabled();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(deleteButton(page, "Villa Sereno")).toBeFocused();
  expect(failed.deletes).toEqual([]);

  await page.unrouteAll({ behavior: "ignoreErrors" });
  await openPage(page, baseURL, { delete: 404 });
  await find(page, "mara.travels");
  await deleteButton(page, "Villa Sereno").click();
  await page.getByRole("button", { name: "Delete chat" }).click();
  await expect(
    page.getByText("The chat with Villa Sereno was already gone: nothing was left to delete."),
  ).toBeVisible();
  await expect(
    page.getByText("Tell Villa Sereno that the guest's Concierge chat was deleted."),
  ).toBeVisible();
  await expect(page.getByText("Reply to the guest's email to confirm it is done.")).toBeVisible();
});

test("says when no chat matches, and checks the username before searching", async ({
  page,
  baseURL,
}) => {
  const { searches } = await openPage(page, baseURL);
  await find(page, "mara travels");
  await expect(
    page
      .getByRole("alert")
      .filter({ hasText: "Enter an Instagram username: letters, digits, dots and underscores." }),
  ).toBeVisible();
  expect(searches).toEqual([]);

  await find(page, "@mara.travel");
  await expect(page.getByText("No chat with @mara.travel.")).toBeVisible();
  await expect(page.getByText(/Chats older than 12 months are anonymous already/)).toBeVisible();
  await expect(page.getByText(/no Instagram username yet/)).toHaveCount(0);
});

test("says when open chats have no username yet, so the search can't see them (VAY-2714)", async ({
  page,
  baseURL,
}) => {
  await openPage(page, baseURL, { unnamed: 2 });
  await find(page, "@mara.travel");
  await expect(
    page.getByText(
      "2 open chats have no Instagram username yet, so no search can find them. If the number doesn't go down when you search again, ask the Concierge team.",
    ),
  ).toBeVisible();
});

test("staff who aren't platform admins can search but not delete", async ({ page, baseURL }) => {
  const { deletes } = await openPage(page, baseURL, { delete: 403 });
  await find(page, "mara.travels");
  await deleteButton(page, "Villa Sereno").click();
  await page.getByRole("button", { name: "Delete chat" }).click();

  await expect(page.getByRole("alertdialog")).toBeHidden();
  await expect(
    page.getByText("Only platform admins can delete. Nothing was deleted."),
  ).toBeVisible();
  await expect(page.getByText("Only platform admins can delete", { exact: true })).toHaveCount(2);
  await expect(page.getByRole("button", { name: /Delete the chat/ })).toHaveCount(0);
  await expect(page.getByRole("row", { name: /Villa Sereno/ })).toBeVisible();
  expect(deletes).toEqual([]);
});

test("staff without vayada staff access can't search", async ({ page, baseURL }) => {
  await openPage(page, baseURL, { search: 403 });
  await find(page, "mara.travels");
  await expect(
    page.getByRole("alert").filter({ hasText: "Privacy requests need vayada staff access." }),
  ).toBeVisible();
});
