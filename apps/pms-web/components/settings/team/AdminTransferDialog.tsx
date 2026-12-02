"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import Modal from "@/components/Modal";
import { useTranslation } from "@/lib/i18n";
import {
  AdminTransferHttpError,
  confirmAdminTransferWithPassword,
  startAdminTransfer,
  type AdminTransferRequest,
} from "@/services/auth/adminTransfer";
import { getAuthSessionUser } from "@/services/auth/sessionStore";
import {
  getPmsAccountAdmins,
  getPmsStaffAccess,
  type PmsStaffMember,
  type PmsTeamRole,
} from "@/services/api/pmsStaffClient";

/**
 * Transfer the account admin: step 1 picks the new admin and your role after; step 2 is our own
 * "Confirm it's you" (VAY-2511 board, VAY-2512), with the password of your own login or Google.
 * WorkOS's hosted page is no longer used, so the Login URI for AI apps can be set.
 */
/** The footer's "Confirm and transfer" submits this form, so Enter in the password field does too. */
const CONFIRM_FORM = "admin-transfer-confirm";

export default function AdminTransferDialog({
  actorMembershipId,
  members,
  roles,
  onClose,
  onVerified,
}: {
  actorMembershipId: string;
  members: PmsStaffMember[];
  roles: PmsTeamRole[];
  onClose: () => void;
  /** The password was confirmed: the page completes the waiting transfer. */
  onVerified: () => void;
}) {
  const { t } = useTranslation();
  const candidates = useMemo(
    () => members.filter((member) => member.status === "active" && member.id !== actorMembershipId),
    [actorMembershipId, members],
  );
  const formerRoles = useMemo(
    () => roles.filter((role) => ["staff", "housekeeping"].includes(role.securityClass)),
    [roles],
  );
  const defaultRole = formerRoles.find((role) => role.presetKey === "agency_manager")?.id ?? "";
  const [targetMembershipId, setTargetMembershipId] = useState("");
  const [formerRoleId, setFormerRoleId] = useState(defaultRole);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [transfer, setTransfer] = useState<AdminTransferRequest | null>(null);
  const [password, setPassword] = useState("");
  const passwordInput = useRef<HTMLInputElement>(null);
  // After a refused password the field is empty again: put the cursor back in it.
  useEffect(() => {
    if (error) passwordInput.current?.focus();
  }, [error]);
  const selectedRole = formerRoles.find((role) => role.id === formerRoleId);
  const target = candidates.find((candidate) => candidate.id === targetMembershipId);
  const email = getAuthSessionUser()?.email ?? "";

  async function prepare() {
    if (!targetMembershipId || !selectedRole || busy) return;
    setBusy(true);
    setError("");
    try {
      const [account, targetAccess] = await Promise.all([
        getPmsAccountAdmins(),
        getPmsStaffAccess(targetMembershipId),
      ]);
      const actor = account.admins.find(
        (admin) =>
          account.actorMembershipId === actorMembershipId &&
          admin.membershipId === actorMembershipId &&
          admin.active &&
          admin.roleKey === "hotel_owner",
      );
      if (!actor) throw new Error("Account admin changed");
      setTransfer({
        targetMembershipId,
        expectedActorRevision: actor.revision,
        expectedTargetRevision: targetAccess.revision,
        formerAdmin: {
          roleDefinitionId: selectedRole.id,
          expectedRoleRevision: selectedRole.revision,
          propertyAccessMode: "all",
          propertyIds: [],
          permissionOverrides: { grant: [], deny: [] },
          productAccess: { pms: true, booking: true },
        },
      });
    } catch {
      setError(t("settings.team.adminTransferError"));
    }
    setBusy(false);
  }

  function confirmFailure(failure: unknown): string {
    if (!(failure instanceof AdminTransferHttpError)) return t("settings.team.confirmUnavailable");
    switch (failure.message) {
      case "invalid_credentials":
        if (failure.triesLeft === undefined) return t("settings.team.confirmWrongPasswordPlain");
        // The last wrong password starts the pause already.
        if (failure.triesLeft <= 0) return t("settings.team.confirmTooManyTries");
        return t(
          failure.triesLeft === 1
            ? "settings.team.confirmWrongPasswordOneLeft"
            : "settings.team.confirmWrongPassword",
          { count: String(failure.triesLeft) },
        );
      case "too_many_attempts":
        return t("settings.team.confirmTooManyTries");
      case "method_unavailable":
        return t("settings.team.confirmUseGoogle");
      case "stale_transfer":
        return t("settings.team.confirmTeamChanged");
      case "invalid_password":
        return t("settings.team.confirmWrongPasswordPlain");
      default:
        return failure.status >= 500
          ? t("settings.team.confirmUnavailable")
          : t("settings.team.adminTransferError");
    }
  }

  async function confirmWithPassword() {
    if (!transfer || !password || busy) return;
    setBusy(true);
    setError("");
    try {
      await confirmAdminTransferWithPassword(transfer, password);
      onVerified();
    } catch (failure) {
      setError(confirmFailure(failure));
      setPassword("");
      // The team changed meanwhile: back to the first step to pick again.
      if (failure instanceof AdminTransferHttpError && failure.message === "stale_transfer")
        setTransfer(null);
      setBusy(false);
    }
  }

  async function confirmWithGoogle() {
    if (!transfer || busy) return;
    setBusy(true);
    setError("");
    try {
      await startAdminTransfer(transfer);
    } catch (failure) {
      setError(confirmFailure(failure));
      setBusy(false);
    }
  }

  const cancel = (
    <button
      type="button"
      disabled={busy}
      onClick={onClose}
      className="rounded-lg border border-gray-300 px-4 py-2 text-sm"
    >
      {t("common.cancel")}
    </button>
  );
  const errorBox = error && (
    <p role="alert" className="mt-4 rounded-lg bg-red-50 p-3 text-sm text-red-700">
      {error}
    </p>
  );

  if (transfer)
    return (
      <Modal
        ariaLabel={t("settings.team.confirmTitle")}
        onClose={() => {
          if (!busy) onClose();
        }}
        footer={
          <div className="flex justify-end gap-3">
            {cancel}
            <button
              type="submit"
              form={CONFIRM_FORM}
              disabled={busy || !password}
              className="rounded-lg bg-primary-600 px-4 py-2 text-sm font-medium text-white disabled:opacity-50"
            >
              {t("settings.team.confirmAndTransfer")}
            </button>
          </div>
        }
      >
        <p className="text-xs font-medium text-gray-500">{t("settings.team.confirmStep")}</p>
        <h2 className="mt-1 text-lg font-semibold text-gray-900">
          {t("settings.team.confirmTitle")}
        </h2>
        <p className="mt-2 text-sm text-gray-600">
          {t("settings.team.confirmDescription", {
            name: target?.name || target?.email || "",
          })}
        </p>
        {errorBox}
        <form
          id={CONFIRM_FORM}
          className="mt-5 space-y-4"
          onSubmit={(event) => {
            event.preventDefault();
            void confirmWithPassword();
          }}
        >
          <label className="block text-sm font-medium text-gray-900">
            {t("settings.team.confirmEmail")}
            <input
              type="email"
              value={email}
              readOnly
              autoComplete="username"
              className="mt-1 block w-full rounded-lg border border-gray-200 bg-gray-50 p-2 text-gray-600"
            />
          </label>
          <label className="block text-sm font-medium text-gray-900">
            {t("settings.team.confirmPassword")}
            <input
              type="password"
              value={password}
              disabled={busy}
              ref={passwordInput}
              autoFocus
              autoComplete="current-password"
              onChange={(event) => setPassword(event.target.value)}
              className="mt-1 block w-full rounded-lg border border-gray-300 p-2"
            />
          </label>
        </form>
        <div className="mt-4 flex items-center gap-3 text-xs text-gray-500">
          <span className="h-px flex-1 bg-gray-200" />
          {t("settings.team.confirmOr")}
          <span className="h-px flex-1 bg-gray-200" />
        </div>
        <button
          type="button"
          disabled={busy}
          onClick={() => void confirmWithGoogle()}
          className="mt-4 flex w-full items-center justify-center gap-2 rounded-lg border border-gray-300 px-4 py-2 text-sm font-medium text-gray-700 disabled:opacity-50"
        >
          {t("settings.team.confirmWithGoogle")}
        </button>
        <p className="mt-3 text-xs text-gray-500">
          {t("settings.team.confirmFootnote", { email })}
        </p>
      </Modal>
    );

  return (
    <Modal
      ariaLabel={t("settings.team.transferAdmin")}
      onClose={() => {
        if (!busy) onClose();
      }}
      footer={
        <div className="flex justify-end gap-3">
          {cancel}
          <button
            type="button"
            disabled={busy || !targetMembershipId || !selectedRole}
            onClick={() => void prepare()}
            className="rounded-lg bg-primary-600 px-4 py-2 text-sm font-medium text-white disabled:opacity-50"
          >
            {t("settings.team.continueSecurely")}
          </button>
        </div>
      }
    >
      <h2 className="text-lg font-semibold text-gray-900">{t("settings.team.transferAdmin")}</h2>
      <p className="mt-2 text-sm text-gray-600">{t("settings.team.adminTransferDescription")}</p>
      {errorBox}
      {candidates.length === 0 ? (
        <p role="status" className="mt-4 rounded-lg bg-amber-50 p-3 text-sm text-amber-900">
          {t("settings.team.adminTransferNoCandidates")}
        </p>
      ) : (
        <div className="mt-5 space-y-4">
          <label className="block text-sm font-medium text-gray-900">
            {t("settings.team.newAccountAdmin")}
            <select
              value={targetMembershipId}
              disabled={busy}
              onChange={(event) => setTargetMembershipId(event.target.value)}
              className="mt-1 block w-full rounded-lg border border-gray-300 p-2"
            >
              <option value="">{t("settings.team.selectNewAccountAdmin")}</option>
              {candidates.map((candidate) => (
                <option key={candidate.id} value={candidate.id}>
                  {candidate.name || candidate.email} · {candidate.email}
                </option>
              ))}
            </select>
          </label>
          <label className="block text-sm font-medium text-gray-900">
            {t("settings.team.yourRoleAfterTransfer")}
            <select
              value={formerRoleId}
              disabled={busy}
              onChange={(event) => setFormerRoleId(event.target.value)}
              className="mt-1 block w-full rounded-lg border border-gray-300 p-2"
            >
              <option value="">{t("settings.team.selectRole")}</option>
              {formerRoles.map((role) => (
                <option key={role.id} value={role.id}>
                  {role.name}
                </option>
              ))}
            </select>
          </label>
          <p className="rounded-lg bg-gray-50 p-3 text-sm text-gray-600">
            {t("settings.team.adminTransferAccessSummary")}
          </p>
          <p className="text-sm text-gray-600">{t("settings.team.adminTransferReauth")}</p>
        </div>
      )}
    </Modal>
  );
}
