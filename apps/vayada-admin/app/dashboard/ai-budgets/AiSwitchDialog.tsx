"use client";

import { useEffect, useId, useState } from "react";
import { problemOf } from "@/services/api/aiBudgets";
import {
  aiSwitchesService,
  stateLabel,
  SURFACE_LABEL,
  SURFACES,
  type AiSwitch,
  type AiSwitchState,
  type AiSwitchSurface,
} from "@/services/api/aiSwitches";

export type SwitchTarget =
  /** The switch for every account on one surface. */
  | { kind: "surface"; current: AiSwitch }
  /** One account's switch: an existing one to change or remove, or a new one. */
  | { kind: "account"; current: AiSwitch | null };

const SURFACE_STATES: readonly AiSwitchState[] = ["on", "listed", "off"];
const ACCOUNT_STATES: readonly AiSwitchState[] = ["off", "listed"];

const STATE_HELP: Record<"surface" | "account", Record<AiSwitchState, string>> = {
  surface: {
    on: "Every hotel account, except accounts switched off below.",
    listed: "Only the accounts on the list below (the test-accounts gate).",
    off: "No hotel account. The owner's own settings stay as they are.",
  },
  account: {
    on: "",
    off: "This account's AI is off here, whatever the switch for every account says.",
    listed: "On the list when the switch for every account is “Only listed accounts”.",
  },
};

/** VAY-2510: staff change one AI switch. Every change needs a reason; the server keeps it with
 * the staff member's name in the audit log. */
export function AiSwitchDialog({
  target,
  accounts,
  onClose,
  onSaved,
}: {
  target: SwitchTarget;
  /** Hotel accounts to pick from for a new account switch. */
  accounts: readonly { organizationId: string; name: string }[];
  onClose: () => void;
  onSaved: (switches: AiSwitch[], message: string) => void;
}) {
  const id = useId();
  const titleId = `${id}-title`;
  const current = target.current;
  const forAccount = target.kind === "account";
  const [surface, setSurface] = useState<AiSwitchSurface>(current?.surface ?? "mcp");
  const [organizationId, setOrganizationId] = useState(current?.organizationId ?? "");
  const [state, setState] = useState<AiSwitchState>(
    current?.state ?? (forAccount ? "listed" : "on"),
  );
  const [reason, setReason] = useState("");
  const [saving, setSaving] = useState<"save" | "remove" | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !saving) onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose, saving]);

  const accountName =
    current?.accountName ?? accounts.find((a) => a.organizationId === organizationId)?.name;
  const ready = reason.trim() !== "" && (!forAccount || organizationId !== "");
  const title = forAccount
    ? current
      ? `${SURFACE_LABEL[current.surface]} for ${current.accountName ?? "this account"}`
      : "Add an account switch"
    : `${SURFACE_LABEL[surface]} for every account`;

  const save = async (remove: boolean) => {
    if (!ready || saving) return;
    setSaving(remove ? "remove" : "save");
    setError(null);
    try {
      const { switches } = await aiSwitchesService.set({
        surface,
        organizationId: forAccount ? organizationId : null,
        state: remove ? null : state,
        reason: reason.trim(),
      });
      const who = forAccount ? (accountName ?? "The account") : "Every account";
      onSaved(
        switches,
        remove
          ? `${who} follows the ${SURFACE_LABEL[surface]} switch for every account again.`
          : `${who}: ${SURFACE_LABEL[surface]} is now “${stateLabel(state, forAccount)}”. It takes effect within 10 seconds.`,
      );
    } catch (failure) {
      const problem = problemOf(failure);
      setError(
        problem.status === 403
          ? "Changing AI switches needs vayada admin access."
          : problem.code === "hotel_account_not_found"
            ? "This is no longer a hotel account. Close this and reload the page."
            : problem.code === "invalid_ai_switch"
              ? "Pick a state and enter a reason."
              : problem.message,
      );
      setSaving(null);
    }
  };

  const states = forAccount ? ACCOUNT_STATES : SURFACE_STATES;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-gray-950/50 p-4">
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        className="max-h-[90vh] w-full max-w-[520px] overflow-y-auto rounded-xl bg-white shadow-xl"
      >
        <div className="border-b border-gray-200 px-6 py-5">
          <h2 id={titleId} className="text-lg font-semibold text-gray-900">
            {title}
          </h2>
          {current && current.updatedAt && (
            <p className="mt-1 text-sm text-gray-500">
              {`Now “${stateLabel(current.state, forAccount)}”: ${current.reason}`}
            </p>
          )}
        </div>

        <form
          className="space-y-4 px-6 py-5"
          onSubmit={(event) => {
            event.preventDefault();
            void save(false);
          }}
        >
          {forAccount && !current && (
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <label className="space-y-1.5">
                <span className="block text-sm font-medium text-gray-700">Hotel account</span>
                <select
                  value={organizationId}
                  onChange={(event) => setOrganizationId(event.target.value)}
                  className="h-[38px] w-full rounded-lg border border-gray-300 bg-white px-2.5 text-sm text-gray-900 outline-none focus:border-gray-900"
                >
                  <option value="">Choose…</option>
                  {accounts.map((account) => (
                    <option key={account.organizationId} value={account.organizationId}>
                      {account.name}
                    </option>
                  ))}
                </select>
              </label>
              <label className="space-y-1.5">
                <span className="block text-sm font-medium text-gray-700">Applies to</span>
                <select
                  value={surface}
                  onChange={(event) => setSurface(event.target.value as AiSwitchSurface)}
                  className="h-[38px] w-full rounded-lg border border-gray-300 bg-white px-2.5 text-sm text-gray-900 outline-none focus:border-gray-900"
                >
                  {SURFACES.map((option) => (
                    <option key={option} value={option}>
                      {SURFACE_LABEL[option]}
                    </option>
                  ))}
                </select>
              </label>
            </div>
          )}

          <fieldset className="space-y-2.5">
            <legend className="sr-only">State</legend>
            {states.map((option) => (
              <label
                key={option}
                className={`flex gap-3 rounded-[10px] px-4 py-3 cursor-pointer ${
                  state === option ? "border-[1.5px] border-gray-900" : "border border-gray-200"
                }`}
              >
                <input
                  type="radio"
                  name="ai-switch-state"
                  checked={state === option}
                  onChange={() => setState(option)}
                  aria-describedby={`${id}-${option}-help`}
                  className="mt-0.5 h-4 w-4 shrink-0 accent-gray-900"
                />
                <span className="flex-1 space-y-0.5">
                  <span className="block text-sm font-semibold text-gray-900">
                    {stateLabel(option, forAccount)}
                  </span>
                  <span id={`${id}-${option}-help`} className="block text-[12px] text-gray-500">
                    {STATE_HELP[target.kind][option]}
                  </span>
                </span>
              </label>
            ))}
          </fieldset>

          <div className="space-y-1.5">
            <label htmlFor={`${id}-reason`} className="block text-sm font-medium text-gray-700">
              Reason
            </label>
            <textarea
              id={`${id}-reason`}
              required
              rows={3}
              maxLength={500}
              value={reason}
              aria-describedby={`${id}-reason-help`}
              onChange={(event) => setReason(event.target.value)}
              className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm text-gray-900 outline-none focus:border-gray-900"
            />
            <p id={`${id}-reason-help`} className="text-[12px] text-gray-500">
              Required. Saved with your name in the audit log; hotels don&apos;t see it.
            </p>
          </div>

          <p className="rounded-lg bg-gray-50 px-3 py-2.5 text-[12px] text-gray-600">
            Takes effect within 10 seconds, without a deploy. A question or AI call already running
            finishes.
          </p>

          {error && (
            <p role="alert" className="rounded-lg bg-red-50 p-3 text-sm text-red-700">
              {error}
            </p>
          )}
        </form>

        <div className="flex flex-wrap justify-end gap-3 border-t border-gray-200 px-6 py-4">
          {forAccount && current && (
            <button
              type="button"
              onClick={() => void save(true)}
              disabled={!ready || saving !== null}
              className="mr-auto rounded-lg border border-gray-300 bg-white px-4 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50 disabled:opacity-40"
            >
              {saving === "remove" ? "Removing…" : "Remove switch"}
            </button>
          )}
          <button
            type="button"
            onClick={onClose}
            disabled={saving !== null}
            className="rounded-lg border border-gray-300 bg-white px-4 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50 disabled:opacity-50"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={() => void save(false)}
            disabled={!ready || saving !== null}
            className="rounded-lg bg-gray-900 px-4 py-2 text-sm font-medium text-white hover:bg-gray-800 disabled:opacity-40"
          >
            {saving === "save" ? "Saving…" : "Save switch"}
          </button>
        </div>
      </div>
    </div>
  );
}
