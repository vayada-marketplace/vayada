import type { ReactNode } from "react";

/**
 * A booking step's message box (VAY-2195): red when something failed, amber when the guest needs
 * to check something. Its title says what happened, the line under it what to do or what it
 * means; an action can carry on from there. Shared by the steps, the card payment and Confirm
 * (VAY-2164).
 */
export default function BookingNotice({
  tone,
  title,
  children,
  action,
}: {
  tone: "amber" | "red";
  title: string;
  children?: ReactNode;
  action?: { label: string; onClick: () => void };
}) {
  return (
    <div
      role="alert"
      className={`p-4 border rounded-xl text-sm ${
        tone === "amber"
          ? "bg-amber-50 border-amber-200 text-amber-800"
          : "bg-red-50 border-red-200 text-red-700"
      }`}
    >
      <p className="font-semibold">{title}</p>
      {children && <p className="mt-1">{children}</p>}
      {action && (
        <button
          type="button"
          className="mt-3 rounded-lg bg-primary-600 px-4 py-2 font-semibold text-white"
          onClick={action.onClick}
        >
          {action.label}
        </button>
      )}
    </div>
  );
}
