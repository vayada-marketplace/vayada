"use client";

import { useRef, useState } from "react";
import { problemOf } from "@/services/api/aiBudgets";
import {
  dayLabel,
  guestChatsService,
  guestLabel,
  hotelLabel,
  instagramUsername,
  type GuestChat,
} from "@/services/api/conciergeGuestChats";
import { DeleteGuestChatDialog, type DeleteResult } from "./DeleteGuestChatDialog";

type Found = { username: string; chats: GuestChat[]; unnamed: number };
/** A chat that went in this search: deleted now, or gone already (a colleague, the 12-month rule). */
type Gone = { conversationId: string; hotel: string; already: boolean };

/**
 * VAY-2553 (decision 255, layout A of decision 259): a guest who wrote to a hotel on Instagram
 * asks privacy@vayada.com to delete their data. Staff type the username from the email, see the
 * guest's chats at every hotel, and delete the one for the hotel the email names. The server logs
 * each deletion without the guest's details.
 */
export default function PrivacyRequestsPage() {
  const [query, setQuery] = useState("");
  const [found, setFound] = useState<Found | null>(null);
  const [searching, setSearching] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<GuestChat | null>(null);
  // The reminders stay until the next search.
  const [gone, setGone] = useState<Gone[]>([]);
  // Only platform admins delete; the server says so the first time someone else tries.
  const [canDelete, setCanDelete] = useState(true);
  const opener = useRef<HTMLButtonElement | null>(null);
  const status = useRef<HTMLDivElement | null>(null);

  const search = async () => {
    const username = instagramUsername(query);
    if (!username) {
      setError("Enter an Instagram username: letters, digits, dots and underscores.");
      return;
    }
    setSearching(true);
    setError(null);
    setFound(null);
    setGone([]);
    try {
      const { chats, unnamed } = await guestChatsService.search(username);
      setFound({ username, chats, unnamed });
    } catch (failure) {
      const problem = problemOf(failure);
      setError(
        problem.status === 403 ? "Privacy requests need vayada staff access." : problem.message,
      );
    } finally {
      setSearching(false);
    }
  };

  // Focus moves once the modal dialog is gone: until then the page behind it takes none.
  const close = () => {
    setDeleting(null);
    requestAnimationFrame(() => opener.current?.focus());
  };
  const finish = (chat: GuestChat, result: DeleteResult) => {
    setDeleting(null);
    if (result === "not_allowed") setCanDelete(false);
    else {
      setGone((was) => [
        ...was,
        {
          conversationId: chat.conversationId,
          hotel: hotelLabel(chat),
          already: result === "gone",
        },
      ]);
      const username = found?.username;
      setFound(
        (was) =>
          was && {
            ...was,
            chats: was.chats.filter((c) => c.conversationId !== chat.conversationId),
          },
      );
      // A deletion can take other rows of the same Inbox chat with it: read the list again.
      if (username)
        guestChatsService
          .search(username)
          .then(({ chats, unnamed }) =>
            setFound((was) => (was?.username === username ? { username, chats, unnamed } : was)),
          )
          .catch(() => {});
    }
    // The button that opened the dialog is gone: say what happened where focus lands.
    requestAnimationFrame(() => status.current?.focus());
  };

  return (
    <div className="p-4 md:p-8 max-w-[1100px]">
      <div className="mb-4 md:mb-6">
        <h1 className="text-2xl font-bold text-gray-900">Privacy requests</h1>
        <p className="text-[13px] text-gray-500 mt-1">
          Delete a guest&apos;s Concierge chat when they ask by email.
        </p>
      </div>

      <section className="bg-white border border-gray-200 rounded-xl p-4 md:p-5">
        <h2 className="text-[13px] font-semibold text-gray-900">Concierge (Instagram)</h2>
        <form
          className="mt-3 flex flex-col sm:flex-row sm:items-end gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            void search();
          }}
        >
          <label className="flex-1 sm:max-w-sm">
            <span className="block text-[12px] font-medium text-gray-700 mb-1">
              Guest&apos;s Instagram username
            </span>
            <input
              type="text"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="@username"
              autoComplete="off"
              spellCheck={false}
              className="h-[38px] w-full rounded-lg border border-gray-300 px-3 text-sm text-gray-900 outline-none focus:border-gray-900"
            />
          </label>
          <button
            type="submit"
            disabled={searching}
            className="h-[38px] rounded-lg bg-gray-900 px-4 text-sm font-medium text-white hover:bg-gray-800 disabled:opacity-50"
          >
            {searching ? "Finding…" : "Find chats"}
          </button>
        </form>
        {error && (
          <p role="alert" className="mt-2 text-[12px] text-red-700">
            {error}
          </p>
        )}
      </section>

      {/* Always mounted, so screen readers announce what a deletion did. */}
      <div role="status" ref={status} tabIndex={-1} className="outline-none">
        {!canDelete && (
          <p className="mt-4 rounded-xl bg-amber-50 border border-amber-200 px-4 py-3 text-[13px] text-amber-900">
            Only platform admins can delete. Nothing was deleted.
          </p>
        )}
        {gone.map((chat) => (
          <div
            key={chat.conversationId}
            className="mt-4 rounded-xl bg-emerald-50 border border-emerald-200 px-4 py-3 text-[13px] text-emerald-900"
          >
            <p className="font-medium">
              {chat.already
                ? `The chat with ${chat.hotel} was already gone: nothing was left to delete.`
                : `Deleted. The chat with ${chat.hotel} has no guest details left.`}
            </p>
            <ul className="mt-1.5 list-disc pl-5 space-y-0.5">
              <li>{`Tell ${chat.hotel} that the guest's Concierge chat was deleted.`}</li>
              <li>Reply to the guest&apos;s email to confirm it is done.</li>
            </ul>
          </div>
        ))}
      </div>

      {found && (
        <section className="mt-4">
          {found.unnamed > 0 && (
            <p className="mb-3 text-[13px] text-amber-800 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2">
              {`${found.unnamed} open ${found.unnamed === 1 ? "chat has" : "chats have"} no Instagram username yet, so no search can find ${found.unnamed === 1 ? "it" : "them"}. If the number doesn't go down when you search again, ask the Concierge team.`}
            </p>
          )}
          {found.chats.length === 0 ? (
            <div className="bg-white border border-gray-200 rounded-xl p-6 text-[13px] text-gray-600">
              <p className="font-medium text-gray-900">{`No chat with @${found.username}.`}</p>
              {gone.length === 0 && (
                <p className="mt-1">
                  Check the spelling with the guest. Chats older than 12 months are anonymous
                  already, so there is nothing left to delete.
                </p>
              )}
            </div>
          ) : (
            <>
              <h2 className="mb-2 text-[13px] font-semibold text-gray-900">
                {`${found.chats.length} ${found.chats.length === 1 ? "chat" : "chats"} with @${found.username}`}
              </h2>
              <div className="bg-white border border-gray-200 rounded-xl overflow-x-auto">
                <table className="w-full min-w-[760px] text-[13px]">
                  <thead>
                    <tr className="border-b border-gray-200 bg-gray-50">
                      <Th>Hotel</Th>
                      <Th>Hotel&apos;s Instagram</Th>
                      <Th>Guest</Th>
                      <Th>Last message</Th>
                      <Th className="text-right">Messages</Th>
                      <Th>
                        <span className="sr-only">Actions</span>
                      </Th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-gray-100">
                    {found.chats.map((chat) => (
                      <tr key={chat.conversationId}>
                        <td className="px-4 py-3 font-medium text-gray-900">{hotelLabel(chat)}</td>
                        <td className="px-4 py-3 text-gray-700">
                          {chat.hotelAccount ? `@${chat.hotelAccount}` : "—"}
                        </td>
                        <td className="px-4 py-3 text-gray-700">{guestLabel(chat)}</td>
                        <td className="px-4 py-3 whitespace-nowrap text-gray-700">
                          {dayLabel(chat.lastGuestMessageAt)}
                        </td>
                        <td className="px-4 py-3 text-right text-gray-700">{chat.messages}</td>
                        <td className="px-4 py-3 text-right whitespace-nowrap">
                          {canDelete ? (
                            <button
                              type="button"
                              onClick={(event) => {
                                opener.current = event.currentTarget;
                                setDeleting(chat);
                              }}
                              aria-label={`Delete the chat with ${hotelLabel(chat)}`}
                              className="rounded-lg border border-red-200 bg-white px-3 py-1.5 text-[12px] font-medium text-red-700 hover:bg-red-50"
                            >
                              Delete…
                            </button>
                          ) : (
                            <span className="text-[12px] text-gray-500">
                              Only platform admins can delete
                            </span>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <p className="mt-2 text-[12px] text-gray-500">
                One row per hotel the guest wrote to. Pick the hotel named in the email.
              </p>
            </>
          )}
        </section>
      )}

      {deleting && (
        <DeleteGuestChatDialog
          key={deleting.conversationId}
          chat={deleting}
          onClose={close}
          onDone={(result) => finish(deleting, result)}
        />
      )}
    </div>
  );
}

function Th({ children, className = "" }: { children: React.ReactNode; className?: string }) {
  return (
    <th
      className={`whitespace-nowrap px-4 py-3 text-left font-medium text-[11px] text-gray-500 uppercase tracking-wider ${className}`}
    >
      {children}
    </th>
  );
}
