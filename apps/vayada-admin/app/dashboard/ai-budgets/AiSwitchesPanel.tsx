"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { problemOf } from "@/services/api/aiBudgets";
import {
  accountSwitches,
  aiSwitchesService,
  stateLabel,
  SURFACE_LABEL,
  SURFACE_NOTE,
  SURFACES,
  surfaceSwitch,
  type AiSwitch,
  type AiSwitchState,
} from "@/services/api/aiSwitches";
import { AiSwitchDialog, type SwitchTarget } from "./AiSwitchDialog";

/**
 * VAY-2510: staff's AI switches, above the budgets. All AI, AI apps (MCP) and the in-app
 * assistant for every account, then each account's own switches (off, or on the test list).
 */
export function AiSwitchesPanel({
  accounts,
  onNotice,
}: {
  accounts: readonly { organizationId: string; name: string }[];
  onNotice: (message: string) => void;
}) {
  const [switches, setSwitches] = useState<AiSwitch[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState<SwitchTarget | null>(null);
  const opener = useRef<HTMLButtonElement | null>(null);

  const load = useCallback(() => {
    setError(null);
    aiSwitchesService
      .list()
      .then((result) => setSwitches(result.switches))
      .catch((failure) => {
        const problem = problemOf(failure);
        setError(
          problem.status === 403 ? "AI switches need vayada staff access." : problem.message,
        );
      });
  }, []);
  useEffect(load, [load]);

  const open = (target: SwitchTarget, button: HTMLButtonElement) => {
    opener.current = button;
    setEditing(target);
  };
  const close = () => {
    setEditing(null);
    opener.current?.focus();
  };
  const own = switches ? accountSwitches(switches) : [];

  return (
    <section aria-labelledby="ai-switches-title" className="mb-6 md:mb-8">
      <div className="mb-3 flex flex-col gap-1 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h2 id="ai-switches-title" className="text-base font-semibold text-gray-900">
            AI switches
          </h2>
          <p className="text-[12px] text-gray-500">
            A change reaches every server within 10 seconds. The server settings still decide
            whether a feature exists at all.
          </p>
        </div>
        <button
          type="button"
          disabled={!switches}
          onClick={(event) => open({ kind: "account", current: null }, event.currentTarget)}
          className="self-start whitespace-nowrap rounded-lg border border-gray-300 bg-white px-3 py-1.5 text-[12px] font-medium text-gray-700 hover:bg-gray-50 disabled:opacity-40 sm:self-auto"
        >
          Add an account switch
        </button>
      </div>

      {error && (
        <p
          role="alert"
          className="mb-3 rounded-xl bg-red-50 border border-red-200 px-4 py-2.5 text-[12px] text-red-700"
        >
          {`Couldn't load the AI switches: ${error}`}
        </p>
      )}

      {!switches ? (
        !error && <div className="animate-pulse h-28 bg-gray-100 rounded-xl" />
      ) : (
        <>
          <ul className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            {SURFACES.map((surface) => {
              const current = surfaceSwitch(switches, surface);
              return (
                <li
                  key={surface}
                  className="min-w-0 rounded-xl border border-gray-200 bg-white px-4 py-3.5"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <p className="text-[13px] font-semibold text-gray-900">
                        {SURFACE_LABEL[surface]}
                      </p>
                      <p className="text-[11px] text-gray-500">{SURFACE_NOTE[surface]}</p>
                    </div>
                    <StateTag state={current.state} forAccount={false} />
                  </div>
                  <p className="mt-2 line-clamp-2 text-[12px] text-gray-600">{current.reason}</p>
                  <button
                    type="button"
                    onClick={(event) => open({ kind: "surface", current }, event.currentTarget)}
                    aria-label={`Change ${SURFACE_LABEL[surface]} for every account`}
                    className="mt-3 rounded-lg border border-gray-300 bg-white px-3 py-1.5 text-[12px] font-medium text-gray-700 hover:bg-gray-50"
                  >
                    Change
                  </button>
                </li>
              );
            })}
          </ul>

          {own.length > 0 && (
            <ul className="mt-3 divide-y divide-gray-100 rounded-xl border border-gray-200 bg-white">
              {own.map((item) => (
                <li
                  key={`${item.organizationId}:${item.surface}`}
                  className="flex flex-col gap-2 px-4 py-3 sm:flex-row sm:items-center sm:justify-between"
                >
                  <div className="min-w-0">
                    <p className="flex flex-wrap items-center gap-2 text-[13px]">
                      <span className="font-medium text-gray-900">{item.accountName}</span>
                      <span className="text-gray-500">{SURFACE_LABEL[item.surface]}</span>
                      <StateTag state={item.state} forAccount />
                    </p>
                    <p className="truncate text-[12px] text-gray-500">{item.reason}</p>
                  </div>
                  <button
                    type="button"
                    onClick={(event) =>
                      open({ kind: "account", current: item }, event.currentTarget)
                    }
                    aria-label={`Change ${SURFACE_LABEL[item.surface]} for ${item.accountName}`}
                    className="self-start whitespace-nowrap rounded-lg border border-gray-300 bg-white px-3 py-1.5 text-[12px] font-medium text-gray-700 hover:bg-gray-50 sm:self-auto"
                  >
                    Change
                  </button>
                </li>
              ))}
            </ul>
          )}
        </>
      )}

      {editing && (
        <AiSwitchDialog
          target={editing}
          accounts={accounts}
          onClose={close}
          onSaved={(next, message) => {
            setSwitches(next);
            close();
            onNotice(message);
          }}
        />
      )}
    </section>
  );
}

function StateTag({ state, forAccount }: { state: AiSwitchState; forAccount: boolean }) {
  const tone =
    state === "on"
      ? "bg-emerald-50 text-emerald-700"
      : state === "off"
        ? "bg-red-50 text-red-700"
        : "bg-amber-50 text-amber-800";
  return (
    <span className={`shrink-0 rounded-full px-2 py-0.5 text-[11px] font-medium ${tone}`}>
      {stateLabel(state, forAccount)}
    </span>
  );
}
