import { workosErrorDiagnostics } from "../platform/workosErrorDiagnostics.js";
import { createHash, createHmac, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import type {
  IdentityLifecycleCommandBus,
  IdentityLifecycleCommandResult,
  IdentityMembership,
  IdentityMembershipOrganization,
  IdentityOrganization,
  IdentityResourceLink,
  IdentityRepository,
  IdentityUser,
  MembershipStatus,
  OrganizationKind,
  PermissionKey,
  Product,
  ResourceType,
  StaffInvitationAcceptanceEvent,
  StaffInvitationAcceptanceResult,
  StaffInvitationJoinDetails,
  StaffInvitationJoinRepository,
  TokenVerifier,
} from "@vayada/backend-auth";
import { membershipPropertyAccessModeForProvisioning } from "@vayada/backend-auth";
import {
  resolveEffectivePropertyAccess,
  type PropertyAccessContext,
  type PropertyAccessRepository,
} from "@vayada/backend-authorization";
import {
  isCurrentHotelAccountAgreements,
  type HotelAccountAgreementVersions,
} from "@vayada/domain-hotels";
import type { FastifyInstance, FastifyPluginAsync, FastifyReply, FastifyRequest } from "fastify";

import type { HotelAccountAgreementsRepository } from "../domains/hotelAccountAgreementsRepository.js";
import {
  asAuthProviderUnavailable,
  isWorkOSUnavailableError,
  mapWorkOSAuthError,
  type VayadaAuthStateResponse,
} from "../platform/workosAuthState.js";
import type {
  AuthHandoffRoutingHints,
  AuthSessionHandoff,
  AuthSessionHandoffRepository,
} from "../platform/authSessionHandoffs.js";
import type { AdminTransferCoordinator } from "../platform/adminTransferCoordinator.js";
import {
  resolveApprovedPublicProfileImage,
  type ApprovedPublicProfileImageRepository,
} from "./platformMedia.js";
import type {
  HotelAccountInviteOnboardingResolution,
  HotelAccountInviteRepository,
} from "./hotelAccountInvites.js";

export type AuthKitUser = {
  id: string;
  email: string;
  emailVerified: boolean;
  name?: string | null;
};

export type AuthKitSession = {
  accessToken: string;
  sealedSession: string;
  user: AuthKitUser;
  organizationId?: string;
  sessionId?: string;
};

export type AuthKitInvitation = {
  id: string;
  email: string;
  state: "pending" | "accepted" | "expired" | "revoked";
  organizationId: string | null;
  acceptedUserId: string | null;
  expiresAt: string;
};

// WorkOS creates the invitee's user, unverified and without a password, when an invitation is
// sent. `signupFlow` is the auth_flow metadata every account Vayada creates carries.
export type AuthKitInvitee = {
  id: string;
  email: string;
  emailVerified: boolean;
  lastSignInAt: string | null;
  externalId: string | null;
  signupFlow: string | null;
  /** The signup_intent metadata of an account that signed up itself, e.g. "hotel" (VAY-2735). */
  signupIntent: string | null;
  createdAt: string;
};

export type AuthKitClient = {
  getAuthorizationUrl(input: {
    provider: "GoogleOAuth";
    redirectUri: string;
    state: string;
    loginHint?: string;
  }): string;
  authenticateWithCode(input: {
    code: string;
    ipAddress?: string;
    userAgent?: string;
  }): Promise<AuthKitSession>;
  authenticateWithPassword(input: {
    email: string;
    password: string;
    invitationToken?: string;
    ipAddress?: string;
    userAgent?: string;
  }): Promise<AuthKitSession>;
  authenticateWithOrganizationSelection(input: {
    organizationId: string;
    pendingAuthenticationToken: string;
    ipAddress?: string;
    userAgent?: string;
  }): Promise<AuthKitSession>;
  authenticateWithEmailVerification(input: {
    pendingAuthenticationToken: string;
    code: string;
    ipAddress?: string;
    userAgent?: string;
  }): Promise<AuthKitSession>;
  createUser(input: {
    email: string;
    password: string;
    firstName?: string;
    lastName?: string;
    emailVerified?: boolean;
    ipAddress?: string;
    userAgent?: string;
    metadata?: Record<string, string>;
  }): Promise<AuthKitUser>;
  findInvitationByToken(input: { token: string }): Promise<AuthKitInvitation>;
  getInvitation(input: { invitationId: string }): Promise<AuthKitInvitation>;
  /** The person's active WorkOS membership in the organization, or null (VAY-2621). */
  findActiveOrganizationMembershipId?(input: {
    workosUserId: string;
    workosOrganizationId: string;
  }): Promise<string | null>;
  findUserByEmail(input: { email: string }): Promise<AuthKitInvitee | null>;
  listInvitationCreatedAts(input: { email: string }): Promise<string[]>;
  activateInvitedUser(input: {
    userId: string;
    password: string;
    firstName: string;
    lastName?: string;
  }): Promise<void>;
  resendVerificationEmail(input: { emailVerificationId: string }): Promise<{ email: string }>;
  createPasswordReset(input: { email: string }): Promise<void>;
  resetPassword(input: { token: string; newPassword: string }): Promise<AuthKitUser>;
  authenticateSession(input: { sealedSession: string }): Promise<AuthKitSession | null>;
  isSessionActive(input: { sessionId: string; workosUserId: string }): Promise<boolean>;
  refreshSession(input: {
    sealedSession: string;
    organizationId?: string;
  }): Promise<AuthKitSession | null>;
  createSignupOrganization(input: {
    name: string;
    externalId: string;
    metadata: Record<string, string>;
  }): Promise<{ organizationId: string }>;
  ensureSignupOrganizationMembership(input: {
    workosUserId: string;
    workosOrganizationId: string;
    roleKey: string;
  }): Promise<{ membershipId: string; roleSlugs: string[]; status?: MembershipStatus }>;
  getLogoutUrl(input: { sealedSession: string; returnTo: string }): Promise<string>;
  updateUserExternalId(input: { workosUserId: string; externalId: string }): Promise<void>;
  updateUserName(input: {
    workosUserId: string;
    firstName: string;
    lastName: string;
  }): Promise<void>;
};

export type ProductAuditEvent = {
  action: "auth.login" | "auth.login.failed" | "auth.logout" | "auth.compatibility_token.issued";
  authFlow?: "login" | "signup";
  actorUserId?: string;
  failureReason?: string;
  organizationId?: string;
  surface?: AuthSurface;
  signupIntent?: AuthSignupIntent;
  resourceScope?: Record<string, string[]>;
  workosUserId?: string;
  workosOrgId?: string;
  workosSessionId?: string;
  requestId: string;
  occurredAt: string;
};

export type ProductAuditSink = {
  record(event: ProductAuditEvent): Promise<void>;
};

export type AuthSurface = "platform-admin" | "booking-admin" | "pms-web";

export type AuthSignupIntent = "admin" | "hotel";

// VAY-2260: creator sign-ups are closed on every surface while the Marketplace is removed.
export const CREATOR_SIGNUP_CLOSED_MESSAGE =
  "Creator sign-ups are closed. The vayada Marketplace is no longer available.";

export type RequiredResourceLink = {
  product: Product;
  resourceType: ResourceType;
};

export type AuthSurfacePolicy = {
  requiredOrganizationKind: OrganizationKind | OrganizationKind[];
  publicOrigin?: string;
  firstPartySession?: boolean;
  allowMissingOrganization?: boolean;
  logoutReturnUrl?: string;
  legacyJwtSecret?: string;
  legacyJwtUserType?: string;
  requiredMembershipRoleKey?: string;
  requiredResourceLink?: RequiredResourceLink;
  requireExplicitOrganizationSelection?: boolean;
  selectedOrganizationCookieName?: string;
};

export type AuthSessionRouteOptions = {
  authKitClient: AuthKitClient;
  identityRepository: IdentityRepository;
  lifecycleCommandBus: IdentityLifecycleCommandBus;
  productAuditSink: ProductAuditSink;
  tokenVerifier: TokenVerifier;
  logoutReturnUrl: string;
  allowedOrigins: string[];
  compatibilityCallbackOrigin: string;
  requiredOrganizationKind: OrganizationKind;
  surfacePolicies?: Partial<Record<AuthSurface, AuthSurfacePolicy>>;
  oauthStateSecret: string;
  cookieSecure: boolean;
  cookieDomain?: string;
  profileImageMediaRepository?: ApprovedPublicProfileImageRepository;
  hotelAccountInviteOnboarding?: Pick<HotelAccountInviteRepository, "resolveForOnboarding">;
  /** VAY-2246: records the sign-up tickbox's acceptance of the hotel terms and the DPA. */
  hotelAccountAgreements?: Pick<HotelAccountAgreementsRepository, "accept">;
  handoffRepository?: AuthSessionHandoffRepository;
  propertyAccessRepository?: PropertyAccessRepository;
  adminTransfer?: AdminTransferCoordinator;
  staffInvitationJoin?: {
    repository: StaffInvitationJoinRepository;
    acceptance: {
      reconcile(input: StaffInvitationAcceptanceEvent): Promise<StaffInvitationAcceptanceResult>;
    };
  };
};

const SESSION_COOKIE = "vayada_workos_session";
const CSRF_COOKIE = "vayada_auth_csrf";
const OAUTH_STATE_COOKIE = "vayada_oauth_state";
const ADMIN_TRANSFER_FLOW_COOKIE = "vayada_admin_transfer_flow";
/** Wrong passwords on the admin re-login page before a 15-minute pause (per signed-in session). */
const ADMIN_TRANSFER_PASSWORD_TRIES = 5;
const ADMIN_TRANSFER_PASSWORD_WINDOW_MS = 15 * 60_000;
const ADMIN_TRANSFER_PROOF_COOKIE = "vayada_admin_transfer_proof";
const OAUTH_STATE_MAX_AGE_SECONDS = 10 * 60;
const DEFAULT_SURFACE: AuthSurface = "platform-admin";
const EMAIL_SEND_COOLDOWN_MS = 60_000;
const EMAIL_SEND_COOLDOWN_MESSAGE = "Please wait before requesting another email.";
/** WorkOS password rules on production (VAY-2747): 10+ characters, strength 3/4, no breached passwords. */
const PASSWORD_MIN_LENGTH = 10;
const SIGNUP_PASSWORD_TOO_WEAK_MESSAGE =
  "This password isn't strong enough. Try several unrelated words or generate a unique password with a password manager.";
const PASSWORD_TOO_WEAK_MESSAGE =
  "This password is too easy to guess or appeared in a data leak. Try several unrelated words, or let a password manager create one.";
const AUTH_HANDOFF_TTL_MS = 60_000;
const AGREEMENTS_OUTDATED = "agreements_outdated";
const AGREEMENTS_OUTDATED_MESSAGE =
  "Our terms have been updated. Reload the page, read them and accept them again.";

type AuthSignupOrganizationContext = {
  workosOrganizationId: string;
  workosExternalId: string;
  name: string;
  kind: OrganizationKind;
  roleKey: string;
};

type AuthSignupContext = {
  intent: AuthSignupIntent;
  organization: AuthSignupOrganizationContext;
  membership?: AuthSignupMembershipContext;
};

type AuthSignupMembershipContext = {
  workosMembershipId: string;
  workosRoleSlugs: string[];
  status?: MembershipStatus;
};

type PasswordSignupVerificationState = {
  kind: "password-signup";
  pendingAuthenticationToken: string;
  workosUserId: string;
  email: string;
  surface: AuthSurface;
  intent?: AuthSignupIntent;
  acceptedAgreements?: HotelAccountAgreementVersions;
};

type AuthOrganizationCandidate = {
  organizationId: string;
  workosOrganizationId: string;
  displayName: string;
  kind: OrganizationKind;
  roleKey: string;
};

type OrganizationAccessOptions = {
  requireResourceLink?: boolean;
  skipSelection?: boolean;
  allowMissingOrganization?: boolean;
  explicitOrganizationSelection?: boolean;
  selectedWorkosOrganizationId?: string | null;
};

export const registerAuthSessionRoutes: FastifyPluginAsync<AuthSessionRouteOptions> = async (
  app: FastifyInstance,
  options: AuthSessionRouteOptions,
) => {
  const emailSendCooldowns = new Map<string, number>();

  // WorkOS-hosted password recovery, and invitation emails sent before the invitation URL pointed
  // at PMS /invite, still return here. Exchange the one-time code, then use Vayada's first-party
  // login for PMS.
  app.get("/workos/callback", async (request, reply) => {
    reply.header("Cache-Control", "private, no-store").header("Referrer-Policy", "no-referrer");
    const pmsOrigin = options.surfacePolicies?.["pms-web"]?.publicOrigin;
    if (!pmsOrigin || !options.allowedOrigins.includes(pmsOrigin)) {
      return reply.code(503).send({
        error: "invitation_return_unavailable",
        message: "Sign-in is temporarily unavailable. Please try again later.",
      });
    }
    const query = request.query as { code?: unknown; error?: unknown };
    const returnUrl = new URL("/login", pmsOrigin);
    const code = typeof query.code === "string" ? query.code : "";
    if (!code || query.error) {
      returnUrl.searchParams.set("workos_return", "failed");
    } else {
      try {
        await authenticateGoogleForSurface(options, getSurfacePolicy("pms-web", options), {
          code,
          ipAddress: request.ip,
          userAgent: request.headers["user-agent"],
        });
        returnUrl.searchParams.set("workos_return", "complete");
      } catch (error) {
        request.log.warn(
          { workos: workosErrorDiagnostics(error) },
          "WorkOS invitation code exchange failed",
        );
        returnUrl.searchParams.set("workos_return", "failed");
      }
    }
    return reply.redirect(returnUrl.toString());
  });

  // VAY-2274: the PMS /invite page. WorkOS stays the authority: it checks the invitation token
  // and accepts the invitation during sign-in. Access then comes from the same reconciler the
  // invitation.accepted webhook runs, so the new member lands in the hotel without waiting for it.
  app.post("/invitations/preview", async (request, reply) => {
    reply.header("Cache-Control", "private, no-store");
    if (!writeCorsHeaders(request, reply, options)) {
      return reply.code(403).send({
        state: "auth_failed",
        message: "Authentication request origin is not allowed.",
      });
    }
    const parsed = parseInvitationJoinBody(request.body, false);
    if (!parsed.ok) return reply.code(400).send(parsed.error);
    const join = options.staffInvitationJoin;
    if (!join) return reply.code(503).send(INVITATION_JOIN_UNAVAILABLE);
    try {
      const found = await findJoinableInvitation(options, join.repository, parsed.invitationToken);
      if (!found.ok) return reply.code(410).send(invitationUnavailable(found.reason));
      const invitee = await options.authKitClient.findUserByEmail({ email: found.details.email });
      const placeholder = await invitationPlaceholder(options, invitee, found.details.email);
      return reply.send({
        state: "invitation_ready",
        email: found.details.email,
        accountExists: Boolean(invitee) && !placeholder,
        hotelNames: found.details.hotelNames,
        inviterName: found.details.inviterName,
        inviteeName: found.details.inviteeName,
        roleKey: found.details.roleKey,
        roleName: found.details.roleName,
      });
    } catch (error) {
      request.log.warn({ workos: workosErrorDiagnostics(error) }, "Invitation preview failed");
      return reply.code(502).send(INVITATION_JOIN_UNAVAILABLE);
    }
  });

  app.post("/invitations/accept", async (request, reply) => {
    reply.header("Cache-Control", "private, no-store");
    if (!writeCorsHeaders(request, reply, options)) {
      return reply.code(403).send({
        state: "auth_failed",
        message: "Authentication request origin is not allowed.",
      });
    }
    const parsed = parseInvitationJoinBody(request.body, true);
    if (!parsed.ok) return reply.code(400).send(parsed.error);
    const join = options.staffInvitationJoin;
    if (!join) return reply.code(503).send(INVITATION_JOIN_UNAVAILABLE);
    const surfacePolicy = getSurfacePolicy("pms-web", options);
    const client = options.authKitClient;

    let found: Awaited<ReturnType<typeof findJoinableInvitation>>;
    let invitee: AuthKitInvitee | null;
    let placeholder: AuthKitInvitee | null;
    try {
      found = await findJoinableInvitation(options, join.repository, parsed.invitationToken);
      if (!found.ok) return reply.code(410).send(invitationUnavailable(found.reason));
      invitee = await client.findUserByEmail({ email: found.details.email });
      placeholder = await invitationPlaceholder(options, invitee, found.details.email);
    } catch (error) {
      request.log.warn({ workos: workosErrorDiagnostics(error) }, "Invitation lookup failed");
      return reply.code(502).send(INVITATION_JOIN_UNAVAILABLE);
    }
    const { invitation, details } = found;

    const accountExists = Boolean(invitee) && !placeholder;
    if (!accountExists) {
      if (!parsed.name) {
        return reply
          .code(400)
          .send({ state: "auth_failed", code: "name_required", message: "Enter your name." });
      }
      try {
        // The token came to this mailbox, so the address is proven like a verification code, and
        // the password is set as a reset would. Only a never-used placeholder is set up this way.
        if (placeholder) {
          await client.activateInvitedUser({
            userId: placeholder.id,
            password: parsed.password,
            ...splitPersonName(parsed.name),
          });
          // WorkOS now has the address verified. Mirror it before the sign-in, so an
          // invitation.accepted webhook that beats this request can already join the user.
          await join.repository
            .markProviderEmailVerified({ workosUserId: placeholder.id, email: details.email })
            .catch((error: unknown) =>
              request.log.warn(safeErrorLog(error), "Invitee identity verification sync failed"),
            );
        } else {
          await client.createUser({
            email: details.email,
            password: parsed.password,
            ...splitPersonName(parsed.name),
            emailVerified: true,
            ipAddress: request.ip,
            userAgent: request.headers["user-agent"],
            metadata: { auth_flow: "invitation", surface: "pms-web" },
          });
        }
      } catch (error) {
        // A parallel request may have created the account; the sign-in below decides.
        if (!isEmailTakenError(error)) {
          request.log.warn({ workos: workosErrorDiagnostics(error) }, "Invitation signup failed");
          return reply.code(400).send(
            workosErrorDiagnostics(error).code === "password_strength_error"
              ? {
                  state: "auth_failed",
                  code: "password_too_weak",
                  message: SIGNUP_PASSWORD_TOO_WEAK_MESSAGE,
                }
              : {
                  state: "auth_failed",
                  message: "We could not create your account. Please check your details.",
                },
          );
        }
      }
    }

    let session: AuthKitSession;
    try {
      session = await client.authenticateWithPassword({
        email: details.email,
        password: parsed.password,
        invitationToken: parsed.invitationToken,
        ipAddress: request.ip,
        userAgent: request.headers["user-agent"],
      });
    } catch (error) {
      const mapped = mapWorkOSAuthError(error);
      await recordPasswordLoginFailure(options, request, "pms-web", mapped.state);
      if (mapped.state === "auth_failed") {
        request.log.error({ workos: workosErrorDiagnostics(error) }, "Invitation sign-in failed");
      }
      if (mapped.state === "auth_unavailable") {
        request.log.warn(
          { workos: workosErrorDiagnostics(error) },
          "Invitation sign-in unavailable",
        );
        reply.header("retry-after", "5");
      }
      // Pending tokens would continue a sign-in without the invitation; send only the state.
      return reply
        .code(statusForPasswordAuthFailure(mapped.state))
        .send({ state: mapped.state, message: mapped.message });
    }

    const notJoined = { state: "auth_failed", code: "invitation_not_joined", message: NOT_JOINED };
    if (session.organizationId !== invitation.organizationId) {
      request.log.error("Invitation sign-in returned a session outside the invited organization");
      return reply.code(403).send(notJoined);
    }
    try {
      const accepted = await client.getInvitation({ invitationId: invitation.id });
      if (
        accepted.state !== "accepted" ||
        accepted.acceptedUserId !== session.user.id ||
        accepted.organizationId !== invitation.organizationId
      ) {
        request.log.error({ state: accepted.state }, "WorkOS did not accept the invitation");
        return reply.code(403).send(notJoined);
      }
      const { user, created } = await findOrCreateIdentityUser(session, request, options);
      if (created) {
        await client.updateUserExternalId({
          workosUserId: session.user.id,
          externalId: user.userId,
        });
      } else if (session.user.emailVerified) {
        // The user.updated webhook may lag behind; WorkOS has just confirmed the address.
        await join.repository.markProviderEmailVerified({
          workosUserId: session.user.id,
          email: details.email,
        });
      }
      // VAY-2621: a teammate who joins again is linked to the WorkOS membership this sign-in created, not
      // the one their removal deleted. Unread, the link waits for WorkOS's membership message.
      const providerMembershipId = await client
        .findActiveOrganizationMembershipId?.({
          workosUserId: session.user.id,
          workosOrganizationId: invitation.organizationId,
        })
        .catch(() => null);
      const result = await join.acceptance.reconcile({
        providerEventId: `vayada-invite-accept:${invitation.id}`,
        providerInvitationId: invitation.id,
        providerUserId: session.user.id,
        providerOrganizationId: invitation.organizationId,
        invitationEmail: details.email,
        ...(providerMembershipId ? { providerMembershipId } : {}),
      });
      if (result.outcome !== "accepted" && result.outcome !== "idempotent_replay") {
        request.log.error({ result }, "Invitation acceptance was not reconciled");
        return reply.code(403).send(notJoined);
      }
      const access = await resolveOrganizationAccess(session, user, options, surfacePolicy, {
        ...organizationAccessOptionsFromRequest(request, surfacePolicy),
        explicitOrganizationSelection: true,
      });
      await options.productAuditSink.record({
        action: "auth.login",
        authFlow: accountExists ? "login" : "signup",
        actorUserId: user.userId,
        organizationId: access.organizationId,
        surface: "pms-web",
        workosUserId: session.user.id,
        workosOrgId: access.session.organizationId,
        workosSessionId: access.session.sessionId,
        requestId: request.id,
        occurredAt: new Date().toISOString(),
      });
      const csrfToken = randomBytes(24).toString("base64url");
      reply.headers({
        "set-cookie": authSessionCookieHeaders(access.session, csrfToken, surfacePolicy, options),
      });
      return reply.send(
        toSessionResponse(
          access.session,
          user,
          csrfToken,
          access.organizationId,
          access.organizationKind,
          access.resourceScope,
        ),
      );
    } catch (error) {
      request.log.error(safeErrorLog(error), "Invitation join failed after WorkOS sign-in");
      return reply.code(403).send(notJoined);
    }
  });

  if (options.adminTransfer) {
    const surfacePolicy = getSurfacePolicy("pms-web", options);
    if (!surfacePolicy.firstPartySession || !surfacePolicy.publicOrigin)
      throw new Error("Administrator transfer requires the first-party PMS auth surface");
    app.post("/admin-transfer/start", async (request, reply) => {
      reply.header("Cache-Control", "private, no-store");
      if (
        !writeCorsHeaders(request, reply, options) ||
        !passesCsrfCheck(request, options, surfacePolicy)
      )
        return reply.code(403).send({ error: "forbidden" });
      const live = await resolveLiveAdminTransferSession(request, reply, options, surfacePolicy);
      if (!live) return;
      const body = request.body as { transfer?: unknown; method?: unknown } | undefined;
      // No method = WorkOS's hosted page, until the PMS has our own "Confirm it's you" page.
      if (body?.method !== undefined && body.method !== "google")
        return reply.code(400).send({ error: "invalid_method" });
      const result = await options.adminTransfer!.start(
        live.source,
        body?.transfer,
        live.email,
        body?.method === "google" ? "google" : "authkit",
      );
      if (result.outcome === "rejected")
        return reply
          .code(
            result.reason === "stale_transfer" ? 409 : result.reason === "forbidden" ? 403 : 400,
          )
          .send({ error: result.reason });
      reply.header(
        "set-cookie",
        adminTransferCookieHeader(
          ADMIN_TRANSFER_FLOW_COOKIE,
          result.flowCookie,
          300,
          "/auth/admin-transfer/callback",
          surfacePolicy,
          options,
        ),
      );
      return reply.send({
        authorizationUrl: result.authorizationUrl,
      });
    });

    app.get("/admin-transfer/callback", async (request, reply) => {
      const query = request.query as { state?: unknown; code?: unknown };
      const flowCookie = readCookie(request, ADMIN_TRANSFER_FLOW_COOKIE, surfacePolicy) ?? "";
      const clearFlow = adminTransferCookieHeader(
        ADMIN_TRANSFER_FLOW_COOKIE,
        "",
        0,
        "/auth/admin-transfer/callback",
        surfacePolicy,
        options,
      );
      reply.header("set-cookie", clearFlow);
      const live = await resolveLiveAdminTransferSession(request, reply, options, surfacePolicy);
      if (!live) return;
      const completed = await options.adminTransfer!.completeReauthentication({
        source: live.source,
        flowCookie,
        state: typeof query.state === "string" ? query.state : "",
        code: typeof query.code === "string" ? query.code : "",
        ipAddress: request.ip,
        userAgent: request.headers["user-agent"],
        onError: (error) =>
          request.log.warn(safeErrorLog(error), "Administrator transfer reauthentication failed"),
      });
      const returnUrl = new URL("/settings/team", surfacePolicy.publicOrigin);
      returnUrl.searchParams.set("adminTransfer", completed ? "verified" : "failed");
      const cookies = [clearFlow];
      if (completed)
        cookies.push(
          adminTransferCookieHeader(
            ADMIN_TRANSFER_PROOF_COOKIE,
            completed.proofId,
            300,
            "/auth/admin-transfer/complete",
            surfacePolicy,
            options,
          ),
        );
      return reply
        .header("Cache-Control", "private, no-store")
        .header("set-cookie", cookies)
        .redirect(returnUrl.toString());
    });

    // Our own "Confirm it's you" page: the signed-in admin's password, checked by WorkOS. The
    // email is the live session's, never the request's. On success the page calls /complete.
    // Wrong passwords per signed-in session: the page exists for the stolen-session case.
    const passwordFailures = new Map<string, { count: number; resetAt: number }>();
    app.post("/admin-transfer/password", async (request, reply) => {
      reply.header("Cache-Control", "private, no-store");
      if (
        !writeCorsHeaders(request, reply, options) ||
        !passesCsrfCheck(request, options, surfacePolicy)
      )
        return reply.code(403).send({ error: "forbidden" });
      const body = request.body as { transfer?: unknown; password?: unknown } | undefined;
      if (typeof body?.password !== "string" || !body.password || body.password.length > 1024)
        return reply.code(400).send({ error: "invalid_password" });
      const live = await resolveLiveAdminTransferSession(request, reply, options, surfacePolicy);
      if (!live) return;
      const now = Date.now();
      const stored = passwordFailures.get(live.source.sessionId);
      const open = stored && stored.resetAt > now ? stored : undefined;
      if (open && open.count >= ADMIN_TRANSFER_PASSWORD_TRIES)
        return reply
          .code(429)
          .header("Retry-After", String(Math.ceil((open.resetAt - now) / 1000)))
          .send({ error: "too_many_attempts" });
      // The try counts before WorkOS answers, so guesses sent side by side can't all start from
      // the old count; any answer other than a wrong password gives it back.
      if (!open && passwordFailures.size >= 10_000)
        for (const [key, entry] of passwordFailures)
          if (entry.resetAt <= now) passwordFailures.delete(key);
      const attempt = open ?? { count: 0, resetAt: now + ADMIN_TRANSFER_PASSWORD_WINDOW_MS };
      attempt.count += 1;
      passwordFailures.set(live.source.sessionId, attempt);
      const result = await options.adminTransfer!.reauthenticateWithPassword({
        source: live.source,
        request: body.transfer,
        email: live.email,
        password: body.password,
        ipAddress: request.ip,
        userAgent: request.headers["user-agent"],
        onError: (error) =>
          request.log.warn(safeErrorLog(error), "Administrator transfer password check failed"),
      });
      if (result.outcome === "rejected") {
        let triesLeft: number | undefined;
        // The page says how many tries are left before the pause (VAY-2511 board).
        if (result.reason === "invalid_credentials")
          triesLeft = Math.max(0, ADMIN_TRANSFER_PASSWORD_TRIES - attempt.count);
        else attempt.count = Math.max(0, attempt.count - 1);
        if (result.reason === "unavailable") reply.header("Retry-After", "5");
        return reply
          .code(
            result.reason === "invalid_credentials"
              ? 401
              : result.reason === "unavailable"
                ? 503
                : result.reason === "stale_transfer"
                  ? 409
                  : result.reason === "forbidden" ||
                      result.reason === "reauthentication_failed" ||
                      result.reason === "method_unavailable"
                    ? 403
                    : 400,
          )
          .send({ error: result.reason, ...(triesLeft === undefined ? {} : { triesLeft }) });
      }
      passwordFailures.delete(live.source.sessionId);
      return reply
        .header(
          "set-cookie",
          adminTransferCookieHeader(
            ADMIN_TRANSFER_PROOF_COOKIE,
            result.proofId,
            300,
            "/auth/admin-transfer/complete",
            surfacePolicy,
            options,
          ),
        )
        .send({ verified: true });
    });

    app.post("/admin-transfer/complete", async (request, reply) => {
      reply.header("Cache-Control", "private, no-store");
      if (
        !writeCorsHeaders(request, reply, options) ||
        !passesCsrfCheck(request, options, surfacePolicy)
      )
        return reply.code(403).send({ error: "forbidden" });
      const proofId = readCookie(request, ADMIN_TRANSFER_PROOF_COOKIE, surfacePolicy) ?? "";
      const live = await resolveLiveAdminTransferSession(request, reply, options, surfacePolicy);
      if (!live) return;
      const body = request.body as { transfer?: unknown } | undefined;
      const result = await options.adminTransfer!.transfer(live.source, body?.transfer, proofId);
      if (result.outcome === "transferred" || result.outcome === "idempotent_replay")
        return reply.send(result);
      reply.header(
        "set-cookie",
        adminTransferCookieHeader(
          ADMIN_TRANSFER_PROOF_COOKIE,
          "",
          0,
          "/auth/admin-transfer/complete",
          surfacePolicy,
          options,
        ),
      );
      return reply
        .code(result.reason === "stale_transfer" ? 409 : result.reason === "forbidden" ? 403 : 400)
        .send({ error: result.reason });
    });
  }

  for (const path of [
    "/email-verification/confirm",
    "/email-verification/resend",
    "/handoff/create",
    "/handoff/redeem",
    "/onboarding",
    "/password/login",
    "/password/reset/confirm",
    "/password/reset/request",
    "/password/signup",
    "/session",
    "/session/refresh",
    "/logout",
    "/compat/booking-admin-token",
    "/compat/pms-web-token",
    "/profile",
  ]) {
    app.options(path, async (request, reply) => {
      if (!writeCorsHeaders(request, reply, options)) {
        return reply.code(403).send();
      }
      return reply.code(204).send();
    });
  }

  app.get("/oauth/google/start", async (request, reply) => {
    const parsed = parseGoogleOAuthStartQuery(request, options);
    if (!parsed.ok) {
      return reply.code(400).send(parsed.error);
    }
    const surfacePolicy = getSurfacePolicy(parsed.surface, options);
    const callbackUri = googleOAuthCallbackUrl(request, surfacePolicy, options);
    if (!callbackUri) {
      return reply.code(400).send({
        error: "invalid_callback_origin",
        message: "OAuth callback origin is not trusted for this auth surface.",
      });
    }

    const state = createOAuthState(options, {
      provider: "google",
      flow: parsed.flow,
      surface: parsed.surface,
      intent: parsed.intent,
      ...(parsed.acceptedAgreements ? { acceptedAgreements: parsed.acceptedAgreements } : {}),
      returnTo: parsed.returnTo,
      errorReturnTo: parsed.errorReturnTo,
    });
    const authorizationUrl = options.authKitClient.getAuthorizationUrl({
      provider: "GoogleOAuth",
      redirectUri: callbackUri,
      state: state.value,
      loginHint: parsed.loginHint,
    });

    reply.header(
      "set-cookie",
      authCookieHeaders(
        OAUTH_STATE_COOKIE,
        state.nonce,
        OAUTH_STATE_MAX_AGE_SECONDS,
        surfacePolicy,
        options,
      ),
    );
    return reply.redirect(authorizationUrl);
  });

  app.get("/oauth/google/callback", async (request, reply) => {
    const query = request.query as { code?: unknown; state?: unknown; error?: unknown };
    const stateValue = typeof query.state === "string" ? query.state : "";
    const state = readOAuthState(stateValue, options);
    if (!state.ok) {
      return reply.code(400).send({ error: "invalid_oauth_state" });
    }
    const surfacePolicy = getSurfacePolicy(state.value.surface, options);
    if (!googleOAuthCallbackUrl(request, surfacePolicy, options)) {
      return reply.code(400).send({ error: "invalid_callback_origin" });
    }
    if (readCookie(request, OAUTH_STATE_COOKIE, surfacePolicy) !== state.value.nonce) {
      return redirectWithOAuthError(
        reply,
        state.value,
        "Google sign-in expired. Please try again.",
      );
    }
    reply.header(
      "set-cookie",
      authCookieHeaders(OAUTH_STATE_COOKIE, "", 0, surfacePolicy, options),
    );
    if (typeof query.error === "string") {
      return redirectWithOAuthError(reply, state.value, "Google sign-in was cancelled.");
    }
    if (typeof query.code !== "string" || !query.code) {
      return redirectWithOAuthError(reply, state.value, "Google sign-in failed. Please try again.");
    }

    let session: AuthKitSession;
    try {
      session = await authenticateGoogleForSurface(options, surfacePolicy, {
        code: query.code,
        ipAddress: request.ip,
        userAgent: request.headers["user-agent"],
      });
    } catch (error) {
      request.log.warn(
        { workos: workosErrorDiagnostics(error), surface: state.value.surface },
        "WorkOS Google code exchange failed",
      );
      return redirectWithOAuthError(reply, state.value, "Google sign-in failed. Please try again.");
    }

    let selectedSession = session;
    let signupContext: AuthSignupContext | undefined;
    if (state.value.flow === "signup") {
      const existingUser = await options.identityRepository.findUserByProviderUserId(
        "workos",
        session.user.id,
      );
      if (existingUser) {
        return redirectWithOAuthError(reply, state.value, ACCOUNT_EXISTS_MESSAGE, ACCOUNT_EXISTS);
      }
      if (state.value.intent) {
        try {
          const signupOrganization = await createSignupOrganizationContext(
            options.authKitClient,
            state.value.surface,
            state.value.intent,
            session.user.email,
            session.user.id,
          );
          const membership = await options.authKitClient.ensureSignupOrganizationMembership({
            workosUserId: session.user.id,
            workosOrganizationId: signupOrganization.workosOrganizationId,
            roleKey: signupOrganization.roleKey,
          });
          signupContext = {
            intent: state.value.intent,
            organization: signupOrganization,
            membership: {
              workosMembershipId: membership.membershipId,
              workosRoleSlugs: membership.roleSlugs,
              status: membership.status,
            },
          };
          selectedSession = await selectSignupOrganizationSession(
            session,
            signupOrganization,
            options.authKitClient,
          );
        } catch (error) {
          return redirectWithOAuthError(
            reply,
            state.value,
            error instanceof Error ? error.message : "Google sign-up failed. Please try again.",
          );
        }
      }
    } else {
      const existingUser = await options.identityRepository.findUserByProviderUserId(
        "workos",
        session.user.id,
      );
      if (!existingUser) {
        return redirectWithOAuthError(
          reply,
          state.value,
          "No vayada account exists for this Google login. Create an account first.",
        );
      }
    }

    let resolution: IdentityResolution;
    try {
      resolution = await resolveOrCreateIdentity(
        selectedSession,
        request,
        options,
        surfacePolicy,
        organizationAccessOptionsFromRequest(request, surfacePolicy),
        signupContext,
      );
    } catch (error) {
      if (error instanceof OrganizationSelectionRequiredError) {
        const csrfToken = randomBytes(24).toString("base64url");
        reply.headers({
          "set-cookie": [
            ...authSessionCookieHeaders(error.session, csrfToken, surfacePolicy, options),
            ...clearSelectedOrganizationCookieHeaders(surfacePolicy, options),
          ],
        });
        return reply.redirect(state.value.returnTo);
      }
      return redirectWithOAuthError(
        reply,
        state.value,
        error instanceof Error ? error.message : "Google sign-in failed. Please try again.",
        error instanceof HotelWorkspaceRequiredError ? HOTEL_WORKSPACE_REQUIRED : undefined,
      );
    }

    await options.productAuditSink.record({
      action: "auth.login",
      authFlow: state.value.flow,
      actorUserId: resolution.user.userId,
      organizationId: resolution.organizationId,
      surface: state.value.surface,
      signupIntent: signupContext?.intent,
      workosUserId: selectedSession.user.id,
      workosOrgId: resolution.session.organizationId,
      workosSessionId: resolution.session.sessionId,
      requestId: request.id,
      occurredAt: new Date().toISOString(),
    });
    await recordSignupAgreements(
      request,
      options,
      resolution,
      signupContext?.intent,
      state.value.acceptedAgreements,
    );

    const csrfToken = randomBytes(24).toString("base64url");
    reply.headers({
      "set-cookie": authSessionCookieHeaders(resolution.session, csrfToken, surfacePolicy, options),
    });
    return reply.redirect(state.value.returnTo);
  });

  app.post("/password/login", async (request, reply) => {
    if (!writeCorsHeaders(request, reply, options)) {
      return reply.code(403).send({
        state: "auth_failed",
        message: "Authentication request origin is not allowed.",
      });
    }
    const parsed = parsePasswordLoginBody(request.body);
    if (!parsed.ok) {
      return reply.code(400).send(parsed.error);
    }

    const surfacePolicy = getSurfacePolicy(parsed.surface, options);
    let session: AuthKitSession;
    try {
      session = await options.authKitClient.authenticateWithPassword({
        email: parsed.email,
        password: parsed.password,
        ipAddress: request.ip,
        userAgent: request.headers["user-agent"],
      });
    } catch (error) {
      let mapped = mapWorkOSAuthError(error);
      try {
        mapped = await filterPasswordOrganizationChoices(
          mapped,
          options.identityRepository,
          surfacePolicy,
        );
      } catch (filterError) {
        request.log.error({ err: filterError }, "Password workspace filtering failed");
        mapped = mapWorkOSAuthError(filterError);
      }
      const canSelectRequestedOrganization =
        parsed.organizationId &&
        mapped.state === "organization_selection_required" &&
        mapped.pendingAuthenticationToken &&
        mapped.organizations?.some(({ id }) => id === parsed.organizationId);
      if (canSelectRequestedOrganization) {
        try {
          session = await options.authKitClient.authenticateWithOrganizationSelection({
            organizationId: parsed.organizationId!,
            pendingAuthenticationToken: mapped.pendingAuthenticationToken!,
            ipAddress: request.ip,
            userAgent: request.headers["user-agent"],
          });
        } catch (selectionError) {
          const selectionFailure = mapWorkOSAuthError(selectionError);
          await recordPasswordLoginFailure(
            options,
            request,
            parsed.surface,
            selectionFailure.state,
          );
          notePasswordAuthFailure(
            request,
            reply,
            selectionFailure.state,
            selectionError,
            "WorkOS organization selection",
          );
          return reply
            .code(statusForPasswordAuthFailure(selectionFailure.state))
            .send(selectionFailure);
        }
      } else {
        await recordPasswordLoginFailure(options, request, parsed.surface, mapped.state);
        notePasswordAuthFailure(
          request,
          reply,
          mapped.state,
          error,
          "WorkOS password authentication",
        );
        return reply
          .code(statusForPasswordAuthFailure(mapped.state))
          .send(await withUnfinishedSignup(mapped, parsed.email, parsed.surface, request, options));
      }
    }

    if (parsed.organizationId && session.organizationId !== parsed.organizationId) {
      return reply
        .code(403)
        .send({ state: "auth_failed", message: "Selected workspace could not be authenticated." });
    }

    let resolution: IdentityResolution;
    try {
      resolution = await resolveOrCreateIdentity(
        session,
        request,
        options,
        surfacePolicy,
        organizationAccessOptionsFromRequest(request, surfacePolicy, {
          explicitOrganizationSelection: Boolean(parsed.organizationId),
        }),
      );
    } catch (error) {
      if (error instanceof OrganizationSelectionRequiredError) {
        return sendOrganizationSelectionSessionResponse(
          reply,
          session,
          error,
          surfacePolicy,
          options,
        );
      }
      await recordPasswordLoginFailure(options, request, parsed.surface, "identity_resolution", {
        workosUserId: session.user.id,
        workosOrgId: session.organizationId,
        workosSessionId: session.sessionId,
      });
      request.log.warn({ err: error }, "Password login identity resolution failed");
      return reply
        .code(403)
        .send(
          error instanceof HotelWorkspaceRequiredError
            ? { ...toAuthError(error), state: HOTEL_WORKSPACE_REQUIRED }
            : toAuthError(error),
        );
    }

    if (parsed.organizationId && resolution.session.organizationId !== parsed.organizationId) {
      return reply.code(403).send({
        state: "auth_failed",
        message: "Selected workspace is not available on this surface.",
      });
    }

    await options.productAuditSink.record({
      action: "auth.login",
      authFlow: "login",
      actorUserId: resolution.user.userId,
      organizationId: resolution.organizationId,
      surface: parsed.surface,
      workosUserId: session.user.id,
      workosOrgId: resolution.session.organizationId,
      workosSessionId: resolution.session.sessionId,
      requestId: request.id,
      occurredAt: new Date().toISOString(),
    });

    const csrfToken = randomBytes(24).toString("base64url");
    reply.headers({
      "set-cookie": authSessionCookieHeaders(resolution.session, csrfToken, surfacePolicy, options),
    });
    return reply.send(
      toSessionResponse(
        resolution.session,
        resolution.user,
        csrfToken,
        resolution.organizationId,
        resolution.organizationKind,
        resolution.resourceScope,
      ),
    );
  });

  app.post("/password/signup", async (request, reply) => {
    if (!writeCorsHeaders(request, reply, options)) {
      return reply.code(403).send({
        state: "auth_failed",
        message: "Authentication request origin is not allowed.",
      });
    }
    const parsed = parsePasswordSignupBody(request.body);
    if (!parsed.ok) {
      return reply.code(400).send(parsed.error);
    }

    const surfacePolicy = getSurfacePolicy(parsed.surface, options);
    let createdUser: AuthKitUser | null = null;
    try {
      createdUser = await options.authKitClient.createUser({
        email: parsed.email,
        password: parsed.password,
        ipAddress: request.ip,
        userAgent: request.headers["user-agent"],
        metadata: {
          auth_flow: "signup",
          surface: parsed.surface,
          ...(parsed.intent ? { signup_intent: parsed.intent } : {}),
        },
      });
    } catch (error) {
      request.log.warn(
        { workos: workosErrorDiagnostics(error), surface: parsed.surface },
        "WorkOS password signup failed",
      );
      if (isEmailTakenError(error)) {
        return reply.code(409).send({ state: ACCOUNT_EXISTS, message: ACCOUNT_EXISTS_MESSAGE });
      }
      return reply.code(400).send({
        state: "auth_failed",
        message:
          workosErrorDiagnostics(error).code === "password_strength_error"
            ? SIGNUP_PASSWORD_TOO_WEAK_MESSAGE
            : "Signup failed. Please check your details and try again.",
      });
    }

    let session: AuthKitSession;
    try {
      session = await options.authKitClient.authenticateWithPassword({
        email: parsed.email,
        password: parsed.password,
        ipAddress: request.ip,
        userAgent: request.headers["user-agent"],
      });
    } catch (error) {
      const mapped = mapWorkOSAuthError(error);
      if (
        createdUser &&
        mapped.state === "email_verification_required" &&
        mapped.pendingAuthenticationToken
      ) {
        mapped.pendingAuthenticationToken = createPasswordSignupVerificationState(options, {
          pendingAuthenticationToken: mapped.pendingAuthenticationToken,
          workosUserId: createdUser.id,
          email: createdUser.email,
          surface: parsed.surface,
          intent: parsed.intent,
          ...(parsed.acceptedAgreements ? { acceptedAgreements: parsed.acceptedAgreements } : {}),
        });
      }
      if (mapped.state === "auth_unavailable")
        notePasswordAuthFailure(request, reply, mapped.state, error, "WorkOS signup sign-in");
      return reply
        .code(
          mapped.state === "auth_unavailable"
            ? 503
            : mapped.state === "invalid_credentials" && !createdUser
              ? 401
              : 403,
        )
        .send(mapped);
    }

    let signupOrganization: AuthSignupOrganizationContext | undefined;
    let signupMembership: AuthSignupMembershipContext | undefined;
    let selectedSession = session;
    if (parsed.intent) {
      try {
        signupOrganization = await createSignupOrganizationContext(
          options.authKitClient,
          parsed.surface,
          parsed.intent,
          parsed.email,
          session.user.id,
        );
        const membership = await options.authKitClient.ensureSignupOrganizationMembership({
          workosUserId: session.user.id,
          workosOrganizationId: signupOrganization.workosOrganizationId,
          roleKey: signupOrganization.roleKey,
        });
        signupMembership = {
          workosMembershipId: membership.membershipId,
          workosRoleSlugs: membership.roleSlugs,
          status: membership.status,
        };
        selectedSession = await selectSignupOrganizationSession(
          session,
          signupOrganization,
          options.authKitClient,
        );
      } catch (error) {
        return reply.code(403).send(toAuthError(error));
      }
    }

    let resolution: IdentityResolution;
    try {
      resolution = await resolveOrCreateIdentity(
        selectedSession,
        request,
        options,
        surfacePolicy,
        organizationAccessOptionsFromRequest(request, surfacePolicy),
        parsed.intent && signupOrganization
          ? {
              intent: parsed.intent,
              organization: signupOrganization,
              membership: signupMembership,
            }
          : undefined,
      );
    } catch (error) {
      if (error instanceof OrganizationSelectionRequiredError) {
        return sendOrganizationSelectionSessionResponse(
          reply,
          selectedSession,
          error,
          surfacePolicy,
          options,
        );
      }
      return reply.code(403).send(toAuthError(error));
    }

    await options.productAuditSink.record({
      action: "auth.login",
      authFlow: "signup",
      actorUserId: resolution.user.userId,
      organizationId: resolution.organizationId,
      surface: parsed.surface,
      signupIntent: parsed.intent,
      workosUserId: selectedSession.user.id,
      workosOrgId: resolution.session.organizationId,
      workosSessionId: resolution.session.sessionId,
      requestId: request.id,
      occurredAt: new Date().toISOString(),
    });
    await recordSignupAgreements(
      request,
      options,
      resolution,
      parsed.intent,
      parsed.acceptedAgreements,
    );

    const csrfToken = randomBytes(24).toString("base64url");
    reply.headers({
      "set-cookie": authSessionCookieHeaders(resolution.session, csrfToken, surfacePolicy, options),
    });
    return reply.send(
      toSessionResponse(
        resolution.session,
        resolution.user,
        csrfToken,
        resolution.organizationId,
        resolution.organizationKind,
        resolution.resourceScope,
      ),
    );
  });

  app.post("/email-verification/confirm", async (request, reply) => {
    if (!writeCorsHeaders(request, reply, options)) {
      return reply.code(403).send({
        state: "auth_failed",
        message: "Authentication request origin is not allowed.",
      });
    }
    const parsed = parseEmailVerificationConfirmBody(request.body);
    if (!parsed.ok) {
      return reply.code(400).send(parsed.error);
    }

    const surfacePolicy = getSurfacePolicy(parsed.surface, options);
    const signupVerification =
      parsed.flow === "signup"
        ? readPasswordSignupVerificationState(parsed.pendingAuthenticationToken, options)
        : null;
    if (
      parsed.flow === "signup" &&
      (!signupVerification ||
        signupVerification.surface !== parsed.surface ||
        signupVerification.intent !== parsed.intent)
    ) {
      return reply.code(400).send({
        state: "auth_failed",
        message: "Invalid or expired signup verification. Please create your account again.",
      });
    }
    let verifiedSession: AuthKitSession;
    try {
      verifiedSession = await options.authKitClient.authenticateWithEmailVerification({
        pendingAuthenticationToken:
          signupVerification?.pendingAuthenticationToken ?? parsed.pendingAuthenticationToken,
        code: parsed.code,
        ipAddress: request.ip,
        userAgent: request.headers["user-agent"],
      });
    } catch (error) {
      const failure = toEmailVerificationError(error);
      if (failure.state === "auth_unavailable") {
        notePasswordAuthFailure(request, reply, failure.state, error, "WorkOS email verification");
        return reply.code(503).send(failure);
      }
      return reply.code(400).send(failure);
    }
    if (
      signupVerification &&
      (verifiedSession.user.id !== signupVerification.workosUserId ||
        verifiedSession.user.email.trim().toLowerCase() !== signupVerification.email)
    ) {
      return reply.code(403).send({
        state: "auth_failed",
        message: "Signup verification does not match the created account.",
      });
    }
    const existingSignupUser = signupVerification
      ? await options.identityRepository.findUserByProviderUserId(
          "workos",
          signupVerification.workosUserId,
        )
      : null;
    if (existingSignupUser && !isMatchingSignupIdentity(existingSignupUser, verifiedSession.user)) {
      return reply.code(403).send({
        state: "auth_failed",
        message: "Signup verification conflicts with the existing account.",
      });
    }

    let signupContext: AuthSignupContext | undefined;
    let selectedSession = verifiedSession;
    if (parsed.flow === "signup" && parsed.intent) {
      try {
        const signupOrganization = await createSignupOrganizationContext(
          options.authKitClient,
          parsed.surface,
          parsed.intent,
          verifiedSession.user.email,
          verifiedSession.user.id,
        );
        const membership = await options.authKitClient.ensureSignupOrganizationMembership({
          workosUserId: verifiedSession.user.id,
          workosOrganizationId: signupOrganization.workosOrganizationId,
          roleKey: signupOrganization.roleKey,
        });
        signupContext = {
          intent: parsed.intent,
          organization: signupOrganization,
          membership: {
            workosMembershipId: membership.membershipId,
            workosRoleSlugs: membership.roleSlugs,
            status: membership.status,
          },
        };
        selectedSession = await selectSignupOrganizationSession(
          verifiedSession,
          signupOrganization,
          options.authKitClient,
        );
      } catch (error) {
        return reply.code(403).send(toAuthError(error));
      }
    }

    let resolution: IdentityResolution;
    try {
      resolution = await resolveOrCreateIdentity(
        selectedSession,
        request,
        options,
        surfacePolicy,
        organizationAccessOptionsFromRequest(request, surfacePolicy),
        signupContext,
      );
    } catch (error) {
      if (error instanceof OrganizationSelectionRequiredError) {
        return sendOrganizationSelectionSessionResponse(
          reply,
          selectedSession,
          error,
          surfacePolicy,
          options,
        );
      }
      return reply.code(403).send(toAuthError(error));
    }

    await options.productAuditSink.record({
      action: "auth.login",
      authFlow: parsed.flow,
      actorUserId: resolution.user.userId,
      organizationId: resolution.organizationId,
      surface: parsed.surface,
      signupIntent: signupContext?.intent,
      workosUserId: verifiedSession.user.id,
      workosOrgId: resolution.session.organizationId,
      workosSessionId: resolution.session.sessionId,
      requestId: request.id,
      occurredAt: new Date().toISOString(),
    });
    await recordSignupAgreements(
      request,
      options,
      resolution,
      signupContext?.intent,
      signupVerification?.acceptedAgreements,
    );

    const csrfToken = randomBytes(24).toString("base64url");
    reply.headers({
      "set-cookie": authSessionCookieHeaders(resolution.session, csrfToken, surfacePolicy, options),
    });
    return reply.send(
      toSessionResponse(
        resolution.session,
        resolution.user,
        csrfToken,
        resolution.organizationId,
        resolution.organizationKind,
        resolution.resourceScope,
      ),
    );
  });

  app.post("/email-verification/resend", async (request, reply) => {
    if (!writeCorsHeaders(request, reply, options)) {
      return reply.code(403).send({
        state: "auth_failed",
        message: "Authentication request origin is not allowed.",
      });
    }
    const parsed = parseEmailVerificationResendBody(request.body);
    if (!parsed.ok) {
      return reply.code(400).send(parsed.error);
    }
    const cooldown = consumeEmailSendCooldown(
      emailSendCooldowns,
      `email-verification:${parsed.emailVerificationId}`,
    );
    if (!cooldown.ok) {
      return sendEmailSendCooldownResponse(reply, cooldown.retryAfterSeconds);
    }

    try {
      await options.authKitClient.resendVerificationEmail({
        emailVerificationId: parsed.emailVerificationId,
      });
    } catch {
      return reply.code(400).send({
        state: "auth_failed",
        message: "We could not resend this verification code. Please sign in again.",
      });
    }

    return reply.send({
      message: "A new verification code has been sent.",
    });
  });

  app.post("/password/reset/request", async (request, reply) => {
    if (!writeCorsHeaders(request, reply, options)) {
      return reply.code(403).send({
        state: "auth_failed",
        message: "Authentication request origin is not allowed.",
      });
    }
    const parsed = parsePasswordResetRequestBody(request.body);
    if (!parsed.ok) {
      return reply.code(400).send(parsed.error);
    }
    const cooldown = consumeEmailSendCooldown(emailSendCooldowns, `password-reset:${parsed.email}`);
    if (!cooldown.ok) {
      return sendEmailSendCooldownResponse(reply, cooldown.retryAfterSeconds);
    }

    try {
      await options.authKitClient.createPasswordReset({ email: parsed.email });
    } catch (error) {
      request.log.warn(
        { workos: workosErrorDiagnostics(error) },
        "WorkOS password reset request failed",
      );
    }

    return reply.send({
      message: "If an account with that email exists, a password reset link has been sent.",
    });
  });

  app.post("/password/reset/confirm", async (request, reply) => {
    if (!writeCorsHeaders(request, reply, options)) {
      return reply.code(403).send({
        state: "auth_failed",
        message: "Authentication request origin is not allowed.",
      });
    }
    const parsed = parsePasswordResetConfirmBody(request.body);
    if (!parsed.ok) {
      return reply.code(400).send(parsed.error);
    }

    try {
      await options.authKitClient.resetPassword({
        token: parsed.token,
        newPassword: parsed.newPassword,
      });
    } catch (error) {
      // VAY-2747: WorkOS also refuses weak and breached passwords here. Saying "expired link" for
      // those sent people to request new links that failed the same way.
      const failure = classifyPasswordResetError(error);
      request.log.warn(
        { workos: workosErrorDiagnostics(error), failure },
        "WorkOS password reset failed",
      );
      if (failure === "password_too_weak") {
        return reply.code(400).send({
          state: "auth_failed",
          code: "password_too_weak",
          message: PASSWORD_TOO_WEAK_MESSAGE,
        });
      }
      if (failure === "reset_link_invalid") {
        return reply.code(400).send({
          state: "auth_failed",
          code: "reset_link_invalid",
          message: "This reset link has expired or was already used. Please request a new link.",
        });
      }
      // An unknown refusal is logged above so its code can be added; it is no server error.
      if (failure === "refused") {
        return reply.code(400).send({
          state: "auth_failed",
          code: "password_reset_unavailable",
          message: "We couldn't reset your password just now. Please try again in a moment.",
        });
      }
      reply.header("retry-after", "5");
      return reply.code(503).send({
        state: "auth_unavailable",
        code: "password_reset_unavailable",
        message: "We couldn't reset your password just now. Please try again in a moment.",
      });
    }

    return reply.send({
      message: "Password reset successful. Please sign in with your new password.",
    });
  });

  app.get("/session", async (request, reply) => {
    const query = request.query as { surface?: string };
    const surface = parseSurfaceOrNull(query.surface);
    if (!surface) return sendUnsupportedSurface(reply);
    const surfacePolicy = getSurfacePolicy(surface, options);
    if (!writeCorsHeaders(request, reply, options)) {
      return reply.code(403).send({ error: "origin_rejected" });
    }
    const sealedSession = readCookie(request, SESSION_COOKIE, surfacePolicy);
    if (!sealedSession) {
      return sendTerminalSessionError(reply, surfacePolicy, options, "missing_session");
    }
    let session = await options.authKitClient.authenticateSession({ sealedSession });
    if (!session) {
      session = await options.authKitClient.refreshSession({ sealedSession });
    }
    if (!session) {
      return sendTerminalSessionError(reply, surfacePolicy, options, "invalid_session");
    }
    let resolution: IdentityResolution;
    try {
      resolution = await resolveExistingIdentity(
        session,
        options,
        surfacePolicy,
        organizationAccessOptionsFromRequest(request, surfacePolicy),
      );
    } catch (error) {
      if (error instanceof OrganizationSelectionRequiredError) {
        return sendOrganizationSelectionSessionResponse(
          reply,
          session,
          error,
          surfacePolicy,
          options,
        );
      }
      return reply.code(403).send(toAuthError(error));
    }
    const requestCsrfToken = readCsrfToken(request, surfacePolicy);
    const csrfToken =
      requestCsrfToken ??
      (surfacePolicy.firstPartySession ? randomBytes(24).toString("base64url") : undefined);
    const setCookieHeaders = surfacePolicy.firstPartySession
      ? authSessionCookieHeaders(resolution.session, csrfToken!, surfacePolicy, options)
      : [
          ...(resolution.session.sealedSession !== sealedSession
            ? authCookieHeaders(
                SESSION_COOKIE,
                resolution.session.sealedSession,
                60 * 60 * 24 * 7,
                surfacePolicy,
                options,
              )
            : []),
          ...selectedOrganizationCookieHeaders(resolution.session, surfacePolicy, options),
        ];
    if (setCookieHeaders.length > 0) {
      reply.header(
        "set-cookie",
        setCookieHeaders.length === 1 ? setCookieHeaders[0] : setCookieHeaders,
      );
    }
    return reply.send(
      toSessionResponse(
        resolution.session,
        resolution.user,
        csrfToken,
        resolution.organizationId,
        resolution.organizationKind,
        resolution.resourceScope,
      ),
    );
  });

  app.post("/session/refresh", async (request, reply) => {
    if (!writeCorsHeaders(request, reply, options)) {
      return reply.code(403).send({ error: "origin_rejected" });
    }
    const body = request.body as { organizationId?: string; surface?: string } | undefined;
    const surface = parseSurfaceOrNull(body?.surface);
    if (!surface) return sendUnsupportedSurface(reply);
    const surfacePolicy = getSurfacePolicy(surface, options);
    if (!passesCsrfCheck(request, options, surfacePolicy)) {
      return reply.code(403).send({ error: "csrf_rejected" });
    }
    const sealedSession = readCookie(request, SESSION_COOKIE, surfacePolicy);
    if (!sealedSession) {
      return sendTerminalSessionError(reply, surfacePolicy, options, "missing_session");
    }
    const session = await options.authKitClient.refreshSession({
      sealedSession,
      organizationId: body?.organizationId,
    });
    if (!session) {
      return sendTerminalSessionError(reply, surfacePolicy, options, "invalid_session");
    }
    let resolution: IdentityResolution;
    try {
      resolution = await resolveExistingIdentity(
        session,
        options,
        surfacePolicy,
        organizationAccessOptionsFromRequest(request, surfacePolicy, {
          explicitOrganizationSelection: Boolean(body?.organizationId),
        }),
      );
    } catch (error) {
      if (error instanceof OrganizationSelectionRequiredError) {
        return sendOrganizationSelectionSessionResponse(
          reply,
          session,
          error,
          surfacePolicy,
          options,
        );
      }
      return reply.code(403).send(toAuthError(error));
    }
    const csrfToken = readCsrfToken(request, surfacePolicy)!;
    const setCookieHeaders = surfacePolicy.firstPartySession
      ? authSessionCookieHeaders(resolution.session, csrfToken, surfacePolicy, options)
      : [
          ...authCookieHeaders(
            SESSION_COOKIE,
            resolution.session.sealedSession,
            60 * 60 * 24 * 7,
            surfacePolicy,
            options,
          ),
          ...selectedOrganizationCookieHeaders(resolution.session, surfacePolicy, options),
        ];
    reply
      .header("set-cookie", setCookieHeaders.length === 1 ? setCookieHeaders[0] : setCookieHeaders)
      .send(
        toSessionResponse(
          resolution.session,
          resolution.user,
          csrfToken,
          resolution.organizationId,
          resolution.organizationKind,
          resolution.resourceScope,
        ),
      );
  });

  app.post("/handoff/create", async (request, reply) => {
    if (!writeCorsHeaders(request, reply, options)) {
      return reply.code(403).send({ error: "origin_rejected" });
    }
    if (!options.handoffRepository) {
      return reply.code(503).send({ error: "handoff_unavailable" });
    }
    const parsed = parseHandoffCreateBody(request.body);
    if (!parsed.ok) {
      return reply.code(400).send(parsed.error);
    }

    const sourcePolicy = findSurfacePolicy(parsed.sourceSurface, options);
    const targetPolicy = findSurfacePolicy(parsed.targetSurface, options);
    if (
      !sourcePolicy ||
      !targetPolicy ||
      !sourcePolicy.firstPartySession ||
      !targetPolicy.firstPartySession ||
      !sourcePolicy.publicOrigin ||
      !targetPolicy.publicOrigin
    ) {
      return reply.code(409).send({ error: "handoff_not_enabled" });
    }
    if (!requestIsBoundToSurface(request, parsed.sourceSurface, options)) {
      return reply.code(403).send({ error: "origin_rejected" });
    }
    if (!passesCsrfCheck(request, options, sourcePolicy)) {
      return reply.code(403).send({ error: "csrf_rejected" });
    }

    const sealedSession = readCookie(request, SESSION_COOKIE, sourcePolicy);
    if (!sealedSession) {
      return sendTerminalSessionError(reply, sourcePolicy, options, "missing_session");
    }

    let session: AuthKitSession | null;
    try {
      session = await options.authKitClient.authenticateSession({ sealedSession });
      if (
        session &&
        (!session.sessionId ||
          !(await options.authKitClient.isSessionActive({
            sessionId: session.sessionId,
            workosUserId: session.user.id,
          })))
      ) {
        session = null;
      }
    } catch (error) {
      request.log.warn({ error }, "Unable to prepare WorkOS handoff session");
      return reply.code(503).send({ error: "handoff_retryable" });
    }
    if (!session) {
      return sendTerminalSessionError(reply, sourcePolicy, options, "invalid_session");
    }

    let resolution: IdentityResolution;
    try {
      resolution = await resolveExistingIdentity(
        session,
        options,
        sourcePolicy,
        organizationAccessOptionsFromRequest(request, sourcePolicy),
      );
    } catch (error) {
      if (error instanceof OrganizationSelectionRequiredError) {
        return sendOrganizationSelectionSessionResponse(
          reply,
          session,
          error,
          sourcePolicy,
          options,
        );
      }
      return reply.code(403).send(toAuthError(error));
    }

    const routingHints: AuthHandoffRoutingHints = {
      ...(parsed.routingHints.hotelId ? { hotelId: parsed.routingHints.hotelId } : {}),
      ...(parsed.routingHints.propertyId ? { propertyId: parsed.routingHints.propertyId } : {}),
      organizationId: parsed.routingHints.organizationId ?? resolution.organizationId,
      workosOrganizationId:
        parsed.routingHints.workosOrganizationId ?? resolution.session.organizationId,
    };
    const expiresAt = new Date(Date.now() + AUTH_HANDOFF_TTL_MS);
    let code: string | null = null;
    for (let attempt = 0; attempt < 3 && !code; attempt += 1) {
      const candidate = randomBytes(32).toString("base64url");
      const stored = await options.handoffRepository.create({
        codeDigest: digestHandoffCode(candidate),
        expiresAt,
        routingHints,
        sealedSession: resolution.session.sealedSession,
        sourcePublicOrigin: sourcePolicy.publicOrigin,
        sourceSurface: parsed.sourceSurface,
        targetPath: parsed.targetPath,
        targetPublicOrigin: targetPolicy.publicOrigin,
        targetSurface: parsed.targetSurface,
      });
      if (stored) code = candidate;
    }
    if (!code) {
      return reply.code(503).send({ error: "handoff_unavailable" });
    }

    persistRefreshedSessionCookie(reply, sealedSession, resolution.session, sourcePolicy, options);
    const destination = new URL("/handoff", targetPolicy.publicOrigin);
    destination.hash = new URLSearchParams({ code }).toString();
    reply.header("Cache-Control", "private, no-store");
    return reply.send({
      destination: destination.toString(),
      expiresInSeconds: AUTH_HANDOFF_TTL_MS / 1000,
    });
  });

  app.post("/handoff/redeem", async (request, reply) => {
    if (!writeCorsHeaders(request, reply, options)) {
      return reply.code(403).send({ error: "origin_rejected" });
    }
    if (!options.handoffRepository) {
      return reply.code(503).send({ error: "handoff_unavailable" });
    }
    const parsed = parseHandoffRedeemBody(request.body);
    if (!parsed.ok) {
      return reply.code(400).send(parsed.error);
    }
    const targetPolicy = findSurfacePolicy(parsed.targetSurface, options);
    if (!targetPolicy || !targetPolicy.firstPartySession || !targetPolicy.publicOrigin) {
      return reply.code(409).send({ error: "handoff_not_enabled" });
    }
    if (!requestIsBoundToSurface(request, parsed.targetSurface, options)) {
      return reply.code(403).send({ error: "origin_rejected" });
    }

    const redemptionId = randomUUID();
    let handoff: AuthSessionHandoff | null;
    try {
      handoff = await options.handoffRepository.claim({
        codeDigest: digestHandoffCode(parsed.code),
        now: new Date(),
        redemptionId,
        targetPublicOrigin: targetPolicy.publicOrigin,
        targetSurface: parsed.targetSurface,
      });
    } catch (error) {
      request.log.warn({ error }, "Unable to claim WorkOS handoff session");
      return reply.code(503).send({ error: "handoff_retryable" });
    }
    if (!handoff) {
      return sendTerminalHandoffError(reply);
    }

    let session: AuthKitSession | null;
    try {
      session = await options.authKitClient.authenticateSession({
        sealedSession: handoff.sealedSession,
      });
      if (
        session &&
        (!session.sessionId ||
          !(await options.authKitClient.isSessionActive({
            sessionId: session.sessionId,
            workosUserId: session.user.id,
          })))
      ) {
        session = null;
      }
      if (
        session &&
        handoff.routingHints.workosOrganizationId &&
        session.organizationId !== handoff.routingHints.workosOrganizationId
      ) {
        session = await options.authKitClient.refreshSession({
          sealedSession: handoff.sealedSession,
          ...(handoff.routingHints.workosOrganizationId
            ? { organizationId: handoff.routingHints.workosOrganizationId }
            : {}),
        });
      }
    } catch (error) {
      await options.handoffRepository.release({ redemptionId });
      request.log.warn({ error }, "Unable to refresh WorkOS handoff session");
      return reply.code(503).send({ error: "handoff_retryable" });
    }
    if (!session) {
      await options.handoffRepository.complete({ now: new Date(), redemptionId });
      return sendTerminalHandoffError(reply);
    }

    let resolution: IdentityResolution;
    try {
      resolution = await resolveExistingIdentity(
        session,
        options,
        targetPolicy,
        organizationAccessOptionsFromRequest(request, targetPolicy, {
          explicitOrganizationSelection: Boolean(handoff.routingHints.workosOrganizationId),
          selectedWorkosOrganizationId:
            handoff.routingHints.workosOrganizationId ?? session.organizationId ?? null,
        }),
      );
    } catch (error) {
      if (isTerminalHandoffAuthorizationError(error)) {
        await options.handoffRepository.complete({ now: new Date(), redemptionId });
        request.log.info({ error }, "WorkOS handoff is not authorized for target surface");
        return sendTerminalHandoffError(reply);
      }
      await options.handoffRepository.release({ redemptionId });
      request.log.warn({ error }, "Unable to resolve WorkOS handoff authorization");
      return reply.code(503).send({ error: "handoff_retryable" });
    }
    if (
      (handoff.routingHints.organizationId &&
        handoff.routingHints.organizationId !== resolution.organizationId) ||
      (handoff.routingHints.workosOrganizationId &&
        handoff.routingHints.workosOrganizationId !== resolution.session.organizationId)
    ) {
      await options.handoffRepository.complete({ now: new Date(), redemptionId });
      return sendTerminalHandoffError(reply);
    }

    const completed = await options.handoffRepository.complete({
      now: new Date(),
      redemptionId,
    });
    if (!completed) {
      return sendTerminalHandoffError(reply);
    }

    const csrfToken = randomBytes(24).toString("base64url");
    reply
      .headers({
        "Cache-Control": "private, no-store",
        "set-cookie": authSessionCookieHeaders(
          resolution.session,
          csrfToken,
          targetPolicy,
          options,
        ),
      })
      .send({
        routingHints: {
          ...handoff.routingHints,
          organizationId: resolution.organizationId,
          workosOrganizationId: resolution.session.organizationId,
        },
        targetPath: handoff.targetPath,
      });
  });

  app.post("/onboarding", async (request, reply) => {
    if (!writeCorsHeaders(request, reply, options)) {
      return reply.code(403).send({ error: "origin_rejected" });
    }
    const parsed = parseOnboardingBody(request.body);
    if (!parsed.ok) {
      return reply.code(400).send(parsed.error);
    }
    const surfacePolicy = getSurfacePolicy(parsed.surface, options);
    if (!passesCsrfCheck(request, options, surfacePolicy)) {
      return reply.code(403).send({ error: "csrf_rejected" });
    }
    const sealedSession = readCookie(request, SESSION_COOKIE, surfacePolicy);
    if (!sealedSession) {
      return reply.code(401).send({ error: "missing_session" });
    }
    const session = await options.authKitClient.authenticateSession({ sealedSession });
    if (!session) {
      return reply.code(401).send({ error: "invalid_session" });
    }
    persistRefreshedSessionCookie(reply, sealedSession, session, surfacePolicy, options);

    let baseResolution: IdentityResolution;
    try {
      baseResolution = await resolveExistingIdentity(
        session,
        options,
        surfacePolicy,
        organizationAccessOptionsFromRequest(request, surfacePolicy),
      );
    } catch (error) {
      return reply.code(403).send(toAuthError(error));
    }
    persistRefreshedSessionCookie(
      reply,
      sealedSession,
      baseResolution.session,
      surfacePolicy,
      options,
    );

    let inviteResolution: HotelAccountInviteOnboardingResolution | null = null;
    if (parsed.inviteCode !== undefined) {
      if (!options.hotelAccountInviteOnboarding) {
        return reply.code(503).send({
          state: "auth_failed",
          message: "Hotel account invitation onboarding is temporarily unavailable.",
        });
      }
      try {
        inviteResolution = await options.hotelAccountInviteOnboarding.resolveForOnboarding({
          code: parsed.inviteCode,
          now: new Date(),
          actorEmail: baseResolution.user.email,
        });
      } catch {
        return reply.code(503).send({
          state: "auth_failed",
          message: "Hotel account invitation onboarding is temporarily unavailable.",
        });
      }
      if (!inviteResolution) {
        return reply.code(403).send({
          state: "auth_failed",
          message: "This hotel account invitation is invalid or no longer available.",
        });
      }
    }

    if (baseResolution.organizationKind && !inviteResolution) {
      return reply.send(
        toSessionResponse(
          baseResolution.session,
          baseResolution.user,
          readCsrfToken(request, surfacePolicy),
          baseResolution.organizationId,
          baseResolution.organizationKind,
          baseResolution.resourceScope,
        ),
      );
    }

    let selectedSession: AuthKitSession;
    try {
      const signupOrganization = await createSignupOrganizationContext(
        options.authKitClient,
        parsed.surface,
        parsed.intent,
        session.user.email,
        session.user.id,
        inviteResolution?.organizationName,
        inviteResolution?.organizationExternalId,
      );
      const membership = await options.authKitClient.ensureSignupOrganizationMembership({
        workosUserId: session.user.id,
        workosOrganizationId: signupOrganization.workosOrganizationId,
        roleKey: signupOrganization.roleKey,
      });
      await options.lifecycleCommandBus.execute({
        commandType: "identity.access.grant",
        commandId: randomUUID(),
        idempotencyKey: inviteResolution
          ? `workos-onboarding:${baseResolution.user.userId}:hotel:invite:${inviteResolution.inviteId}`
          : `workos-onboarding:${baseResolution.user.userId}:${parsed.intent}`,
        audit: {
          actor: { kind: "user", userId: baseResolution.user.userId },
          source: "web",
          requestId: request.id,
          correlationId: session.sessionId,
          reason: "Hotel self-service onboarding",
          requestedAt: new Date().toISOString(),
        },
        payload: {
          userId: baseResolution.user.userId,
          organization: {
            kind: signupOrganization.kind,
            name: signupOrganization.name,
            workosOrgId: signupOrganization.workosOrganizationId,
            workosExternalId: signupOrganization.workosExternalId,
          },
          membership: {
            status: membership.status,
            roleKey: signupOrganization.roleKey,
            propertyAccessMode: membershipPropertyAccessModeForProvisioning(
              signupOrganization.kind,
              signupOrganization.roleKey,
            ),
            permissionKeys:
              signupOrganization.kind === "hotel_group"
                ? inviteResolution
                  ? [
                      "hotel_catalog.setup.read",
                      "hotel_catalog.setup.manage",
                      "hotel_catalog.products.manage",
                    ]
                  : ["hotel_catalog.setup.read", "hotel_catalog.setup.manage"]
                : undefined,
            workosMembershipId: membership.membershipId,
            workosRoleSlugs: membership.roleSlugs,
          },
        },
      });
      selectedSession = await selectSignupOrganizationSession(
        session,
        signupOrganization,
        options.authKitClient,
      );
    } catch (error) {
      return reply.code(403).send(toAuthError(error));
    }

    let resolution: IdentityResolution;
    try {
      resolution = await resolveOrCreateIdentity(
        selectedSession,
        request,
        options,
        surfacePolicy,
        organizationAccessOptionsFromRequest(request, surfacePolicy, { skipSelection: true }),
      );
    } catch (error) {
      return reply.code(403).send(toAuthError(error));
    }

    const csrfToken =
      readCsrfToken(request, surfacePolicy) ?? randomBytes(24).toString("base64url");
    reply.header(
      "set-cookie",
      authSessionCookieHeaders(resolution.session, csrfToken, surfacePolicy, options),
    );
    return reply.send(
      toSessionResponse(
        resolution.session,
        resolution.user,
        csrfToken,
        resolution.organizationId,
        resolution.organizationKind,
        resolution.resourceScope,
      ),
    );
  });

  app.post("/profile", async (request, reply) => {
    if (!writeCorsHeaders(request, reply, options)) {
      return reply.code(403).send({ error: "origin_rejected" });
    }
    const parsed = parseProfileBody(request.body);
    if (!parsed.ok) {
      return reply.code(400).send(parsed.error);
    }
    const surfacePolicy = getSurfacePolicy(parsed.surface, options);
    if (!passesCsrfCheck(request, options, surfacePolicy)) {
      return reply.code(403).send({ error: "csrf_rejected" });
    }
    const sealedSession = readCookie(request, SESSION_COOKIE, surfacePolicy);
    if (!sealedSession) {
      return reply.code(401).send({ error: "missing_session" });
    }
    const session = await options.authKitClient.authenticateSession({ sealedSession });
    if (!session) {
      return reply.code(401).send({ error: "invalid_session" });
    }
    persistRefreshedSessionCookie(reply, sealedSession, session, surfacePolicy, options);

    let resolution: IdentityResolution;
    try {
      resolution = await resolveExistingIdentity(
        session,
        options,
        surfacePolicy,
        organizationAccessOptionsFromRequest(request, surfacePolicy),
      );
    } catch (error) {
      return reply.code(403).send(toAuthError(error));
    }
    persistRefreshedSessionCookie(reply, sealedSession, resolution.session, surfacePolicy, options);

    let profilePictureUrl = parsed.profilePictureUrl;
    if (parsed.profilePictureMediaObjectId) {
      if (!resolution.organizationId) {
        return reply.code(403).send({
          state: "auth_failed",
          message: "Choose an organization before updating your profile picture.",
        });
      }
      const media = await resolveApprovedPublicProfileImage({
        repository: options.profileImageMediaRepository,
        mediaId: parsed.profilePictureMediaObjectId,
        actorUserId: resolution.user.userId,
        ownerOrganizationId: resolution.organizationId,
        allowedTargets: [
          {
            purpose: "identity.user.profile_image",
            resourceProduct: "platform",
            resourceType: "user_profile",
            resourceId: resolution.user.userId,
          },
        ],
      });
      if (!media.ok) {
        return reply.code(media.reason === "unavailable" ? 503 : 400).send({
          state: "auth_failed",
          message:
            media.reason === "unavailable"
              ? "Profile picture validation is temporarily unavailable."
              : "Choose a valid, approved profile picture.",
        });
      }
      profilePictureUrl = media.publicCdnUrl;
    }

    if (parsed.firstName !== undefined && parsed.lastName !== undefined) {
      await options.authKitClient.updateUserName({
        workosUserId: session.user.id,
        firstName: parsed.firstName,
        lastName: parsed.lastName,
      });
    }
    await options.lifecycleCommandBus.execute({
      commandType: "identity.user.profile.update",
      commandId: randomUUID(),
      idempotencyKey: `self-profile:${resolution.user.userId}:${request.id}`,
      audit: {
        actor: { kind: "user", userId: resolution.user.userId },
        source: "web",
        requestId: request.id,
        correlationId: session.sessionId,
        reason: "Self-service contact profile update",
        requestedAt: new Date().toISOString(),
      },
      payload: {
        userId: resolution.user.userId,
        ...(parsed.name !== undefined ? { name: parsed.name } : {}),
        ...(parsed.phone !== undefined ? { phone: parsed.phone } : {}),
        ...(parsed.profilePictureUrl !== undefined ? { profilePictureUrl } : {}),
        ...(parsed.profilePictureMediaObjectId !== undefined
          ? { profilePictureMediaObjectId: parsed.profilePictureMediaObjectId }
          : {}),
      },
    });

    return reply.send({ updated: true });
  });

  app.post("/logout", async (request, reply) => {
    if (!writeCorsHeaders(request, reply, options)) {
      return reply.code(403).send({ error: "origin_rejected" });
    }
    const body = request.body as { surface?: string; return_to?: string } | undefined;
    const surface = parseSurfaceOrNull(body?.surface);
    if (!surface) return sendUnsupportedSurface(reply);
    const surfacePolicy = getSurfacePolicy(surface, options);
    if (!passesCsrfCheck(request, options, surfacePolicy)) {
      return reply.code(403).send({ error: "csrf_rejected" });
    }
    const sealedSession = readCookie(request, SESSION_COOKIE, surfacePolicy);
    const returnTo = body?.return_to
      ? validateReturnTo(body.return_to, options.allowedOrigins)
      : (surfacePolicy.logoutReturnUrl ?? options.logoutReturnUrl);
    let logoutUrl = returnTo;
    if (sealedSession) {
      let session: AuthKitSession | null = null;
      try {
        session = await options.authKitClient.authenticateSession({ sealedSession });
      } catch (error) {
        request.log.warn({ error }, "Unable to authenticate WorkOS logout session");
      }
      const logoutSealedSession = session?.sealedSession ?? sealedSession;
      if (session) {
        const resolution = await resolveExistingIdentity(
          session,
          options,
          surfacePolicy,
          organizationAccessOptionsFromRequest(request, surfacePolicy),
        ).catch(() => null);
        try {
          await options.productAuditSink.record({
            action: "auth.logout",
            actorUserId: resolution?.user.userId,
            organizationId: resolution?.organizationId,
            workosUserId: session.user.id,
            workosOrgId: session.organizationId,
            workosSessionId: session.sessionId,
            requestId: request.id,
            occurredAt: new Date().toISOString(),
          });
        } catch (error) {
          request.log.warn({ error }, "Unable to record logout audit event");
        }
      }
      try {
        logoutUrl = await options.authKitClient.getLogoutUrl({
          sealedSession: logoutSealedSession,
          returnTo,
        });
      } catch (error) {
        request.log.warn({ error }, "Unable to create WorkOS logout URL");
      }
    }

    reply
      .headers({
        "set-cookie": clearAllAuthCookieHeaders(surfacePolicy, options),
      })
      .send({ logoutUrl });
  });

  // VAY-2259: the platform-admin bridge to the retired Python Marketplace API is gone.
  registerCompatibilityTokenRoute(app, options, {
    path: "/compat/booking-admin-token",
    surface: "booking-admin",
    userType: "hotel",
  });
  registerCompatibilityTokenRoute(app, options, {
    path: "/compat/pms-web-token",
    surface: "pms-web",
    userType: "hotel",
  });
};

function consumeEmailSendCooldown(
  cooldowns: Map<string, number>,
  key: string,
  now: number = Date.now(),
): { ok: true } | { ok: false; retryAfterSeconds: number } {
  const cooldownKey = key.toLowerCase();
  const expiresAt = cooldowns.get(cooldownKey);
  if (expiresAt && expiresAt > now) {
    return { ok: false, retryAfterSeconds: Math.ceil((expiresAt - now) / 1000) };
  }
  cooldowns.set(cooldownKey, now + EMAIL_SEND_COOLDOWN_MS);
  return { ok: true };
}

function sendEmailSendCooldownResponse(reply: FastifyReply, retryAfterSeconds: number) {
  return reply.code(429).header("retry-after", String(retryAfterSeconds)).send({
    state: "auth_failed",
    message: EMAIL_SEND_COOLDOWN_MESSAGE,
  });
}

function parseSurface(value: string | undefined): AuthSurface {
  if (!value) return DEFAULT_SURFACE;
  if (value === "platform-admin" || value === "booking-admin" || value === "pms-web") {
    return value;
  }
  throw new Error(`Unsupported AuthKit surface: ${value}`);
}

// VAY-2271: a retired surface (marketplace-web, affiliate-dashboard) or a typo is a client
// error, not a server failure.
function parseSurfaceOrNull(value: string | undefined): AuthSurface | null {
  try {
    return parseSurface(value);
  } catch {
    return null;
  }
}

function sendUnsupportedSurface(reply: FastifyReply) {
  return reply.code(400).send({ error: "invalid_surface", message: "Unsupported auth surface." });
}

// VAY-2271: every first-party client names its surface; the retired Marketplace app was the
// only one that left it out.
function parseRequiredSurface(value: unknown): AuthSurface {
  if (typeof value !== "string" || !value) {
    throw new Error("AuthKit surface is required");
  }
  return parseSurface(value);
}

function parseHandoffCreateBody(body: unknown):
  | {
      ok: true;
      routingHints: AuthHandoffRoutingHints;
      sourceSurface: AuthSurface;
      targetPath: string;
      targetSurface: AuthSurface;
    }
  | { ok: false; error: { error: string } } {
  if (!body || typeof body !== "object") {
    return { ok: false, error: { error: "invalid_handoff" } };
  }
  const input = body as {
    routingHints?: unknown;
    sourceSurface?: unknown;
    targetPath?: unknown;
    targetSurface?: unknown;
  };
  let sourceSurface: AuthSurface;
  let targetSurface: AuthSurface;
  try {
    if (typeof input.sourceSurface !== "string" || typeof input.targetSurface !== "string") {
      throw new Error("Missing handoff surface");
    }
    sourceSurface = parseSurface(input.sourceSurface);
    targetSurface = parseSurface(input.targetSurface);
  } catch {
    return { ok: false, error: { error: "invalid_handoff_surface" } };
  }
  if (sourceSurface === targetSurface) {
    return { ok: false, error: { error: "invalid_handoff_surface" } };
  }
  const targetPath = typeof input.targetPath === "string" ? input.targetPath : "/";
  if (!isSafeHandoffTargetPath(targetPath)) {
    return { ok: false, error: { error: "invalid_handoff_target" } };
  }
  const routingHints = parseHandoffRoutingHints(input.routingHints);
  if (!routingHints) {
    return { ok: false, error: { error: "invalid_handoff_hints" } };
  }
  return { ok: true, routingHints, sourceSurface, targetPath, targetSurface };
}

function parseHandoffRedeemBody(
  body: unknown,
):
  | { ok: true; code: string; targetSurface: AuthSurface }
  | { ok: false; error: { error: string } } {
  if (!body || typeof body !== "object") {
    return { ok: false, error: { error: "invalid_handoff" } };
  }
  const input = body as { code?: unknown; targetSurface?: unknown };
  if (
    typeof input.code !== "string" ||
    input.code.length < 32 ||
    input.code.length > 128 ||
    !/^[A-Za-z0-9_-]+$/.test(input.code) ||
    typeof input.targetSurface !== "string"
  ) {
    return { ok: false, error: { error: "invalid_handoff" } };
  }
  try {
    return {
      ok: true,
      code: input.code,
      targetSurface: parseSurface(input.targetSurface),
    };
  } catch {
    return { ok: false, error: { error: "invalid_handoff_surface" } };
  }
}

function parseHandoffRoutingHints(value: unknown): AuthHandoffRoutingHints | null {
  if (value === undefined) return {};
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const input = value as Record<string, unknown>;
  if (
    Object.keys(input).some(
      (key) => !["hotelId", "organizationId", "propertyId", "workosOrganizationId"].includes(key),
    )
  ) {
    return null;
  }
  const result: AuthHandoffRoutingHints = {};
  for (const key of ["hotelId", "organizationId", "propertyId", "workosOrganizationId"] as const) {
    const candidate = input[key];
    if (candidate === undefined) continue;
    if (typeof candidate !== "string") return null;
    const normalized = candidate.trim();
    if (!normalized || normalized.length > 256) return null;
    result[key] = normalized;
  }
  return result;
}

function isSafeHandoffTargetPath(value: string): boolean {
  if (value.length > 2048 || !value.startsWith("/") || value.startsWith("//")) return false;
  let decoded = value;
  try {
    for (let index = 0; index < 4; index += 1) {
      const next = decodeURIComponent(decoded);
      if (next === decoded) break;
      decoded = next;
    }
    if (!decoded.startsWith("/") || decoded.startsWith("//") || decoded.includes("\\")) {
      return false;
    }
    const url = new URL(decoded, "https://handoff.vayada.local");
    return url.origin === "https://handoff.vayada.local" && !url.hash;
  } catch {
    return false;
  }
}

function digestHandoffCode(code: string): string {
  return createHash("sha256").update(code).digest("hex");
}

type GoogleOAuthFlow = "login" | "signup";

type GoogleOAuthState = {
  provider: "google";
  flow: GoogleOAuthFlow;
  surface: AuthSurface;
  intent?: AuthSignupIntent;
  acceptedAgreements?: HotelAccountAgreementVersions;
  returnTo: string;
  errorReturnTo: string;
  nonce: string;
  issuedAt: number;
};

function parseGoogleOAuthStartQuery(
  request: FastifyRequest,
  options: AuthSessionRouteOptions,
):
  | {
      ok: true;
      flow: GoogleOAuthFlow;
      surface: AuthSurface;
      intent?: AuthSignupIntent;
      acceptedAgreements?: HotelAccountAgreementVersions;
      returnTo: string;
      errorReturnTo: string;
      loginHint?: string;
    }
  | { ok: false; error: { error: string; message: string } } {
  const query = request.query as {
    flow?: unknown;
    surface?: unknown;
    type?: unknown;
    intent?: unknown;
    return_to?: unknown;
    error_return_to?: unknown;
    login_hint?: unknown;
    accepted_terms?: unknown;
    accepted_dpa?: unknown;
  };
  const flow = query.flow === "signup" ? "signup" : "login";
  let surface: AuthSurface;
  let intent: AuthSignupIntent | undefined;
  try {
    surface = parseSurface(typeof query.surface === "string" ? query.surface : undefined);
  } catch {
    return { ok: false, error: { error: "invalid_surface", message: "Unsupported auth surface." } };
  }
  let acceptedAgreements: HotelAccountAgreementVersions | undefined;
  if (flow === "signup") {
    const rawIntent = typeof query.type === "string" ? query.type : query.intent;
    try {
      intent = parseSignupIntent(surface, typeof rawIntent === "string" ? rawIntent : undefined);
    } catch {
      return {
        ok: false,
        error: { error: "invalid_signup", message: "Unsupported Google signup request." },
      };
    }
    if (query.accepted_terms !== undefined || query.accepted_dpa !== undefined) {
      const accepted = { termsVersion: query.accepted_terms, dpaVersion: query.accepted_dpa };
      if (!isCurrentHotelAccountAgreements(accepted))
        return {
          ok: false,
          error: { error: AGREEMENTS_OUTDATED, message: AGREEMENTS_OUTDATED_MESSAGE },
        };
      acceptedAgreements = accepted;
    }
  }
  const surfaceOrigin = options.surfacePolicies?.[surface]?.publicOrigin;
  const returnTo = safeAllowedReturnTo(query.return_to, options, surfaceOrigin);
  const errorReturnTo = safeAllowedReturnTo(query.error_return_to, options, surfaceOrigin);
  if (!returnTo || !errorReturnTo) {
    return {
      ok: false,
      error: { error: "invalid_return_to", message: "OAuth return URL is not allowed." },
    };
  }
  return {
    ok: true,
    flow,
    surface,
    intent,
    acceptedAgreements,
    returnTo,
    errorReturnTo,
    loginHint: typeof query.login_hint === "string" ? query.login_hint : undefined,
  };
}

function safeAllowedReturnTo(
  value: unknown,
  options: AuthSessionRouteOptions,
  requiredOrigin?: string,
): string | null {
  if (typeof value !== "string" || !value) return null;
  try {
    const url = new URL(value);
    return options.allowedOrigins.includes(url.origin) &&
      (!requiredOrigin || url.origin === requiredOrigin)
      ? url.toString()
      : null;
  } catch {
    return null;
  }
}

function googleOAuthCallbackUrl(
  request: FastifyRequest,
  surfacePolicy: AuthSurfacePolicy,
  options: AuthSessionRouteOptions,
): string | null {
  const callbackOrigin = surfacePolicy.firstPartySession
    ? surfacePolicy.publicOrigin
    : options.compatibilityCallbackOrigin;
  if (!callbackOrigin || !options.allowedOrigins.includes(callbackOrigin)) return null;

  const forwardedOrigin = readForwardedOrigin(request);
  if (
    (surfacePolicy.firstPartySession && !forwardedOrigin.present) ||
    (forwardedOrigin.present && forwardedOrigin.origin !== callbackOrigin)
  ) {
    return null;
  }
  return `${callbackOrigin}/auth/oauth/google/callback`;
}

function readForwardedOrigin(
  request: FastifyRequest,
): { present: false } | { present: true; origin: string | null } {
  const forwardedProto = firstProxyHeaderValue(request.headers["x-forwarded-proto"]);
  const forwardedHost = firstProxyHeaderValue(request.headers["x-forwarded-host"]);
  if (!forwardedProto && !forwardedHost) return { present: false };
  const proto = forwardedProto ?? request.protocol;
  const host = forwardedHost ?? firstProxyHeaderValue(request.headers.host);
  if (!host || !["http", "https"].includes(proto.toLowerCase())) {
    return { present: true, origin: null };
  }
  try {
    const url = new URL(`${proto.toLowerCase()}://${host}`);
    if (url.username || url.password || url.pathname !== "/" || url.search || url.hash) {
      return { present: true, origin: null };
    }
    return { present: true, origin: url.origin };
  } catch {
    return { present: true, origin: null };
  }
}

function requestIsBoundToSurface(
  request: FastifyRequest,
  surface: AuthSurface,
  options: AuthSessionRouteOptions,
): boolean {
  const expectedOrigin = getSurfacePolicy(surface, options).publicOrigin;
  if (!expectedOrigin || !options.allowedOrigins.includes(expectedOrigin)) return false;
  const forwardedOrigin = readForwardedOrigin(request);
  return (
    request.headers.origin === expectedOrigin &&
    forwardedOrigin.present &&
    forwardedOrigin.origin === expectedOrigin
  );
}

function firstProxyHeaderValue(value: string | string[] | undefined): string | undefined {
  const first = Array.isArray(value) ? value[0] : value;
  return first?.split(",", 1)[0]?.trim() || undefined;
}

function createOAuthState(
  options: AuthSessionRouteOptions,
  input: Omit<GoogleOAuthState, "nonce" | "issuedAt">,
): { value: string; nonce: string } {
  const nonce = randomBytes(18).toString("base64url");
  const payload: GoogleOAuthState = {
    ...input,
    nonce,
    issuedAt: Date.now(),
  };
  return { value: signAuthState(payload, options.oauthStateSecret), nonce };
}

function readOAuthState(
  value: string,
  options: AuthSessionRouteOptions,
): { ok: true; value: GoogleOAuthState } | { ok: false } {
  const parsed = readAuthState(value, options.oauthStateSecret);
  if (!isGoogleOAuthState(parsed)) return { ok: false };
  if (Date.now() - parsed.issuedAt > OAUTH_STATE_MAX_AGE_SECONDS * 1000) return { ok: false };
  return { ok: true, value: parsed };
}

function createPasswordSignupVerificationState(
  options: AuthSessionRouteOptions,
  input: Omit<PasswordSignupVerificationState, "kind">,
): string {
  return signAuthState(
    {
      ...input,
      kind: "password-signup",
      email: input.email.trim().toLowerCase(),
    },
    options.oauthStateSecret,
  );
}

/** The password call may take ~7.7 s and the PMS gateway gives up after 10 s (VAY-2604). */
const UNFINISHED_SIGNUP_LOOKUP_MS = 2_000;

/**
 * VAY-2735: a hotel that left sign-up before entering its email code signs in with the right
 * password (WorkOS asks for the code only after accepting it). Answer with the signed sign-up state
 * again, so the code also creates its hotel account. Only for an account that signed up itself as
 * a hotel, never finished, belongs to no organization and was never invited; anyone else, or a
 * failed or slow lookup, gets the answer as it was. The sign-up's agreements aren't in it: the apps ask an
 * account with none for them.
 */
async function withUnfinishedSignup(
  mapped: VayadaAuthStateResponse,
  loginEmail: string,
  surface: AuthSurface,
  request: FastifyRequest,
  options: AuthSessionRouteOptions,
): Promise<VayadaAuthStateResponse & { flow?: "signup"; intent?: AuthSignupIntent }> {
  const intent: AuthSignupIntent = "hotel";
  const { listMembershipOrganizations } = options.identityRepository;
  if (
    mapped.state !== "email_verification_required" ||
    !mapped.pendingAuthenticationToken ||
    !signupIntentsForSurface(surface).includes(intent) ||
    !listMembershipOrganizations
  )
    return mapped;
  const pendingAuthenticationToken = mapped.pendingAuthenticationToken;
  const lookup = async () => {
    const email = loginEmail.trim().toLowerCase();
    const account = await options.authKitClient.findUserByEmail({ email });
    if (
      !account ||
      account.email.trim().toLowerCase() !== email ||
      account.emailVerified ||
      account.externalId ||
      account.signupFlow !== "signup" ||
      account.signupIntent !== intent
    )
      return mapped;
    // The WorkOS webhook may have made our user already; it has no organization until the code.
    const user = await options.identityRepository.findUserByProviderUserId("workos", account.id);
    if (user) {
      if (user.status !== "active" || user.email.trim().toLowerCase() !== email) return mapped;
      const organizations = await listMembershipOrganizations.call(
        options.identityRepository,
        user.userId,
      );
      if (organizations.length) return mapped;
    }
    if ((await options.authKitClient.listInvitationCreatedAts({ email })).length) return mapped;
    return {
      ...mapped,
      pendingAuthenticationToken: createPasswordSignupVerificationState(options, {
        pendingAuthenticationToken,
        workosUserId: account.id,
        email,
        surface,
        intent,
      }),
      flow: "signup" as const,
      intent,
    };
  };
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      lookup(),
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(
          () => reject(new Error("Unfinished sign-up lookup timed out")),
          UNFINISHED_SIGNUP_LOOKUP_MS,
        );
      }),
    ]);
  } catch (error) {
    request.log.warn(safeErrorLog(error), "Unfinished sign-up could not be checked at sign-in");
    return mapped;
  } finally {
    clearTimeout(timer);
  }
}

function readPasswordSignupVerificationState(
  value: string,
  options: AuthSessionRouteOptions,
): PasswordSignupVerificationState | null {
  const parsed = readAuthState(value, options.oauthStateSecret);
  return isPasswordSignupVerificationState(parsed) ? parsed : null;
}

function signAuthState(value: unknown, secret: string): string {
  const encoded = Buffer.from(JSON.stringify(value)).toString("base64url");
  const signature = createHmac("sha256", secret).update(encoded).digest("base64url");
  return `${encoded}.${signature}`;
}

function readAuthState(value: string, secret: string): unknown {
  const [encoded, signature] = value.split(".");
  if (!encoded || !signature) return null;
  const expected = createHmac("sha256", secret).update(encoded).digest("base64url");
  if (!safeEqual(signature, expected)) return null;
  try {
    return JSON.parse(Buffer.from(encoded, "base64url").toString("utf8"));
  } catch {
    return null;
  }
}

function safeEqual(left: string, right: string): boolean {
  const leftBuffer = Buffer.from(left);
  const rightBuffer = Buffer.from(right);
  return leftBuffer.length === rightBuffer.length && timingSafeEqual(leftBuffer, rightBuffer);
}

function isGoogleOAuthState(value: unknown): value is GoogleOAuthState {
  if (!value || typeof value !== "object") return false;
  const state = value as Partial<GoogleOAuthState>;
  return (
    state.provider === "google" &&
    (state.flow === "login" || state.flow === "signup") &&
    typeof state.surface === "string" &&
    typeof state.returnTo === "string" &&
    typeof state.errorReturnTo === "string" &&
    typeof state.nonce === "string" &&
    typeof state.issuedAt === "number"
  );
}

function isPasswordSignupVerificationState(
  value: unknown,
): value is PasswordSignupVerificationState {
  if (!value || typeof value !== "object") return false;
  const state = value as Partial<PasswordSignupVerificationState>;
  return (
    state.kind === "password-signup" &&
    typeof state.pendingAuthenticationToken === "string" &&
    typeof state.workosUserId === "string" &&
    typeof state.email === "string" &&
    typeof state.surface === "string" &&
    (state.intent === undefined || typeof state.intent === "string")
  );
}

function redirectWithOAuthError(
  reply: FastifyReply,
  state: GoogleOAuthState,
  message: string,
  code?: string,
) {
  const url = new URL(state.errorReturnTo);
  url.searchParams.set("auth_error", message);
  if (code) url.searchParams.set("auth_error_code", code);
  return reply.redirect(url.toString());
}

function parsePasswordLoginBody(body: unknown):
  | {
      ok: true;
      email: string;
      password: string;
      surface: AuthSurface;
      organizationId?: string;
    }
  | {
      ok: false;
      error: { state: "auth_failed"; message: string };
    } {
  if (!body || typeof body !== "object") {
    return {
      ok: false,
      error: { state: "auth_failed", message: "Email and password are required." },
    };
  }
  const input = body as {
    email?: unknown;
    password?: unknown;
    surface?: unknown;
    organizationId?: unknown;
  };
  const email = typeof input.email === "string" ? input.email.trim() : "";
  const password = typeof input.password === "string" ? input.password : "";
  if (!email || !password) {
    return {
      ok: false,
      error: { state: "auth_failed", message: "Email and password are required." },
    };
  }
  try {
    const surface = parseSurface(typeof input.surface === "string" ? input.surface : undefined);
    const organizationId =
      typeof input.organizationId === "string" ? input.organizationId.trim() : "";
    return {
      ok: true,
      email,
      password,
      surface,
      ...(organizationId ? { organizationId } : {}),
    };
  } catch {
    return { ok: false, error: { state: "auth_failed", message: "Unsupported login surface." } };
  }
}

function statusForPasswordAuthFailure(state: string): 401 | 403 | 502 | 503 {
  if (state === "invalid_credentials") return 401;
  if (state === "auth_failed") return 502;
  // WorkOS is slow or down (VAY-2604): try again, nothing is wrong with the account.
  if (state === "auth_unavailable") return 503;
  return 403;
}

/** Logs why WorkOS refused a sign-in step and adds Retry-After when it was WorkOS being unavailable. */
function notePasswordAuthFailure(
  request: FastifyRequest,
  reply: FastifyReply,
  state: string,
  error: unknown,
  what: string,
): void {
  if (state === "auth_failed") request.log.error({ err: error }, `${what} failed`);
  if (state === "auth_unavailable") {
    request.log.warn({ workos: workosErrorDiagnostics(error) }, `${what} unavailable`);
    reply.header("retry-after", "5");
  }
}

async function filterPasswordOrganizationChoices(
  mapped: VayadaAuthStateResponse,
  repository: IdentityRepository,
  surfacePolicy: AuthSurfacePolicy,
): Promise<VayadaAuthStateResponse> {
  if (mapped.state !== "organization_selection_required" || !mapped.organizations?.length) {
    return mapped;
  }
  const organizations = await Promise.all(
    mapped.organizations.map(async (offered) => ({
      offered,
      organization: await repository.findOrganizationByWorkosOrgId(offered.id),
    })),
  );
  return {
    ...mapped,
    organizations: organizations
      .filter(
        ({ organization }) =>
          organization?.status === "active" &&
          matchesOrganizationKind(organization.kind, surfacePolicy.requiredOrganizationKind),
      )
      .map(({ offered }) => offered),
  };
}

async function recordPasswordLoginFailure(
  options: AuthSessionRouteOptions,
  request: FastifyRequest,
  surface: AuthSurface,
  failureReason: string,
  workos?: {
    workosUserId?: string;
    workosOrgId?: string;
    workosSessionId?: string;
  },
): Promise<void> {
  try {
    await options.productAuditSink.record({
      action: "auth.login.failed",
      authFlow: "login",
      surface,
      failureReason,
      workosUserId: workos?.workosUserId,
      workosOrgId: workos?.workosOrgId,
      workosSessionId: workos?.workosSessionId,
      requestId: request.id,
      occurredAt: new Date().toISOString(),
    });
  } catch (error) {
    request.log.error({ err: error }, "Password login failure audit write failed");
  }
}

function parsePasswordSignupBody(body: unknown):
  | {
      ok: true;
      email: string;
      password: string;
      surface: AuthSurface;
      intent?: AuthSignupIntent;
      acceptedAgreements?: HotelAccountAgreementVersions;
    }
  | {
      ok: false;
      error: { state: "auth_failed"; message: string };
    } {
  if (!body || typeof body !== "object") {
    return {
      ok: false,
      error: { state: "auth_failed", message: "Email and password are required." },
    };
  }
  const input = body as {
    email?: unknown;
    password?: unknown;
    surface?: unknown;
    type?: unknown;
    intent?: unknown;
    acceptedAgreements?: unknown;
  };
  const email = typeof input.email === "string" ? input.email.trim() : "";
  const password = typeof input.password === "string" ? input.password : "";
  if (!email || !password) {
    return {
      ok: false,
      error: { state: "auth_failed", message: "Email and password are required." },
    };
  }
  // VAY-2246: the sign-up tickbox's versions; anything but the current ones was read on an old page.
  if (
    input.acceptedAgreements !== undefined &&
    !isCurrentHotelAccountAgreements(input.acceptedAgreements)
  ) {
    return { ok: false, error: { state: "auth_failed", message: AGREEMENTS_OUTDATED_MESSAGE } };
  }
  try {
    const surface = parseRequiredSurface(input.surface);
    const rawIntent = typeof input.type === "string" ? input.type : input.intent;
    return {
      ok: true,
      email,
      password,
      surface,
      intent: parseSignupIntent(surface, typeof rawIntent === "string" ? rawIntent : undefined),
      ...(input.acceptedAgreements
        ? { acceptedAgreements: input.acceptedAgreements as HotelAccountAgreementVersions }
        : {}),
    };
  } catch {
    return { ok: false, error: { state: "auth_failed", message: "Unsupported signup request." } };
  }
}

const INVITE_ONBOARDING_SURFACES: readonly AuthSurface[] = ["booking-admin"];

function parseOnboardingBody(
  body: unknown,
):
  | { ok: true; surface: AuthSurface; intent: AuthSignupIntent; inviteCode?: string }
  | { ok: false; error: { state: "auth_failed"; message: string } } {
  if (!body || typeof body !== "object") {
    return {
      ok: false,
      error: { state: "auth_failed", message: "Onboarding account type is required." },
    };
  }
  const input = body as {
    surface?: unknown;
    type?: unknown;
    intent?: unknown;
    inviteCode?: unknown;
  };
  try {
    const surface = parseRequiredSurface(input.surface);
    const rawIntent = typeof input.type === "string" ? input.type : input.intent;
    if (rawIntent === "creator") {
      return { ok: false, error: { state: "auth_failed", message: CREATOR_SIGNUP_CLOSED_MESSAGE } };
    }
    if (rawIntent !== "hotel") {
      return {
        ok: false,
        error: { state: "auth_failed", message: "Choose hotel to continue." },
      };
    }
    const intent = parseSignupIntent(surface, rawIntent);
    const hasInviteCode = Object.prototype.hasOwnProperty.call(input, "inviteCode");
    if (!hasInviteCode) return { ok: true, surface, intent };
    // VAY-2262: Booking Admin hosts the hotel invite page.
    if (
      !INVITE_ONBOARDING_SURFACES.includes(surface) ||
      intent !== "hotel" ||
      typeof input.inviteCode !== "string" ||
      Object.keys(input).some((key) => !["surface", "type", "intent", "inviteCode"].includes(key))
    ) {
      return { ok: false, error: { state: "auth_failed", message: "Unsupported onboarding." } };
    }
    return { ok: true, surface, intent, inviteCode: input.inviteCode };
  } catch {
    return { ok: false, error: { state: "auth_failed", message: "Unsupported onboarding." } };
  }
}

function parseProfileBody(body: unknown):
  | {
      ok: true;
      surface: AuthSurface;
      name?: string;
      firstName?: string;
      lastName?: string;
      phone?: string | null;
      profilePictureUrl?: string | null;
      profilePictureMediaObjectId?: string | null;
    }
  | { ok: false; error: { state: "auth_failed"; message: string } } {
  if (!body || typeof body !== "object") {
    return {
      ok: false,
      error: { state: "auth_failed", message: "Profile details are required." },
    };
  }
  const input = body as {
    surface?: unknown;
    firstName?: unknown;
    lastName?: unknown;
    phone?: unknown;
    profilePictureUrl?: unknown;
    profilePictureMediaObjectId?: unknown;
  };
  const allowedKeys = new Set([
    "surface",
    "firstName",
    "lastName",
    "phone",
    "profilePictureUrl",
    "profilePictureMediaObjectId",
  ]);
  if (Object.keys(body).some((key) => !allowedKeys.has(key))) {
    return {
      ok: false,
      error: { state: "auth_failed", message: "Unsupported profile details." },
    };
  }
  try {
    const surface = parseRequiredSurface(input.surface);
    const hasFirstName = Object.prototype.hasOwnProperty.call(input, "firstName");
    const hasLastName = Object.prototype.hasOwnProperty.call(input, "lastName");
    const hasName = hasFirstName || hasLastName;
    const hasPhone = Object.prototype.hasOwnProperty.call(input, "phone");
    const hasProfilePictureUrl = Object.prototype.hasOwnProperty.call(input, "profilePictureUrl");
    const hasProfilePictureMediaObjectId = Object.prototype.hasOwnProperty.call(
      input,
      "profilePictureMediaObjectId",
    );
    if (
      hasFirstName !== hasLastName ||
      (hasFirstName && typeof input.firstName !== "string") ||
      (hasLastName && typeof input.lastName !== "string")
    ) {
      throw new Error("Invalid name");
    }
    if (hasPhone && typeof input.phone !== "string") throw new Error("Invalid phone");
    if (
      hasProfilePictureUrl !== hasProfilePictureMediaObjectId ||
      (hasProfilePictureUrl && typeof input.profilePictureUrl !== "string") ||
      (hasProfilePictureMediaObjectId && typeof input.profilePictureMediaObjectId !== "string")
    ) {
      throw new Error("Invalid profile picture");
    }
    const firstName =
      typeof input.firstName === "string" ? input.firstName.trim().replace(/\s+/g, " ") : "";
    const lastName =
      typeof input.lastName === "string" ? input.lastName.trim().replace(/\s+/g, " ") : "";
    const name = hasName ? `${firstName} ${lastName}` : "";
    const phone = typeof input.phone === "string" ? input.phone.trim() : "";
    const profilePictureUrl =
      typeof input.profilePictureUrl === "string" ? input.profilePictureUrl.trim() : "";
    const profilePictureMediaObjectId =
      typeof input.profilePictureMediaObjectId === "string"
        ? input.profilePictureMediaObjectId.trim()
        : "";
    if (
      (hasName &&
        (!firstName ||
          firstName.length > 60 ||
          !lastName ||
          lastName.length > 60 ||
          name.length > 120)) ||
      !isValidOptionalPhone(phone) ||
      profilePictureUrl.length > 2048 ||
      profilePictureMediaObjectId.length > 2048 ||
      Boolean(profilePictureUrl) !== Boolean(profilePictureMediaObjectId) ||
      (!hasName && !hasPhone && !hasProfilePictureUrl)
    ) {
      throw new Error("Invalid profile details");
    }
    if (profilePictureUrl && !profilePictureUrl.startsWith("staging/")) {
      const profilePicture = new URL(profilePictureUrl);
      const localHttpUrl =
        profilePicture.protocol === "http:" &&
        ["localhost", "127.0.0.1"].includes(profilePicture.hostname);
      if (profilePicture.protocol !== "https:" && !localHttpUrl) {
        throw new Error("Invalid profile picture URL");
      }
    }
    return {
      ok: true,
      surface,
      ...(hasName ? { name, firstName, lastName } : {}),
      ...(hasPhone ? { phone: phone || null } : {}),
      ...(hasProfilePictureUrl ? { profilePictureUrl: profilePictureUrl || null } : {}),
      ...(hasProfilePictureMediaObjectId
        ? { profilePictureMediaObjectId: profilePictureMediaObjectId || null }
        : {}),
    };
  } catch {
    return {
      ok: false,
      error: { state: "auth_failed", message: "Enter valid profile details to continue." },
    };
  }
}

function isValidOptionalPhone(phone: string): boolean {
  if (!phone) return true;
  if (phone.length > 64 || !/^\+?[0-9(][0-9\s().-]*$/.test(phone)) return false;
  const digitCount = phone.replace(/\D/g, "").length;
  return digitCount >= 7 && digitCount <= 15;
}

function parseEmailVerificationConfirmBody(body: unknown):
  | {
      ok: true;
      pendingAuthenticationToken: string;
      code: string;
      surface: AuthSurface;
      flow?: "login" | "signup";
      intent?: AuthSignupIntent;
    }
  | {
      ok: false;
      error: { state: "auth_failed"; message: string };
    } {
  if (!body || typeof body !== "object") {
    return {
      ok: false,
      error: { state: "auth_failed", message: "Verification token and code are required." },
    };
  }
  const input = body as {
    pendingAuthenticationToken?: unknown;
    code?: unknown;
    surface?: unknown;
    flow?: unknown;
    intent?: unknown;
  };
  const pendingAuthenticationToken =
    typeof input.pendingAuthenticationToken === "string"
      ? input.pendingAuthenticationToken.trim()
      : "";
  const code = typeof input.code === "string" ? input.code.trim() : "";
  if (!pendingAuthenticationToken || !code) {
    return {
      ok: false,
      error: { state: "auth_failed", message: "Verification token and code are required." },
    };
  }

  try {
    const surface = parseRequiredSurface(input.surface);
    const flow = input.flow === "signup" ? "signup" : "login";
    const intent =
      flow === "signup" && typeof input.intent === "string"
        ? parseSignupIntent(surface, input.intent)
        : undefined;
    return {
      ok: true,
      pendingAuthenticationToken,
      code,
      surface,
      flow,
      intent,
    };
  } catch {
    return {
      ok: false,
      error: { state: "auth_failed", message: "Unsupported verification request." },
    };
  }
}

function parseEmailVerificationResendBody(
  body: unknown,
):
  | { ok: true; emailVerificationId: string }
  | { ok: false; error: { state: "auth_failed"; message: string } } {
  if (!body || typeof body !== "object") {
    return {
      ok: false,
      error: { state: "auth_failed", message: "Verification state is required." },
    };
  }
  const input = body as { emailVerificationId?: unknown };
  const emailVerificationId =
    typeof input.emailVerificationId === "string" ? input.emailVerificationId.trim() : "";
  if (!emailVerificationId) {
    return {
      ok: false,
      error: { state: "auth_failed", message: "Verification state is required." },
    };
  }
  return { ok: true, emailVerificationId };
}

function parsePasswordResetRequestBody(
  body: unknown,
): { ok: true; email: string } | { ok: false; error: { state: "auth_failed"; message: string } } {
  if (!body || typeof body !== "object") {
    return {
      ok: false,
      error: { state: "auth_failed", message: "A valid email address is required." },
    };
  }
  const input = body as { email?: unknown };
  const email = typeof input.email === "string" ? input.email.trim() : "";
  if (!isLikelyEmail(email)) {
    return {
      ok: false,
      error: { state: "auth_failed", message: "A valid email address is required." },
    };
  }
  return { ok: true, email };
}

function parsePasswordResetConfirmBody(
  body: unknown,
):
  | { ok: true; token: string; newPassword: string }
  | { ok: false; error: { state: "auth_failed"; message: string } } {
  if (!body || typeof body !== "object") {
    return {
      ok: false,
      error: { state: "auth_failed", message: "Reset token and new password are required." },
    };
  }
  const input = body as { token?: unknown; newPassword?: unknown; new_password?: unknown };
  const token = typeof input.token === "string" ? input.token.trim() : "";
  const newPassword =
    typeof input.newPassword === "string"
      ? input.newPassword
      : typeof input.new_password === "string"
        ? input.new_password
        : "";
  if (!token || !newPassword) {
    return {
      ok: false,
      error: { state: "auth_failed", message: "Reset token and new password are required." },
    };
  }
  if (newPassword.length < PASSWORD_MIN_LENGTH) {
    return {
      ok: false,
      error: {
        state: "auth_failed",
        message: `Password must be at least ${PASSWORD_MIN_LENGTH} characters long.`,
      },
    };
  }
  return { ok: true, token, newPassword };
}

function isLikelyEmail(email: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}

function parseSignupIntent(surface: AuthSurface, value: string | undefined): AuthSignupIntent {
  const supported = signupIntentsForSurface(surface);
  if (supported.length === 0) {
    throw new Error(`Hosted signup is not supported for ${surface}`);
  }
  const intent = value;
  if (!intent) {
    throw new Error(`Hosted signup intent is required for ${surface}`);
  }
  if (!intent || !supported.includes(intent as AuthSignupIntent)) {
    throw new Error(`Unsupported hosted signup intent for ${surface}`);
  }
  return intent as AuthSignupIntent;
}

function signupIntentsForSurface(surface: AuthSurface): readonly AuthSignupIntent[] {
  switch (surface) {
    case "platform-admin":
      return [];
    case "booking-admin":
    case "pms-web":
      // VAY-2260: the Marketplace is closing; creator sign-ups are refused on every surface.
      return ["hotel"];
  }
}

async function createSignupOrganizationContext(
  authKitClient: AuthKitClient,
  surface: AuthSurface,
  signupIntent: AuthSignupIntent,
  loginHint: string | undefined,
  externalIdSuffix: string,
  organizationName?: string,
  organizationExternalId?: string,
): Promise<AuthSignupOrganizationContext> {
  const template = signupOrganizationTemplate(surface, signupIntent, loginHint, externalIdSuffix);
  const name = organizationName ?? template.name;
  const externalId = organizationExternalId ?? template.externalId;
  const organization = await authKitClient.createSignupOrganization({
    name,
    externalId,
    metadata: {
      auth_flow: "signup",
      surface,
      signup_intent: signupIntent,
      organization_kind: template.kind,
      role_key: template.roleKey,
    },
  });
  return {
    workosOrganizationId: organization.organizationId,
    workosExternalId: externalId,
    name,
    kind: template.kind,
    roleKey: template.roleKey,
  };
}

function signupOrganizationTemplate(
  surface: AuthSurface,
  signupIntent: AuthSignupIntent,
  loginHint: string | undefined,
  externalIdSuffix: string,
): { externalId: string; kind: OrganizationKind; name: string; roleKey: string } {
  const emailLabel = loginHint?.split("@")[0]?.trim();
  const displayName = emailLabel ? humanizeLabel(emailLabel) : null;
  switch (signupIntent) {
    case "admin":
      return {
        externalId: `vayada-signup:${surface}:admin:${externalIdSuffix}`,
        kind: "platform",
        name: displayName ? `${displayName} Platform Admin` : "Vayada Platform Admin",
        roleKey: "platform_admin",
      };
    case "hotel":
      return {
        externalId: `vayada-signup:${surface}:hotel:${externalIdSuffix}`,
        kind: "hotel_group",
        name: displayName ? `${displayName} Hotel Group` : "New Hotel Group",
        roleKey: "hotel_owner",
      };
  }
}

function humanizeLabel(value: string): string {
  const label = value
    .replace(/[^a-zA-Z0-9]+/g, " ")
    .trim()
    .replace(/\s+/g, " ");
  return (
    label
      .split(" ")
      .filter(Boolean)
      .map((part) => `${part[0]?.toUpperCase() ?? ""}${part.slice(1)}`)
      .join(" ") || "New"
  );
}

function getSurfacePolicy(
  surface: AuthSurface,
  options: AuthSessionRouteOptions,
): AuthSurfacePolicy {
  const configured = findSurfacePolicy(surface, options);
  if (!configured) {
    throw new Error(`AuthKit surface is not configured: ${surface}`);
  }
  return configured;
}

function findSurfacePolicy(
  surface: AuthSurface,
  options: AuthSessionRouteOptions,
): AuthSurfacePolicy | undefined {
  const defaultPlatformPolicy: AuthSurfacePolicy = {
    requiredOrganizationKind: options.requiredOrganizationKind,
    logoutReturnUrl: options.logoutReturnUrl,
    requiredMembershipRoleKey: "platform_admin",
  };
  if (surface === DEFAULT_SURFACE) {
    return { ...defaultPlatformPolicy, ...options.surfacePolicies?.[surface] };
  }
  return options.surfacePolicies?.[surface];
}

function validateReturnTo(rawReturnTo: string, allowedOrigins: string[]): string {
  let url: URL;
  try {
    url = new URL(rawReturnTo);
  } catch {
    throw new Error("Invalid AuthKit return_to URL");
  }
  if (!allowedOrigins.includes(url.origin)) {
    throw new Error("AuthKit return_to origin is not allowed");
  }
  return url.toString();
}

async function selectSignupOrganizationSession(
  session: AuthKitSession,
  signupOrganization: AuthSignupOrganizationContext,
  authKitClient: AuthKitClient,
): Promise<AuthKitSession> {
  if (session.organizationId === signupOrganization.workosOrganizationId) {
    return session;
  }
  const refreshed = await authKitClient.refreshSession({
    sealedSession: session.sealedSession,
    organizationId: signupOrganization.workosOrganizationId,
  });
  if (!refreshed || refreshed.organizationId !== signupOrganization.workosOrganizationId) {
    throw new Error("AuthKit signup organization session could not be selected");
  }
  return refreshed;
}

function registerCompatibilityTokenRoute(
  app: FastifyInstance,
  options: AuthSessionRouteOptions,
  route: { path: string; surface: AuthSurface; userType: string },
): void {
  app.post(route.path, async (request, reply) => {
    if (!writeCorsHeaders(request, reply, options)) {
      return reply.code(403).send({ error: "origin_rejected" });
    }
    const surfacePolicy = getSurfacePolicy(route.surface, options);
    if (!surfacePolicy.legacyJwtSecret) {
      return reply.code(404).send({ error: "legacy_compatibility_bridge_not_configured" });
    }
    if (!passesCsrfCheck(request, options, surfacePolicy)) {
      return reply.code(403).send({ error: "csrf_rejected" });
    }
    const sealedSession = readCookie(request, SESSION_COOKIE, surfacePolicy);
    if (!sealedSession) {
      return reply.code(401).send({ error: "missing_session" });
    }
    const session = await options.authKitClient.authenticateSession({ sealedSession });
    if (!session) {
      return reply.code(401).send({ error: "invalid_session" });
    }
    persistRefreshedSessionCookie(reply, sealedSession, session, surfacePolicy, options);
    let resolution: IdentityResolution;
    try {
      resolution = await resolveExistingIdentity(
        session,
        options,
        surfacePolicy,
        organizationAccessOptionsFromRequest(request, surfacePolicy, {
          requireResourceLink: true,
        }),
      );
    } catch (error) {
      if (error instanceof OrganizationSelectionRequiredError) {
        return sendOrganizationSelectionResponse(
          reply,
          error,
          readCsrfToken(request, surfacePolicy),
        );
      }
      return reply.code(403).send(toAuthError(error));
    }
    persistRefreshedSessionCookie(reply, sealedSession, resolution.session, surfacePolicy, options);
    const expiresIn = 15 * 60;
    const resourceScope = resolution.resourceScope
      ? { [resourceScopeKey(resolution.resourceScope)]: resolution.resourceScope.resourceIds }
      : undefined;
    await options.productAuditSink.record({
      action: "auth.compatibility_token.issued",
      actorUserId: resolution.user.userId,
      organizationId: resolution.organizationId,
      surface: route.surface,
      resourceScope,
      workosUserId: resolution.session.user.id,
      workosOrgId: resolution.session.organizationId,
      workosSessionId: resolution.session.sessionId,
      requestId: request.id,
      occurredAt: new Date().toISOString(),
    });
    return reply.send({
      accessToken: signLegacyMarketplaceJwt(
        {
          sub: resolution.user.userId,
          email: resolution.user.email,
          type: surfacePolicy.legacyJwtUserType ?? route.userType,
          org: resolution.organizationId,
          surface: route.surface,
          resources: resourceScope,
        },
        surfacePolicy.legacyJwtSecret,
        expiresIn,
      ),
      expiresIn,
      tokenType: "Bearer",
    });
  });
}

async function resolveOrCreateIdentity(
  session: AuthKitSession,
  request: FastifyRequest,
  options: AuthSessionRouteOptions,
  surfacePolicy: AuthSurfacePolicy,
  accessOptions: OrganizationAccessOptions = {},
  signupContext?: AuthSignupContext,
): Promise<IdentityResolution> {
  const { user, created } = await findOrCreateIdentityUser(
    session,
    request,
    options,
    signupContext,
  );
  if (signupContext) {
    if (!isMatchingSignupIdentity(user, session.user)) {
      throw new Error("Signup identity conflicts with the existing account.");
    }
    await options.lifecycleCommandBus.execute({
      commandType: "identity.access.grant",
      commandId: randomUUID(),
      idempotencyKey: `workos-signup-access:${session.user.id}:${signupContext.organization.workosOrganizationId}`,
      audit: {
        actor: { kind: "system", service: "apps/api-authkit" },
        source: "web",
        requestId: request.id,
        correlationId: session.sessionId,
        reason: "Complete signup after WorkOS identity webhook arrival",
        requestedAt: new Date().toISOString(),
      },
      payload: {
        userId: user.userId,
        ...hostedSignupAccessPayload(signupContext),
      },
    });
  }
  if (created || signupContext) {
    await options.authKitClient.updateUserExternalId({
      workosUserId: session.user.id,
      externalId: user.userId,
    });
  }
  const access = await resolveOrganizationAccess(
    session,
    user,
    options,
    surfacePolicy,
    accessOptions,
  );
  return { user, ...access };
}

async function findOrCreateIdentityUser(
  session: AuthKitSession,
  request: FastifyRequest,
  options: AuthSessionRouteOptions,
  signupContext?: AuthSignupContext,
): Promise<{ user: IdentityUser; created: boolean }> {
  const existing = await options.identityRepository.findUserByProviderUserId(
    "workos",
    session.user.id,
  );
  if (existing) return { user: existing, created: false };
  const result = await options.lifecycleCommandBus.execute({
    commandType: "identity.user.create",
    commandId: randomUUID(),
    idempotencyKey: `workos-jit:${session.user.id}`,
    audit: {
      actor: { kind: "system", service: "apps/api-authkit" },
      source: "web",
      requestId: request.id,
      correlationId: session.sessionId,
      reason: "AuthKit SSO/JIT first arrival",
      requestedAt: new Date().toISOString(),
    },
    payload: {
      email: session.user.email,
      name: session.user.name ?? undefined,
      initialStatus: "active",
      ...(signupContext
        ? {
            legacyUserType: signupContext.intent,
          }
        : {}),
      providerIdentity: {
        provider: "workos",
        providerUserId: session.user.id,
        providerEmailVerified: session.user.emailVerified,
      },
    },
  });
  if (!signupContext) {
    return {
      user: await findUserAfterLifecycle(options.identityRepository, session, result),
      created: true,
    };
  }
  const user = await options.identityRepository.findUserByProviderUserId("workos", session.user.id);
  if (!user) {
    throw new Error("Identity lifecycle command did not create a resolvable signup user");
  }
  return { user, created: true };
}

/** VAY-2246: the sign-up tickbox accepts the hotel terms and the DPA for the new hotel account. A failure
 * only logs: the account admin's banner asks again. */
async function recordSignupAgreements(
  request: FastifyRequest,
  options: AuthSessionRouteOptions,
  resolution: IdentityResolution,
  intent: AuthSignupIntent | undefined,
  accepted: HotelAccountAgreementVersions | undefined,
): Promise<void> {
  if (!accepted || intent !== "hotel" || !options.hotelAccountAgreements) return;
  if (resolution.organizationKind !== "hotel_group" || !resolution.organizationId) return;
  if (!isCurrentHotelAccountAgreements(accepted)) return;
  try {
    const recorded = await options.hotelAccountAgreements.accept({
      organizationId: resolution.organizationId,
      userId: resolution.user.userId,
      source: "signup",
      versions: accepted,
    });
    if (!recorded)
      request.log.warn(
        { organizationId: resolution.organizationId },
        "Sign-up agreements not recorded: the new user is not the account admin",
      );
  } catch (error) {
    request.log.error(
      { err: error, organizationId: resolution.organizationId },
      "Sign-up agreements could not be recorded",
    );
  }
}

function isMatchingSignupIdentity(user: IdentityUser, workosUser: AuthKitUser): boolean {
  return (
    user.status === "active" &&
    user.email.trim().toLowerCase() === workosUser.email.trim().toLowerCase()
  );
}

function hostedSignupAccessPayload(signupContext: AuthSignupContext) {
  return {
    organization: {
      kind: signupContext.organization.kind,
      name: signupContext.organization.name,
      workosOrgId: signupContext.organization.workosOrganizationId,
      workosExternalId: signupContext.organization.workosExternalId,
    },
    membership: {
      status: signupContext.membership?.status,
      roleKey: signupContext.organization.roleKey,
      propertyAccessMode: membershipPropertyAccessModeForProvisioning(
        signupContext.organization.kind,
        signupContext.organization.roleKey,
      ),
      permissionKeys: hostedSignupPermissionKeys(signupContext),
      workosMembershipId: signupContext.membership?.workosMembershipId,
      workosRoleSlugs: signupContext.membership?.workosRoleSlugs ?? [
        signupContext.organization.roleKey,
      ],
    },
  };
}

function hostedSignupPermissionKeys(signupContext: AuthSignupContext): PermissionKey[] | undefined {
  if (signupContext.organization.kind !== "hotel_group") return undefined;
  return ["hotel_catalog.setup.read", "hotel_catalog.setup.manage"];
}

async function resolveExistingIdentity(
  session: AuthKitSession,
  options: AuthSessionRouteOptions,
  surfacePolicy: AuthSurfacePolicy,
  accessOptions: OrganizationAccessOptions = {},
): Promise<IdentityResolution> {
  const verified = await options.tokenVerifier(session.accessToken);
  const user = await options.identityRepository.findUserByProviderUserId(
    "workos",
    verified.workosUserId,
  );
  if (!user) {
    throw new AuthAuthorizationError(`No internal user for WorkOS user ${verified.workosUserId}`);
  }
  const access = await resolveOrganizationAccess(
    { ...session, organizationId: verified.workosOrgId ?? session.organizationId },
    user,
    options,
    surfacePolicy,
    accessOptions,
  );
  return { user, ...access };
}

async function resolveLiveAdminTransferSession(
  request: FastifyRequest,
  reply: FastifyReply,
  options: AuthSessionRouteOptions,
  surfacePolicy: AuthSurfacePolicy,
): Promise<
  | {
      source: Parameters<AdminTransferCoordinator["start"]>[0];
      email: string;
    }
  | undefined
> {
  const sealedSession = readCookie(request, SESSION_COOKIE, surfacePolicy);
  if (!sealedSession) {
    sendTerminalSessionError(reply, surfacePolicy, options, "missing_session");
    return;
  }
  let session: AuthKitSession | null;
  try {
    session = await options.authKitClient.authenticateSession({ sealedSession });
    if (
      session &&
      (!session.sessionId ||
        !(await options.authKitClient.isSessionActive({
          sessionId: session.sessionId,
          workosUserId: session.user.id,
        })))
    )
      session = null;
  } catch (error) {
    request.log.warn(safeErrorLog(error), "Administrator transfer session check failed");
    reply.code(503).send({ error: "reauthentication_unavailable" });
    return;
  }
  if (!session) {
    sendTerminalSessionError(reply, surfacePolicy, options, "invalid_session");
    return;
  }
  let resolution: IdentityResolution;
  try {
    resolution = await resolveExistingIdentity(
      session,
      options,
      surfacePolicy,
      organizationAccessOptionsFromRequest(request, surfacePolicy),
    );
  } catch (error) {
    request.log.warn(safeErrorLog(error), "Administrator transfer identity check failed");
    reply.code(403).send({ error: "forbidden" });
    return;
  }
  persistRefreshedSessionCookie(reply, sealedSession, resolution.session, surfacePolicy, options);
  if (
    !resolution.organizationId ||
    !resolution.session.organizationId ||
    !resolution.session.sessionId
  ) {
    reply.code(403).send({ error: "forbidden" });
    return;
  }
  return {
    source: {
      organizationId: resolution.organizationId,
      actorUserId: resolution.user.userId,
      workosUserId: resolution.session.user.id,
      workosOrgId: resolution.session.organizationId,
      sessionId: resolution.session.sessionId,
    },
    // The email WorkOS signs this person in with (the re-login's password check and login hint).
    email: resolution.session.user.email,
  };
}

type IdentityResolution = {
  session: AuthKitSession;
  user: IdentityUser;
  organizationId?: string;
  organizationKind?: OrganizationKind;
  resourceScope?: {
    product: Product;
    resourceType: ResourceType;
    resourceIds: string[];
  };
};

async function findUserAfterLifecycle(
  repository: IdentityRepository,
  session: AuthKitSession,
  result: IdentityLifecycleCommandResult,
): Promise<IdentityUser> {
  const user = await repository.findUserByProviderUserId("workos", session.user.id);
  if (user) return user;
  if (result.userId) {
    return {
      userId: result.userId,
      email: session.user.email,
      status: "active",
    };
  }
  throw new Error("Identity lifecycle command did not create a resolvable user");
}

async function authenticateGoogleForSurface(
  options: AuthSessionRouteOptions,
  surfacePolicy: AuthSurfacePolicy,
  input: Parameters<AuthKitClient["authenticateWithCode"]>[0],
): Promise<AuthKitSession> {
  try {
    return await options.authKitClient.authenticateWithCode(input);
  } catch (error) {
    const mapped = mapWorkOSAuthError(error);
    if (mapped.state !== "organization_selection_required" || !mapped.pendingAuthenticationToken) {
      throw error;
    }
    // Only use organizations offered for this pending authentication by WorkOS.
    const offeredIds = [...new Set((mapped.organizations ?? []).map(({ id }) => id))];
    const organizations = await Promise.all(
      offeredIds.map((id) => options.identityRepository.findOrganizationByWorkosOrgId(id)),
    );
    const candidates = organizations.filter(
      (organization) =>
        organization?.status === "active" &&
        organization.workosOrgId &&
        offeredIds.includes(organization.workosOrgId) &&
        matchesOrganizationKind(organization.kind, surfacePolicy.requiredOrganizationKind),
    );
    if (candidates.length !== 1) throw error;
    const organizationId = candidates[0]!.workosOrgId!;
    const session = await options.authKitClient.authenticateWithOrganizationSelection({
      organizationId,
      pendingAuthenticationToken: mapped.pendingAuthenticationToken,
      ipAddress: input.ipAddress,
      userAgent: input.userAgent,
    });
    if (session.organizationId !== organizationId) {
      throw new Error("WorkOS returned a different organization after selection");
    }
    return session;
  }
}

async function resolveOrganizationAccess(
  session: AuthKitSession,
  user: IdentityUser,
  options: AuthSessionRouteOptions,
  surfacePolicy: AuthSurfacePolicy,
  accessOptions: OrganizationAccessOptions = {},
): Promise<Omit<IdentityResolution, "user">> {
  if (user.status !== "active") {
    throw new AuthAuthorizationError("User account is not active");
  }
  if (!session.organizationId) {
    if (!accessOptions.skipSelection) {
      return resolveSelectableOrganization(session, user, options, surfacePolicy, accessOptions);
    }
    throw new AuthAuthorizationError("AuthKit session is missing selected organization");
  }
  const organization = await options.identityRepository.findOrganizationByWorkosOrgId(
    session.organizationId,
  );
  if (!organization || !organization.workosOrgId) {
    throw new AuthAuthorizationError(
      `No WorkOS-managed organization for ${session.organizationId}`,
    );
  }
  if (organization.status !== "active") {
    throw new AuthAuthorizationError(`Organization ${organization.organizationId} is not active`);
  }
  if (!matchesOrganizationKind(organization.kind, surfacePolicy.requiredOrganizationKind)) {
    if (!accessOptions.skipSelection) {
      try {
        return await resolveSelectableOrganization(
          session,
          user,
          options,
          surfacePolicy,
          accessOptions,
        );
      } catch (error) {
        if (error instanceof OrganizationSelectionRequiredError) throw error;
        if (!(error instanceof AuthAuthorizationError)) throw error;
      }
    }
    throw new AuthAuthorizationError(
      `Selected organization must be ${requiredOrganizationKindLabel(
        surfacePolicy.requiredOrganizationKind,
      )}`,
    );
  }
  const membership = await options.identityRepository.findActiveMembership(
    user.userId,
    organization.organizationId,
  );
  if (!membership || membership.status !== "active") {
    throw new AuthAuthorizationError("No active membership for selected organization");
  }
  if (
    surfacePolicy.requiredMembershipRoleKey &&
    membership.roleKey !== surfacePolicy.requiredMembershipRoleKey
  ) {
    throw new AuthAuthorizationError(
      `Selected organization membership must be ${surfacePolicy.requiredMembershipRoleKey}`,
    );
  }
  if (shouldRequireOrganizationSelection(session, surfacePolicy, accessOptions)) {
    const candidates = await findSurfaceOrganizationCandidates(
      user.userId,
      options.identityRepository,
      surfacePolicy,
    );
    if (candidates.length > 1) {
      throw new OrganizationSelectionRequiredError(session, user, candidates);
    }
  }
  if (surfacePolicy.requiredResourceLink) {
    const links = await options.identityRepository.findLinkedResources(organization.organizationId);
    if (organization.kind === "hotel_group") {
      const resourceIds = await resolveHotelPropertyResourceIds(
        user,
        organization,
        membership,
        links,
        surfacePolicy.requiredResourceLink,
        options.propertyAccessRepository,
      );
      if (resourceIds.length === 0 && accessOptions.requireResourceLink) {
        throw missingResourceLinkError(surfacePolicy.requiredResourceLink);
      }
      return {
        session,
        organizationId: organization.organizationId,
        organizationKind: organization.kind,
        resourceScope: { ...surfacePolicy.requiredResourceLink, resourceIds },
      };
    }
    const matchingLinks = findRequiredResourceLinks(links, surfacePolicy.requiredResourceLink);
    if (matchingLinks.length === 0 && accessOptions.requireResourceLink) {
      throw missingResourceLinkError(surfacePolicy.requiredResourceLink);
    }
    if (matchingLinks.length === 0) {
      return {
        session,
        organizationId: organization.organizationId,
        organizationKind: organization.kind,
      };
    }
    return {
      session,
      organizationId: organization.organizationId,
      organizationKind: organization.kind,
      resourceScope: {
        ...surfacePolicy.requiredResourceLink,
        resourceIds: matchingLinks.map((link) => link.resourceId),
      },
    };
  }
  return {
    session,
    organizationId: organization.organizationId,
    organizationKind: organization.kind,
  };
}

async function resolveHotelPropertyResourceIds(
  user: IdentityUser,
  organization: IdentityOrganization,
  membership: IdentityMembership,
  links: IdentityResourceLink[],
  required: RequiredResourceLink,
  repository: PropertyAccessRepository | undefined,
): Promise<string[]> {
  if (!repository) {
    throw new Error("AuthKit session was rejected.");
  }
  let access: Awaited<ReturnType<typeof resolveEffectivePropertyAccess>>;
  try {
    access = await resolveEffectivePropertyAccess(
      {
        actor: { internalUserId: user.userId, status: user.status },
        selectedOrganization: {
          organizationId: organization.organizationId,
          kind: organization.kind,
          status: organization.status,
        },
        membership: {
          membershipId: membership.membershipId,
          roleKey: membership.roleKey,
          status: membership.status,
        },
        linkedResources: links as PropertyAccessContext["linkedResources"],
      } satisfies PropertyAccessContext,
      repository,
    );
  } catch (cause) {
    throw new Error("AuthKit session was rejected.", { cause });
  }
  if (!access) {
    throw new AuthAuthorizationError("Property access is not active");
  }
  const targetIds = new Set(
    findRequiredResourceLinks(links, required)
      .filter((link) => link.relationship === "owner" || link.relationship === "operator")
      .map((link) => link.resourceId),
  );
  return access.propertyIds.filter((propertyId) => targetIds.has(propertyId));
}

function missingResourceLinkError(required: RequiredResourceLink): AuthAuthorizationError {
  return new AuthAuthorizationError(
    `Selected organization is missing an active ${required.product}/${required.resourceType} resource link`,
  );
}

class OrganizationSelectionRequiredError extends Error {
  constructor(
    readonly session: AuthKitSession,
    readonly user: IdentityUser,
    readonly candidates: AuthOrganizationCandidate[],
  ) {
    super("Organization selection is required");
  }
}

class AuthAuthorizationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AuthAuthorizationError";
  }
}

// The account signed in but has no hotel workspace yet. Login pages offer hotel setup.
const HOTEL_WORKSPACE_REQUIRED = "hotel_workspace_required";
// Sign-up with an email that already has an account; the sign-up pages offer to sign in instead.
const ACCOUNT_EXISTS = "account_exists";
const ACCOUNT_EXISTS_MESSAGE = "This email already has a vayada account. Sign in instead.";

class HotelWorkspaceRequiredError extends AuthAuthorizationError {}

function isTerminalHandoffAuthorizationError(error: unknown): boolean {
  return (
    error instanceof AuthAuthorizationError || error instanceof OrganizationSelectionRequiredError
  );
}

async function resolveSelectableOrganization(
  session: AuthKitSession,
  user: IdentityUser,
  options: AuthSessionRouteOptions,
  surfacePolicy: AuthSurfacePolicy,
  accessOptions: OrganizationAccessOptions,
): Promise<Omit<IdentityResolution, "user">> {
  const candidates = await findSurfaceOrganizationCandidates(
    user.userId,
    options.identityRepository,
    surfacePolicy,
  );

  if (candidates.length === 1) {
    const candidate = candidates[0]!;
    const refreshed = await options.authKitClient.refreshSession({
      sealedSession: session.sealedSession,
      organizationId: candidate.workosOrganizationId,
    });
    if (refreshed?.organizationId !== candidate.workosOrganizationId) {
      const membership = await options.authKitClient.ensureSignupOrganizationMembership({
        workosUserId: session.user.id,
        workosOrganizationId: candidate.workosOrganizationId,
        roleKey: candidate.roleKey,
      });
      if (membership.status && membership.status !== "active") {
        throw new AuthAuthorizationError(
          "WorkOS organization membership is not active for selected organization",
        );
      }
      const retried = await options.authKitClient.refreshSession({
        sealedSession: session.sealedSession,
        organizationId: candidate.workosOrganizationId,
      });
      if (retried?.organizationId !== candidate.workosOrganizationId) {
        throw new AuthAuthorizationError(
          "Unable to refresh AuthKit session for selected organization",
        );
      }
      return resolveOrganizationAccess(retried, user, options, surfacePolicy, {
        ...accessOptions,
        skipSelection: true,
      });
    }
    return resolveOrganizationAccess(refreshed, user, options, surfacePolicy, {
      ...accessOptions,
      skipSelection: true,
    });
  }

  if (candidates.length > 1) {
    throw new OrganizationSelectionRequiredError(session, user, candidates);
  }

  if (accessOptions.allowMissingOrganization) {
    return { session };
  }

  const message = `No active ${requiredOrganizationKindLabel(
    surfacePolicy.requiredOrganizationKind,
  )} organization is available for this surface`;
  if (surfacePolicy.requiredOrganizationKind === "hotel_group") {
    // Only accounts that never belonged to a hotel get the setup offer; removed staff do not.
    const memberships =
      (await options.identityRepository.listMembershipOrganizations?.(user.userId)) ?? [];
    if (!memberships.some((membership) => membership.kind === "hotel_group")) {
      throw new HotelWorkspaceRequiredError(message);
    }
  }
  throw new AuthAuthorizationError(message);
}

function shouldRequireOrganizationSelection(
  session: AuthKitSession,
  surfacePolicy: AuthSurfacePolicy,
  accessOptions: OrganizationAccessOptions,
): boolean {
  return (
    surfacePolicy.requireExplicitOrganizationSelection === true &&
    accessOptions.skipSelection !== true &&
    accessOptions.explicitOrganizationSelection !== true &&
    Boolean(session.organizationId) &&
    accessOptions.selectedWorkosOrganizationId !== session.organizationId
  );
}

async function findSurfaceOrganizationCandidates(
  userId: string,
  repository: IdentityRepository,
  surfacePolicy: AuthSurfacePolicy,
): Promise<AuthOrganizationCandidate[]> {
  if (!repository.listMembershipOrganizations) {
    throw new Error("Identity repository does not support organization selection");
  }
  const memberships = await repository.listMembershipOrganizations(userId);
  return memberships
    .filter((membership) => isSurfaceOrganizationCandidate(membership, surfacePolicy))
    .map((membership) => ({
      organizationId: membership.organizationId,
      workosOrganizationId: membership.workosOrgId!,
      displayName: membership.name,
      kind: membership.kind,
      roleKey: membership.membership.roleKey,
    }));
}

function isSurfaceOrganizationCandidate(
  membership: IdentityMembershipOrganization,
  surfacePolicy: AuthSurfacePolicy,
): boolean {
  return (
    membership.status === "active" &&
    membership.membership.status === "active" &&
    Boolean(membership.workosOrgId) &&
    matchesOrganizationKind(membership.kind, surfacePolicy.requiredOrganizationKind) &&
    (!surfacePolicy.requiredMembershipRoleKey ||
      membership.membership.roleKey === surfacePolicy.requiredMembershipRoleKey)
  );
}

function sendOrganizationSelectionSessionResponse(
  reply: FastifyReply,
  session: AuthKitSession,
  error: OrganizationSelectionRequiredError,
  surfacePolicy: AuthSurfacePolicy,
  options: AuthSessionRouteOptions,
) {
  const csrfToken = randomBytes(24).toString("base64url");
  reply.headers({
    "set-cookie": [
      ...authCookieHeaders(
        SESSION_COOKIE,
        session.sealedSession,
        60 * 60 * 24 * 7,
        surfacePolicy,
        options,
      ),
      ...authCookieHeaders(CSRF_COOKIE, csrfToken, 60 * 60 * 24 * 7, surfacePolicy, options, {
        httpOnly: surfacePolicy.firstPartySession === true,
      }),
      ...clearSelectedOrganizationCookieHeaders(surfacePolicy, options),
    ],
  });
  return sendOrganizationSelectionResponse(reply, error, csrfToken);
}

function sendOrganizationSelectionResponse(
  reply: FastifyReply,
  error: OrganizationSelectionRequiredError,
  csrfToken?: string,
) {
  return reply.send({
    organizationSelectionRequired: true,
    csrfToken,
    organizations: error.candidates.map((candidate) => ({
      organizationId: candidate.organizationId,
      workosOrganizationId: candidate.workosOrganizationId,
      displayName: candidate.displayName,
      kind: candidate.kind,
    })),
    user: {
      id: error.user.userId,
      email: error.user.email,
      name: error.user.name ?? null,
      phone: error.user.phone ?? null,
      profilePictureUrl: error.user.profilePictureUrl ?? null,
      profilePictureMediaObjectId: error.user.profilePictureMediaObjectId ?? null,
      status: error.user.status,
      workosUserId: error.session.user.id,
    },
  });
}

const INVITATION_JOIN_UNAVAILABLE = {
  state: "auth_failed",
  message: "Invitations are temporarily unavailable. Please try again.",
};
const NOT_JOINED =
  "We could not finish joining this team. Ask the person who invited you to send a new invitation.";

type InvitationUnavailableReason = "invalid" | "expired" | "accepted" | "revoked" | "replaced";

function invitationUnavailable(reason: InvitationUnavailableReason) {
  return {
    state: "invitation_unavailable",
    reason,
    message: "This invitation link no longer works.",
  };
}

function parseInvitationJoinBody(
  body: unknown,
  requirePassword: boolean,
):
  | { ok: true; invitationToken: string; password: string; name?: string }
  | { ok: false; error: { state: "auth_failed"; message: string } } {
  const input = body && typeof body === "object" ? (body as Record<string, unknown>) : {};
  const invitationToken =
    typeof input.invitationToken === "string" ? input.invitationToken.trim() : "";
  const password = typeof input.password === "string" ? input.password : "";
  const name = typeof input.name === "string" ? input.name.trim().replace(/\s+/g, " ") : "";
  if (input.surface !== "pms-web" || !invitationToken || invitationToken.length > 512) {
    return {
      ok: false,
      error: { state: "auth_failed", message: "This invitation link is not valid." },
    };
  }
  if (requirePassword && (!password || password.length > 1024)) {
    return { ok: false, error: { state: "auth_failed", message: "Enter your password." } };
  }
  if (name.length > 200) {
    return { ok: false, error: { state: "auth_failed", message: "Your name is too long." } };
  }
  return { ok: true, invitationToken, password, ...(name ? { name } : {}) };
}

// Only the current pending invitation of an active hotel group can be joined. WorkOS answers for
// the token; Vayada answers for whether that provider invitation is still the current intent.
async function findJoinableInvitation(
  options: AuthSessionRouteOptions,
  repository: StaffInvitationJoinRepository,
  token: string,
): Promise<
  | {
      ok: true;
      invitation: AuthKitInvitation & { organizationId: string };
      details: StaffInvitationJoinDetails;
    }
  | { ok: false; reason: InvitationUnavailableReason }
> {
  let invitation: AuthKitInvitation;
  try {
    invitation = await options.authKitClient.findInvitationByToken({ token });
  } catch (error) {
    const status = workosErrorDiagnostics(error).status;
    if (status === 400 || status === 404 || status === 422) return { ok: false, reason: "invalid" };
    throw error;
  }
  if (invitation.state === "accepted" || invitation.state === "revoked") {
    return { ok: false, reason: invitation.state };
  }
  if (invitation.state === "expired" || !(Date.parse(invitation.expiresAt) > Date.now())) {
    return { ok: false, reason: "expired" };
  }
  const organizationId = invitation.organizationId;
  if (invitation.state !== "pending" || !organizationId) return { ok: false, reason: "invalid" };
  const details = await repository.findCurrent({
    providerInvitationId: invitation.id,
    workosOrganizationId: organizationId,
  });
  if (!details) return { ok: false, reason: "replaced" };
  if (details.email !== invitation.email.trim().toLowerCase()) {
    return { ok: false, reason: "invalid" };
  }
  return { ok: true, invitation: { ...invitation, organizationId }, details };
}

const PLACEHOLDER_CREATION_SKEW_MS = 5_000;

// The WorkOS API does not say whether a password is set. A user that signed in has lastSignInAt
// and an externalId, and every account Vayada creates carries auth_flow metadata. One with none of
// these, still unverified, and created in the same request as an invitation to its address (WorkOS
// stamps both with the same time) is the placeholder WorkOS made for it. Anything else logs in.
async function invitationPlaceholder(
  options: AuthSessionRouteOptions,
  invitee: AuthKitInvitee | null,
  email: string,
): Promise<AuthKitInvitee | null> {
  const unused = unusedInvitee(invitee, email);
  if (!unused) return null;
  const createdAt = Date.parse(unused.createdAt);
  if (!Number.isFinite(createdAt)) return null;
  const invitedAt = await options.authKitClient.listInvitationCreatedAts({ email });
  return invitedAt.some(
    (at) => Math.abs(Date.parse(at) - createdAt) <= PLACEHOLDER_CREATION_SKEW_MS,
  )
    ? unused
    : null;
}

// Error messages can carry addresses or SQL; log the error's kind and code only.
function safeErrorLog(error: unknown) {
  const code = (error as { code?: unknown } | null)?.code;
  return {
    errorName: error instanceof Error ? error.name : typeof error,
    errorCode: typeof code === "string" && /^[A-Za-z0-9_]{1,40}$/.test(code) ? code : undefined,
    workos: workosErrorDiagnostics(error),
  };
}

function unusedInvitee(invitee: AuthKitInvitee | null, email: string): AuthKitInvitee | null {
  const unused =
    invitee !== null &&
    invitee.email.trim().toLowerCase() === email &&
    !invitee.emailVerified &&
    !invitee.lastSignInAt &&
    !invitee.externalId &&
    !invitee.signupFlow;
  return unused ? invitee : null;
}

function splitPersonName(name: string): { firstName: string; lastName?: string } {
  const [firstName = name, ...rest] = name.split(" ");
  const lastName = rest.join(" ");
  return lastName ? { firstName, lastName } : { firstName };
}

/**
 * VAY-2747: why WorkOS refused a password reset. WorkOS doesn't document these codes, so this reads
 * the code and the HTTP status: a token code or 404 is the link, a password code is the password,
 * any other refusal or outage is "try again", never "expired". A `password_reset_*` code is about
 * the link, not the password, so it is never read as "too weak".
 */
export function classifyPasswordResetError(
  error: unknown,
): "password_too_weak" | "reset_link_invalid" | "refused" | "unavailable" {
  const { code, errorCodes, status } = workosErrorDiagnostics(error);
  const codes = [code, ...(errorCodes ?? [])].filter((value): value is string => Boolean(value));
  if (status === 404 || codes.some((value) => /token|expired|not_found/.test(value))) {
    return "reset_link_invalid";
  }
  if (
    (status === 400 || status === 422 || status === undefined) &&
    codes.some(
      (value) =>
        !value.startsWith("password_reset") && /password|pwned|breach|strength/.test(value),
    )
  ) {
    return "password_too_weak";
  }
  return status !== undefined && status >= 400 && status < 500 && status !== 429
    ? "refused"
    : "unavailable";
}

function isEmailTakenError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const { status, name, code, errors } = error as Record<string, unknown>;
  if (status === 409 || name === "ConflictException") return true;
  // WorkOS answers a taken email with 400 user_creation_error and names the reason in `errors`,
  // never with 409 (VAY-2250).
  return (
    code === "user_creation_error" &&
    Array.isArray(errors) &&
    errors.some((detail) => (detail as { code?: unknown } | null)?.code === "email_not_available")
  );
}

function organizationAccessOptionsFromRequest(
  request: FastifyRequest,
  surfacePolicy: AuthSurfacePolicy,
  overrides: OrganizationAccessOptions = {},
): OrganizationAccessOptions {
  const selectedOrganizationCookieName = surfacePolicy.selectedOrganizationCookieName;
  return {
    allowMissingOrganization: surfacePolicy.allowMissingOrganization === true,
    selectedWorkosOrganizationId: selectedOrganizationCookieName
      ? (readCookie(request, selectedOrganizationCookieName, surfacePolicy) ?? null)
      : null,
    ...overrides,
  };
}

function selectedOrganizationCookieNames(surfacePolicy: AuthSurfacePolicy): string[] {
  return surfacePolicy.selectedOrganizationCookieName
    ? [surfacePolicy.selectedOrganizationCookieName]
    : [];
}

function authSessionCookieHeaders(
  session: AuthKitSession,
  csrfToken: string,
  surfacePolicy: AuthSurfacePolicy,
  options: AuthSessionRouteOptions,
): string[] {
  return [
    ...authCookieHeaders(
      SESSION_COOKIE,
      session.sealedSession,
      60 * 60 * 24 * 7,
      surfacePolicy,
      options,
    ),
    ...authCookieHeaders(CSRF_COOKIE, csrfToken, 60 * 60 * 24 * 7, surfacePolicy, options, {
      httpOnly: surfacePolicy.firstPartySession === true,
    }),
    ...selectedOrganizationCookieHeaders(session, surfacePolicy, options),
  ];
}

function clearAuthSessionCookieHeaders(
  surfacePolicy: AuthSurfacePolicy,
  options: AuthSessionRouteOptions,
): string[] {
  return [
    ...authCookieHeaders(SESSION_COOKIE, "", 0, surfacePolicy, options),
    ...authCookieHeaders(CSRF_COOKIE, "", 0, surfacePolicy, options, {
      httpOnly: surfacePolicy.firstPartySession === true,
    }),
    ...clearSelectedOrganizationCookieHeaders(surfacePolicy, options),
  ];
}

function clearAllAuthCookieHeaders(
  surfacePolicy: AuthSurfacePolicy,
  options: AuthSessionRouteOptions,
): string[] {
  return [
    ...clearAuthSessionCookieHeaders(surfacePolicy, options),
    ...authCookieHeaders(OAUTH_STATE_COOKIE, "", 0, surfacePolicy, options),
  ];
}

function sendTerminalSessionError(
  reply: FastifyReply,
  surfacePolicy: AuthSurfacePolicy,
  options: AuthSessionRouteOptions,
  error: "invalid_session" | "missing_session",
) {
  return reply
    .code(401)
    .header("set-cookie", clearAuthSessionCookieHeaders(surfacePolicy, options))
    .send({ error });
}

function sendTerminalHandoffError(reply: FastifyReply) {
  return reply
    .code(401)
    .headers({
      "Cache-Control": "private, no-store",
    })
    .send({ error: "invalid_handoff" });
}

function persistRefreshedSessionCookie(
  reply: FastifyReply,
  requestSealedSession: string,
  session: AuthKitSession,
  surfacePolicy: AuthSurfacePolicy,
  options: AuthSessionRouteOptions,
): void {
  if (session.sealedSession === requestSealedSession) return;
  reply.header(
    "set-cookie",
    authCookieHeaders(
      SESSION_COOKIE,
      session.sealedSession,
      60 * 60 * 24 * 7,
      surfacePolicy,
      options,
    ),
  );
}

function selectedOrganizationCookieHeaders(
  session: AuthKitSession,
  surfacePolicy: AuthSurfacePolicy,
  options: AuthSessionRouteOptions,
): string[] {
  const cookieName = surfacePolicy.selectedOrganizationCookieName;
  if (!cookieName || !session.organizationId) return [];
  return authCookieHeaders(
    cookieName,
    session.organizationId,
    60 * 60 * 24 * 7,
    surfacePolicy,
    options,
  );
}

function clearSelectedOrganizationCookieHeaders(
  surfacePolicy: AuthSurfacePolicy,
  options: AuthSessionRouteOptions,
): string[] {
  return selectedOrganizationCookieNames(surfacePolicy).flatMap((name) =>
    authCookieHeaders(name, "", 0, surfacePolicy, options),
  );
}

function findRequiredResourceLinks(
  links: IdentityResourceLink[],
  required: RequiredResourceLink,
): IdentityResourceLink[] {
  return links.filter(
    (link) =>
      link.status === "active" &&
      link.product === required.product &&
      link.resourceType === required.resourceType,
  );
}

function resourceScopeKey(scope: { product: Product; resourceType: ResourceType }): string {
  return `${scope.product}:${scope.resourceType}`;
}

function matchesOrganizationKind(
  actual: OrganizationKind,
  required: OrganizationKind | OrganizationKind[],
): boolean {
  return Array.isArray(required) ? required.includes(actual) : actual === required;
}

function requiredOrganizationKindLabel(required: OrganizationKind | OrganizationKind[]): string {
  return Array.isArray(required) ? required.join(" or ") : required;
}

function toSessionResponse(
  session: AuthKitSession,
  user: IdentityUser,
  csrfToken?: string,
  organizationId?: string,
  organizationKind?: OrganizationKind,
  resourceScope?: IdentityResolution["resourceScope"],
) {
  const resources = resourceScope
    ? { [resourceScopeKey(resourceScope)]: resourceScope.resourceIds }
    : undefined;
  return {
    accessToken: session.accessToken,
    csrfToken,
    organizationId,
    workosOrganizationId: session.organizationId,
    organizationKind,
    resources,
    user: {
      id: user.userId,
      email: user.email,
      name: user.name ?? null,
      phone: user.phone ?? null,
      profilePictureUrl: user.profilePictureUrl ?? null,
      profilePictureMediaObjectId: user.profilePictureMediaObjectId ?? null,
      status: user.status,
      workosUserId: session.user.id,
    },
  };
}

function writeCorsHeaders(
  request: FastifyRequest,
  reply: FastifyReply,
  options: AuthSessionRouteOptions,
): boolean {
  const origin = request.headers.origin;
  if (!origin) return true;
  if (!options.allowedOrigins.includes(origin)) return false;
  reply
    .header("Access-Control-Allow-Origin", origin)
    .header("Access-Control-Allow-Credentials", "true")
    .header("Access-Control-Allow-Headers", "content-type,x-vayada-csrf")
    .header("Access-Control-Allow-Methods", "GET,POST,OPTIONS")
    .header("Vary", "Origin");
  return true;
}

function signLegacyMarketplaceJwt(
  claims: {
    sub: string;
    email: string;
    type: string;
    org?: string;
    surface?: AuthSurface;
    resources?: Record<string, string[]>;
  },
  secret: string,
  expiresInSeconds: number,
): string {
  const now = Math.floor(Date.now() / 1000);
  const header = { alg: "HS256", typ: "JWT" };
  const payload = {
    ...claims,
    iat: now,
    exp: now + expiresInSeconds,
  };
  const encodedHeader = base64Url(JSON.stringify(header));
  const encodedPayload = base64Url(JSON.stringify(payload));
  const signingInput = `${encodedHeader}.${encodedPayload}`;
  const signature = createHmac("sha256", secret).update(signingInput).digest("base64url");
  return `${signingInput}.${signature}`;
}

function base64Url(value: string): string {
  return Buffer.from(value).toString("base64url");
}

function readCookie(
  request: FastifyRequest,
  name: string,
  surfacePolicy: AuthSurfacePolicy,
): string | undefined {
  const values = readCookies(request, activeCookieName(name, surfacePolicy));
  return surfacePolicy.firstPartySession
    ? values.length === 1
      ? values[0]
      : undefined
    : values[0];
}

function readCookies(request: FastifyRequest, name: string): string[] {
  const header = request.headers.cookie;
  if (!header) return [];
  const cookies = header.split(";").map((part) => part.trim());
  const values: string[] = [];
  for (const cookie of cookies) {
    const [cookieName, ...rawValue] = cookie.split("=");
    if (cookieName === name) {
      values.push(decodeURIComponent(rawValue.join("=")));
    }
  }
  return values;
}

function serializeCookie(
  name: string,
  value: string,
  options: {
    maxAge: number;
    secure: boolean;
    sameSite: "Lax" | "None";
    domain?: string;
    httpOnly?: boolean;
    path?: string;
  },
): string {
  const parts = [
    `${name}=${encodeURIComponent(value)}`,
    `Path=${options.path ?? "/auth"}`,
    `Max-Age=${options.maxAge}`,
    `SameSite=${options.sameSite}`,
  ];
  if (options.httpOnly !== false) parts.push("HttpOnly");
  if (options.secure) parts.push("Secure");
  if (options.domain) parts.push(`Domain=${options.domain}`);
  return parts.join("; ");
}

function adminTransferCookieHeader(
  name: string,
  value: string,
  maxAge: number,
  path: string,
  surfacePolicy: AuthSurfacePolicy,
  options: AuthSessionRouteOptions,
): string {
  return serializeCookie(activeCookieName(name, surfacePolicy), value, {
    maxAge,
    secure: options.cookieSecure,
    sameSite: "Lax",
    path,
  });
}

function authCookieHeaders(
  name: string,
  value: string,
  maxAge: number,
  surfacePolicy: AuthSurfacePolicy,
  options: AuthSessionRouteOptions,
  cookieOptions: { httpOnly?: boolean } = {},
): string[] {
  const firstParty = surfacePolicy.firstPartySession === true;
  const primary = serializeCookie(activeCookieName(name, surfacePolicy), value, {
    maxAge,
    secure: options.cookieSecure,
    sameSite: firstParty ? "Lax" : options.cookieSecure ? "None" : "Lax",
    ...(!firstParty && options.cookieDomain ? { domain: options.cookieDomain } : {}),
    ...(firstParty
      ? { httpOnly: true }
      : cookieOptions.httpOnly !== undefined
        ? { httpOnly: cookieOptions.httpOnly }
        : {}),
  });
  if (!firstParty) return [primary];
  const legacyCookieOptions = {
    maxAge: 0,
    secure: options.cookieSecure,
    sameSite: options.cookieSecure ? ("None" as const) : ("Lax" as const),
    ...(cookieOptions.httpOnly !== undefined ? { httpOnly: cookieOptions.httpOnly } : {}),
  };
  return [
    primary,
    serializeCookie(name, "", legacyCookieOptions),
    ...(options.cookieDomain
      ? [
          serializeCookie(name, "", {
            ...legacyCookieOptions,
            domain: options.cookieDomain,
          }),
        ]
      : []),
  ];
}

function activeCookieName(name: string, surfacePolicy: AuthSurfacePolicy): string {
  if (!surfacePolicy.firstPartySession) return name;
  return name.startsWith("vayada_")
    ? `vayada_fp_${name.slice("vayada_".length)}`
    : `vayada_fp_${name}`;
}

function toAuthError(error: unknown) {
  // WorkOS slow or down is "try again", never "rejected" (VAY-2604): every 403 catch that builds its
  // answer here hands the error to the app's error handler instead, which answers 503 and keeps cookies.
  if (isWorkOSUnavailableError(error)) throw asAuthProviderUnavailable(error);
  return {
    error: "auth_session_rejected",
    message: error instanceof Error ? error.message : "AuthKit session was rejected.",
  };
}

function toEmailVerificationError(error: unknown) {
  const mapped = mapWorkOSAuthError(error);
  // WorkOS timing out is not a wrong code (VAY-2604).
  if (mapped.state === "email_verification_required" || mapped.state === "auth_unavailable") {
    return mapped;
  }
  return {
    state: "auth_failed",
    message: "Invalid or expired verification code. Please sign in again.",
  };
}

function passesCsrfCheck(
  request: FastifyRequest,
  options: AuthSessionRouteOptions,
  surfacePolicy: AuthSurfacePolicy,
): boolean {
  const origin = request.headers.origin;
  if (origin && !options.allowedOrigins.includes(origin)) {
    return false;
  }
  const csrfHeader = readCsrfHeader(request);
  if (!csrfHeader) return false;
  const csrfValues = readCookies(request, activeCookieName(CSRF_COOKIE, surfacePolicy));
  return surfacePolicy.firstPartySession
    ? csrfValues.length === 1 && csrfValues[0] === csrfHeader
    : csrfValues.includes(csrfHeader);
}

function readCsrfToken(
  request: FastifyRequest,
  surfacePolicy: AuthSurfacePolicy,
): string | undefined {
  return readCsrfHeader(request) ?? readCookie(request, CSRF_COOKIE, surfacePolicy);
}

function readCsrfHeader(request: FastifyRequest): string | undefined {
  const csrfHeader = request.headers["x-vayada-csrf"];
  return typeof csrfHeader === "string" && csrfHeader.length > 0 ? csrfHeader : undefined;
}
