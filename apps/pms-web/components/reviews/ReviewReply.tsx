"use client";

import { SparklesIcon } from "@heroicons/react/24/outline";
import { useEffect, useId, useRef, useState } from "react";
import { useTranslation } from "@/lib/i18n";
import { ApiErrorResponse } from "@/services/api/client";
import {
  checkReviewReply,
  discardReviewReplyDraft,
  getPmsReview,
  submitReviewReply,
  type ReviewReplyDraft,
  type ReviewReplyStatus,
} from "@/services/api/pmsReviewsClient";

export function ReviewReply({
  propertyId,
  reviewId,
  initialStatus,
  aiDraft: initialAiDraft,
}: {
  propertyId: string;
  reviewId: string;
  initialStatus?: ReviewReplyStatus | null;
  /** VAY-2527: a response an AI app saved as a draft; the box opens with it, marked. */
  aiDraft?: ReviewReplyDraft | null;
}) {
  const { t } = useTranslation();
  const boxId = useId();
  const [status, setStatus] = useState<ReviewReplyStatus | null>(initialStatus ?? null);
  const [text, setText] = useState(initialAiDraft?.text ?? initialStatus?.draft ?? "");
  const [aiDraft, setAiDraft] = useState<ReviewReplyDraft | null>(initialAiDraft ?? null);
  // Emptying the box drops the AI mark; the draft itself waits until it is discarded or submitted.
  const [aiDraftDismissed, setAiDraftDismissed] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [checked, setChecked] = useState(false);
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);
  const opened = useRef(false);
  async function run(submit: boolean) {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    setNote(null);
    try {
      if (submit && aiDraft && !(await aiDraftStillWaits(aiDraft))) return;
      const result = submit
        ? await submitReviewReply(propertyId, reviewId, text)
        : await checkReviewReply(propertyId, reviewId);
      setStatus(result);
      setChecked(true);
      if (!submit && result.draft) setText((current) => current || result.draft!);
      // Submitted (vayada removed the draft), unless it was refused for a booking's details.
      if (submit && result.reason !== "booking_details") setAiDraft(null);
    } catch (error) {
      const denied = error instanceof ApiErrorResponse && [401, 403].includes(error.status);
      const invalid = error instanceof ApiErrorResponse && error.status === 400;
      setStatus({
        state: denied ? "unavailable" : invalid ? "failed" : submit ? "uncertain" : "unavailable",
        reason: denied ? "permission_required" : invalid ? "invalid_reply" : "provider_unreachable",
      });
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }
  /**
   * Before Submit: the AI draft may have been discarded or undone elsewhere. Its text then leaves
   * the box rather than going out unchecked; text a person wrote stays.
   */
  async function aiDraftStillWaits(draft: ReviewReplyDraft): Promise<boolean> {
    let now: ReviewReplyDraft | null | undefined;
    try {
      now = (await getPmsReview(propertyId, reviewId)).item.replyDraft;
    } catch {
      return true; // vayada checks the text itself while the draft waits.
    }
    if (now?.id === draft.id) return true;
    setAiDraft(null);
    if (text.trim() !== draft.text.trim()) return true;
    setText("");
    setNote("reviews.reply.aiDraftGone");
    return false;
  }
  async function discardAiDraft() {
    if (!aiDraft || pending.current) return;
    pending.current = true;
    setBusy(true);
    setNote(null);
    try {
      await discardReviewReplyDraft(propertyId, reviewId, aiDraft.id);
      setAiDraft(null);
      setText("");
    } catch (error) {
      if (error instanceof ApiErrorResponse && error.status === 404) {
        // Submitted or discarded elsewhere already.
        setAiDraft(null);
        setText("");
      } else setNote("reviews.reply.aiDraftDiscardFailed");
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }
  // A review with an AI draft opens its reply box at once, with the draft in it.
  useEffect(() => {
    if (!initialAiDraft || opened.current) return;
    opened.current = true;
    void run(false);
    // Once, on the first render with a draft.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const reasonKey = `reviews.reply.reason.${status?.reason}`;
  const reason = t(reasonKey);
  const editable = checked && (status?.state === "ready" || status?.state === "failed");
  const aiDraftInBox = aiDraft !== null && !aiDraftDismissed && text.trim() !== "";
  const statusKey = busy
    ? initialAiDraft && !checked
      ? "reviews.reply.checking"
      : "reviews.reply.submitting"
    : status?.reason === "booking_details"
      ? "reviews.reply.notSubmitted"
      : `reviews.reply.${status?.state}`;
  return (
    <div className="mt-4 border-t border-gray-100 pt-3">
      {!status ? (
        <button
          disabled={busy}
          onClick={() => void run(false)}
          className="text-sm font-medium text-teal-700 disabled:opacity-50"
        >
          {t(busy ? "reviews.reply.checking" : "reviews.reply.open")}
        </button>
      ) : (
        <>
          <p role="status" className="text-sm text-gray-700">
            {t(statusKey)}
          </p>
          {status.reason && (
            <p className="mt-1 text-sm text-gray-500">
              {reason === reasonKey ? t("reviews.reply.reason.provider_unreachable") : reason}
            </p>
          )}
          {status.state === "accepted" && !status.replyBody && status.draft && (
            <p className="mt-2 text-xs text-gray-500">{t("reviews.reply.submittedText")}</p>
          )}
          {(status.replyBody || (status.state === "accepted" && status.draft)) && (
            <p className="mt-2 whitespace-pre-wrap text-sm">{status.replyBody || status.draft}</p>
          )}
          {editable && (
            <form
              onSubmit={(event) => {
                event.preventDefault();
                void run(true);
              }}
              className="mt-3 space-y-2"
            >
              <div>
                <label htmlFor={boxId} className="block text-sm font-medium">
                  {t("reviews.reply.label")}
                </label>
                {aiDraftInBox && (
                  <div className="mt-1 flex flex-wrap items-center gap-x-2 text-[11px] font-medium text-violet-700">
                    <span>
                      <SparklesIcon className="mr-1 inline h-3.5 w-3.5" aria-hidden="true" />
                      {t("reviews.reply.aiDraftReview")}
                    </span>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void discardAiDraft()}
                      className="underline underline-offset-2 hover:text-violet-900 disabled:opacity-40"
                    >
                      {t("reviews.reply.aiDraftDiscard")}
                    </button>
                  </div>
                )}
                <textarea
                  id={boxId}
                  value={text}
                  onChange={(event) => {
                    setText(event.target.value);
                    if (aiDraft && !event.target.value.trim()) setAiDraftDismissed(true);
                  }}
                  required
                  maxLength={10000}
                  disabled={busy}
                  className="mt-1 block w-full rounded-lg border border-gray-300 p-3"
                  rows={4}
                />
              </div>
              <p className="text-xs text-gray-500">{t("reviews.reply.notice")}</p>
              <button
                disabled={busy || !text.trim()}
                type="submit"
                className="rounded-lg bg-teal-700 px-4 py-2 text-sm text-white disabled:opacity-50"
              >
                {t("reviews.reply.submit")}
              </button>
            </form>
          )}
          {note && (
            <p role="alert" className="mt-2 text-sm text-amber-700">
              {t(note)}
            </p>
          )}
          {["uncertain", "unavailable"].includes(status.state) && text && (
            <p className="mt-2 whitespace-pre-wrap text-sm text-gray-500">{text}</p>
          )}
          {(["uncertain", "unavailable"].includes(status.state) ||
            (status.state === "failed" && !checked)) && (
            <button
              disabled={busy}
              onClick={() => void run(false)}
              className="mt-2 text-sm font-medium text-teal-700 disabled:opacity-50"
            >
              {t("reviews.reply.check")}
            </button>
          )}
        </>
      )}
    </div>
  );
}
