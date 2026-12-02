import React from "react";
import { act, create } from "react-test-renderer";
import { beforeEach, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({
  access: vi.fn(),
  admins: vi.fn(),
  start: vi.fn(),
  password: vi.fn(),
}));
vi.mock("@/services/api/pmsStaffClient", async (original) => ({
  ...(await original<object>()),
  getPmsStaffAccess: api.access,
  getPmsAccountAdmins: api.admins,
}));
vi.mock("@/services/auth/adminTransfer", async (original) => ({
  ...(await original<object>()),
  startAdminTransfer: api.start,
  confirmAdminTransferWithPassword: api.password,
}));
vi.mock("@/services/auth/sessionStore", async (original) => ({
  ...(await original<object>()),
  getAuthSessionUser: () => ({ email: "owner@example.test" }),
}));
vi.mock("@/components/Modal", () => ({
  default: ({ children, footer }: { children: React.ReactNode; footer: React.ReactNode }) => (
    <div>
      {children}
      {footer}
    </div>
  ),
}));

import AdminTransferDialog from "./AdminTransferDialog";

beforeEach(() => {
  vi.clearAllMocks();
  api.access.mockImplementation(async (id: string) => ({
    revision: "b".repeat(64),
  }));
  api.admins.mockResolvedValue({
    actorMembershipId: "actor",
    admins: [
      {
        membershipId: "actor",
        roleKey: "hotel_owner",
        active: true,
        revision: "a".repeat(64),
      },
    ],
  });
  api.start.mockResolvedValue(undefined);
  api.password.mockResolvedValue(undefined);
});

const transfer = {
  targetMembershipId: "target",
  expectedActorRevision: "a".repeat(64),
  expectedTargetRevision: "b".repeat(64),
  formerAdmin: {
    roleDefinitionId: "role",
    expectedRoleRevision: "7",
    propertyAccessMode: "all",
    propertyIds: [],
    permissionOverrides: { grant: [], deny: [] },
    productAccess: { pms: true, booking: true },
  },
};

const button = (view: ReturnType<typeof create>, label: string) =>
  view.root.findAllByType("button").find((candidate) => candidate.children.includes(label))!;

/** "Confirm and transfer" and Enter both submit the password form. */
const submitPassword = (view: ReturnType<typeof create>) =>
  view.root.findByType("form").props.onSubmit({ preventDefault: () => undefined });

/** Step 1: pick the new admin and continue to "Confirm it's you". */
async function openConfirmStep(onVerified = vi.fn()) {
  const view = create(
    <AdminTransferDialog
      actorMembershipId="actor"
      members={[
        {
          id: "actor",
          name: "Current owner",
          email: "owner@example.test",
          roleKey: "hotel_manager",
          propertyIds: [],
          status: "active",
          lastActiveAt: null,
        },
        {
          id: "target",
          name: "New owner",
          email: "new@example.test",
          roleKey: "front_desk",
          propertyIds: [],
          status: "active",
          lastActiveAt: null,
        },
      ]}
      roles={[
        {
          id: "role",
          name: "Agency manager",
          description: "",
          revision: "7",
          securityClass: "staff",
          baseRoleKey: "hotel_manager",
          presetKey: "agency_manager",
          defaultPermissions: [],
          allowedPermissions: [],
          immutable: false,
          memberCount: 0,
          invitationCount: 0,
        },
      ]}
      onClose={vi.fn()}
      onVerified={onVerified}
    />,
  );
  await act(async () => {
    view.root.findAllByType("select")[0]!.props.onChange({ target: { value: "target" } });
  });
  await act(async () => {
    await button(view, "Continue").props.onClick();
  });
  return { view, onVerified };
}

it("captures fresh actor and target revisions, then asks to confirm it's you", async () => {
  const { view } = await openConfirmStep();
  expect(api.admins).toHaveBeenCalledOnce();
  expect(api.access.mock.calls).toEqual([["target"]]);
  expect(api.start).not.toHaveBeenCalled();
  const text = JSON.stringify(view.toJSON());
  expect(text).toContain("Confirm it's you");
  expect(text).toContain("You're making New owner the account admin.");
  expect(view.root.findAllByType("input")[0]!.props).toMatchObject({
    value: "owner@example.test",
    readOnly: true,
  });
  view.unmount();
});

it("confirms with the password and hands the waiting transfer to the page", async () => {
  const { view, onVerified } = await openConfirmStep();
  await act(async () => {
    view.root.findAllByType("input")[1]!.props.onChange({ target: { value: "secret" } });
  });
  await act(async () => {
    await submitPassword(view);
  });
  expect(api.password).toHaveBeenCalledWith(transfer, "secret");
  expect(onVerified).toHaveBeenCalledOnce();
  view.unmount();
});

it("says how many tries are left after a wrong password, and offers Google", async () => {
  const { AdminTransferHttpError } = await import("@/services/auth/adminTransfer");
  api.password.mockRejectedValueOnce(new AdminTransferHttpError(401, "invalid_credentials", 4));
  const { view, onVerified } = await openConfirmStep();
  await act(async () => {
    view.root.findAllByType("input")[1]!.props.onChange({ target: { value: "wrong" } });
  });
  await act(async () => {
    await submitPassword(view);
  });
  expect(onVerified).not.toHaveBeenCalled();
  expect(view.root.findByProps({ role: "alert" }).children.join("")).toContain("4 tries left");
  expect(view.root.findAllByType("input")[1]!.props.value).toBe("");
  await act(async () => {
    await button(view, "Confirm with Google").props.onClick();
  });
  expect(api.start).toHaveBeenCalledWith(transfer);
  view.unmount();
});

it("says the pause started after the last wrong password, and 1 try in the singular", async () => {
  const { AdminTransferHttpError } = await import("@/services/auth/adminTransfer");
  api.password
    .mockRejectedValueOnce(new AdminTransferHttpError(401, "invalid_credentials", 1))
    .mockRejectedValueOnce(new AdminTransferHttpError(401, "invalid_credentials", 0));
  const { view } = await openConfirmStep();
  const alert = () => view.root.findByProps({ role: "alert" }).children.join("");
  for (const expected of ["1 try left", "Too many tries."]) {
    await act(async () => {
      view.root.findAllByType("input")[1]!.props.onChange({ target: { value: "wrong" } });
    });
    await act(async () => {
      await submitPassword(view);
    });
    expect(alert()).toContain(expected);
  }
  view.unmount();
});

it("goes back to the first step when the team changed meanwhile", async () => {
  const { AdminTransferHttpError } = await import("@/services/auth/adminTransfer");
  api.password.mockRejectedValueOnce(new AdminTransferHttpError(409, "stale_transfer"));
  const { view, onVerified } = await openConfirmStep();
  await act(async () => {
    view.root.findAllByType("input")[1]!.props.onChange({ target: { value: "secret" } });
  });
  await act(async () => {
    await submitPassword(view);
  });
  expect(onVerified).not.toHaveBeenCalled();
  expect(view.root.findAllByType("select")).toHaveLength(2);
  expect(view.root.findByProps({ role: "alert" }).children.join("")).toContain(
    "Someone changed the team",
  );
  view.unmount();
});
