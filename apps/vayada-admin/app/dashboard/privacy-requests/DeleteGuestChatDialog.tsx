"use client";

import { useEffect, useId, useRef, useState } from "react";
import { problemOf } from "@/services/api/aiBudgets";
import {
  guestChatsService,
  hotelLabel,
  messagesGone,
  type GuestChat,
} from "@/services/api/conciergeGuestChats";

export type DeleteResult = "deleted" | "gone" | "not_allowed";

/**
 * VAY-2553: one dialog that says what goes, what stays, and that it can't be undone. A native
 * modal dialog: focus stays inside, the page behind it can't be reached, Escape cancels.
 */
export function DeleteGuestChatDialog({
  chat,
  onClose,
  onDone,
}: {
  chat: GuestChat;
  onClose: () => void;
  onDone: (result: DeleteResult) => void;
}) {
  const id = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const [deleting, setDeleting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const element = dialog.current;
    if (element && !element.open) element.showModal();
    return () => element?.close();
  }, []);

  const remove = async () => {
    if (deleting) return;
    setDeleting(true);
    setError(null);
    try {
      await guestChatsService.delete(chat.conversationId);
      onDone("deleted");
    } catch (failure) {
      const problem = problemOf(failure);
      if (problem.status === 403) return onDone("not_allowed");
      if (problem.code === "guest_chat_not_found") return onDone("gone");
      // The answer may have been lost after the server deleted it: trying again is safe.
      setError("The chat may not have been deleted. Try again.");
      setDeleting(false);
    }
  };

  const hotel = hotelLabel(chat);
  return (
    <dialog
      ref={dialog}
      role="alertdialog"
      aria-labelledby={`${id}-title`}
      aria-describedby={`${id}-body`}
      onCancel={(event) => {
        event.preventDefault();
        if (!deleting) onClose();
      }}
      className="w-full max-w-[480px] rounded-xl bg-white p-0 shadow-xl backdrop:bg-gray-950/50"
    >
      <div className="space-y-3 px-6 py-5 text-sm text-gray-700">
        <h2 id={`${id}-title`} className="text-lg font-semibold text-gray-900">
          {`Delete @${chat.guestUsername}'s chat with ${hotel}?`}
        </h2>
        <div id={`${id}-body`} className="space-y-3">
          <p className="font-medium text-gray-900">This deletes now:</p>
          <ul className="list-disc space-y-1 pl-5">
            <li>{`${messagesGone(chat.messages)}, and translations or summaries made in the Inbox`}</li>
            <li>the guest&apos;s Instagram ID, name and username</li>
            <li>what Concierge noted about the request</li>
          </ul>
          <p>
            The chat keeps its place in the hotel&apos;s numbers, without the guest&apos;s details.
            The messages stay in Instagram itself.
          </p>
          <p className="font-medium text-red-700">This can&apos;t be undone.</p>
        </div>
        {error && (
          <p role="alert" className="text-[12px] text-red-700">
            {error}
          </p>
        )}
      </div>
      <div className="flex justify-end gap-2 border-t border-gray-200 px-6 py-4">
        <button
          type="button"
          autoFocus
          onClick={onClose}
          disabled={deleting}
          className="rounded-lg border border-gray-300 bg-white px-4 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50 disabled:opacity-50"
        >
          Cancel
        </button>
        <button
          type="button"
          onClick={() => void remove()}
          disabled={deleting}
          className="rounded-lg bg-red-600 px-4 py-2 text-sm font-medium text-white hover:bg-red-700 disabled:opacity-50"
        >
          {deleting ? "Deleting…" : "Delete chat"}
        </button>
      </div>
    </dialog>
  );
}
