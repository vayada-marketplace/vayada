import { randomUUID } from "node:crypto";

import type { FastifyInstance } from "fastify";
import pg from "pg";

import type { AiSwitches } from "../ai/limits/aiSwitches.js";
import { createAiProvider } from "../ai/provider/aiProvider.js";
import type { AiProviderName } from "../ai/provider/catalog.js";
import { createPgAiBudget } from "../ai/usage/budgetGate.js";
import { createAwsFinanceFolioKms } from "../domains/financeFolioKms.js";
import { createPgLiveStaySearch, type LiveStaySearch } from "../domains/liveStaySearch.js";
import type { PricingPaymentSwitches } from "../domains/pricingRatePayability.js";
import type { BookingEmailDelivery } from "../jobs/bookingEmailDelivery.js";
import type { ConciergeConnectRoutesOptions } from "../routes/concierge.js";
import {
  createBookingConfirmations,
  createPgBookingConfirmationStore,
  startBookingConfirmationWorker,
} from "./bookingConfirmations.js";
import type { OutboundMessage } from "./channel.js";
import { createPgConciergeConnections } from "./connections.js";
import { AI_SORTING_LIMITS, createAiSorting, createPgAiSortingSources } from "./aiSorting.js";
import { createConnectStateSigner } from "./connectState.js";
import { createConciergeCore } from "./core.js";
import { createPgConciergeInbox } from "./inbox.js";
import { createGuestNamer } from "./guestNames.js";
import { createConciergeIntake } from "./intake.js";
import { createPgConciergeOffers } from "./offers.js";
import { createInstagramChannel } from "./instagram.js";
import { createMetaGraph } from "./metaGraph.js";
import {
  CONCIERGE_REMINDER_INTERVAL_MS,
  createPgReminderStore,
  createReminders,
} from "./reminders.js";
import { createPgConciergeStore, readHotelName, type ActiveConnection } from "./store.js";
import { createRulesResponder } from "./rulesResponder.js";
import { createPgRulesSources } from "./rulesSources.js";
import {
  CONCIERGE_HOTEL_ALERT_INTERVAL_MS,
  createHotelAlerts,
  createPgHotelAlertStore,
} from "./hotelAlerts.js";
import { CONCIERGE_TOKEN_CHECK_INTERVAL_MS, createTokenChecks } from "./tokenChecks.js";
import { createConciergeTokenCodec } from "./tokenCodec.js";
import { startConciergeWorker } from "./worker.js";

/**
 * Concierge's Meta connection (VAY-2539), off unless CONCIERGE_ENABLED=true. When on, every value
 * must be present and well-formed, or next-api refuses to start.
 */
const KMS_ARN = /^arn:aws:kms:([a-z0-9-]+):(\d{12}):key\/[a-z0-9-]+$/;
const DIGITS = /^[0-9]{1,32}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export function loadConciergeConfig(env: NodeJS.ProcessEnv) {
  const enabled = env.CONCIERGE_ENABLED ?? "false";
  if (enabled === "false") return undefined;
  if (enabled !== "true") throw new Error("CONCIERGE_ENABLED must be true or false");
  const appId = env.META_APP_ID ?? "";
  const appSecret = env.META_APP_SECRET ?? "";
  const loginConfigId = env.META_LOGIN_CONFIG_ID ?? "";
  const currentKeyArn = env.CONCIERGE_TOKEN_KMS_KEY_ARN ?? "";
  const allowedKeyArns = (env.CONCIERGE_TOKEN_KMS_ALLOWED_KEY_ARNS ?? currentKeyArn).split(",");
  const region = KMS_ARN.exec(currentKeyArn)?.[1];
  // Only these hotels may connect (TEST ONLY hotels until the pilot, decision 3).
  const propertyIds = (env.CONCIERGE_PROPERTY_IDS ?? "").split(",").filter(Boolean);
  let redirect: URL | null = null;
  try {
    redirect = new URL(env.CONCIERGE_META_REDIRECT_URI ?? "");
  } catch {
    redirect = null;
  }
  if (
    !DIGITS.test(appId) ||
    !/^[a-f0-9]{32}$/.test(appSecret) ||
    !DIGITS.test(loginConfigId) ||
    propertyIds.length === 0 ||
    !propertyIds.every((id) => UUID.test(id)) ||
    !region ||
    !allowedKeyArns.includes(currentKeyArn) ||
    !allowedKeyArns.every((arn) => KMS_ARN.exec(arn)?.[1] === region) ||
    !redirect ||
    redirect.protocol !== "https:" ||
    redirect.username ||
    redirect.password ||
    redirect.search ||
    redirect.hash
  )
    throw new Error("Invalid Concierge Meta configuration");
  // VAY-2695: the hotels whose first messages Claude sorts. None until a test is switched on.
  // Only Concierge's hotels; any other id is left out (a mistake here never stops the API).
  const aiSortingPropertyIds = (env.CONCIERGE_AI_SORTING_PROPERTY_IDS ?? "")
    .split(",")
    .map((id) => id.trim().toLowerCase())
    .filter((id) => propertyIds.includes(id));
  return {
    appId,
    appSecret,
    loginConfigId,
    redirectUri: redirect.toString(),
    redirectOrigin: redirect.origin,
    propertyIds,
    aiSortingPropertyIds,
    kms: { currentKeyArn, allowedKeyArns, region },
  };
}

/** What Concierge sent, as Inbox text: an offer card is its title, details and link. */
function inboxText(message: Exclude<OutboundMessage, { kind: "typing" }>): string {
  if (message.kind === "text") return message.text;
  return message.cards.map((card) => `${card.title}\n${card.subtitle}\n${card.url}`).join("\n\n");
}

export function createConciergeRuntime(options: {
  config: NonNullable<ReturnType<typeof loadConciergeConfig>>;
  connectionString: string;
  allowedOrigins: readonly string[];
  resolvePropertyId: ConciergeConnectRoutesOptions["resolvePropertyId"];
  /** The public site's lookup: an offer link goes only to a booking page it shows. */
  publicSite: Parameters<typeof createPgRulesSources>[1];
  /** What the booking page takes now: an offer shows the rates it would book. */
  payments: PricingPaymentSwitches;
  log: {
    info(fields: object, message: string): void;
    warn(fields: object, message: string): void;
    error(fields: object, message: string): void;
  };
  /** VAY-2549: the booking confirmations sweep runs where background workers run. */
  backgroundWorkers: boolean;
  /** VAY-2695: AI_PROVIDERS_ENABLED and the default monthly AI budget, for the AI sorting. */
  ai: {
    enabledProviders: readonly AiProviderName[];
    defaultMonthlyLimitMicroUsd: number;
    /** Staff's AI switches: "all AI" off stops the sorting too. */
    switches: Pick<AiSwitches, "allOn">;
  };
  /** VAY-2552: the hotel's emails (handover, connection lost, reconnect); none without it. */
  emailDelivery?: Pick<BookingEmailDelivery, "send">;
  fetcher?: typeof fetch;
}) {
  const { config } = options;
  if (!options.allowedOrigins.includes(config.redirectOrigin))
    throw new Error("Concierge's Meta redirect must be on an allowed authentication origin");
  const kms = createAwsFinanceFolioKms({ region: config.kms.region });
  const tokens = createConciergeTokenCodec({
    kms: { ...kms.write, ...kms.decrypt },
    currentKeyArn: config.kms.currentKeyArn,
    allowedKeyArns: config.kms.allowedKeyArns,
  });
  // A connection that can't be had in 5 s fails the work instead of holding it (and a shutdown).
  const pool = new pg.Pool({
    connectionString: options.connectionString,
    max: 4,
    connectionTimeoutMillis: 5_000,
  });
  // VAY-2543: offer pages check their rooms on a read-only pool of their own; since VAY-2544 the
  // replies search on it too.
  const liveStaySearch = createPgLiveStaySearch({
    connectionString: options.connectionString,
    payments: options.payments,
    max: 2,
  });
  const connections = createPgConciergeConnections(pool, tokens);
  const graph = createMetaGraph(config, options.fetcher);
  const allowed = new Set(config.propertyIds);
  const pgStore = createPgConciergeStore(pool);
  const store: typeof pgStore = {
    ...pgStore,
    // A hotel taken off CONCIERGE_PROPERTY_IDS stops at once, even with its connection still on.
    async findActiveConnection(channel, accountId) {
      const connection = await pgStore.findActiveConnection(channel, accountId);
      return connection && allowed.has(connection.propertyId) ? connection : null;
    },
  };
  const hotelName = (propertyId: string) => readHotelName(pool, propertyId);
  const offers = createPgConciergeOffers(pool);
  const search = (input: LiveStaySearch) => liveStaySearch.search(input);
  const inbox = createPgConciergeInbox(pool);
  const rulesSources = createPgRulesSources(pool, options.publicSite);
  const instagram = createInstagramChannel({ appSecret: config.appSecret, graph });
  const openToken = (
    connection: Pick<ActiveConnection, "propertyId" | "id" | "tokenRevision" | "token">,
  ) =>
    tokens.open(
      {
        propertyId: connection.propertyId,
        connectionId: connection.id,
        revision: connection.tokenRevision,
      },
      connection.token,
    );
  const core = createConciergeCore({
    store,
    channels: [instagram],
    openToken,
    // VAY-2544, rules first: strict reading, the live stay search and offer links. Only while the
    // hotel is live. VAY-2695: Claude may sort a chat's first message (listed hotels only).
    responder: createRulesResponder({
      hotelName,
      search,
      offers,
      ...rulesSources,
      sortFirstMessage: createAiSorting({
        provider: createAiProvider({
          enabledProviders: options.ai.enabledProviders,
          budget: createPgAiBudget({
            pool,
            defaultMonthlyLimitMicroUsd: options.ai.defaultMonthlyLimitMicroUsd,
          }),
          // Its own few places, so first messages never wait behind other AI features' calls.
          maxConcurrentCalls: 4,
          callWaitMs: 500,
          timeoutMs: AI_SORTING_LIMITS.timeoutMs,
          log: options.log,
        }),
        propertyIds: new Set(config.aiSortingPropertyIds),
        sources: {
          ...createPgAiSortingSources(pool),
          aiOn: (organizationId) => options.ai.switches.allOn(organizationId),
        },
        log: options.log,
      }),
    }),
    async connectionLost(connection) {
      try {
        if (await connections.lose(connection, new Date()))
          options.log.warn(
            { propertyId: connection.propertyId },
            "Meta refused Concierge's Instagram token: the connection ended and Concierge paused",
          );
      } catch (error) {
        options.log.error({ err: error }, "Concierge could not end a lost Instagram connection");
      }
    },
    async onSent(sent) {
      try {
        await inbox.record({
          propertyId: sent.connection.propertyId,
          accountId: sent.connection.externalAccountId,
          guestId: sent.guestExternalId,
          messageId: sent.messageId ?? `concierge-${randomUUID()}`,
          sender: "concierge",
          text: inboxText(sent.message),
          sentAt: sent.at,
        });
      } catch (error) {
        options.log.warn(
          { errorName: (error as Error).name },
          "Concierge's answer was sent but is missing from the Inbox",
        );
      }
    },
  });
  // VAY-2549: a confirmed booking from an offer marks its chat booked and thanks the guest there.
  const bookingConfirmations = createBookingConfirmations({
    confirmations: createPgBookingConfirmationStore(pool),
    store,
    send: core.send,
  });
  const confirmationWorker = options.backgroundWorkers
    ? startBookingConfirmationWorker({
        run: (stopped) => bookingConfirmations.run(50, stopped),
        logger: options.log,
      })
    : null;
  // VAY-2550: up to two reminders in the chat for an offer the guest went quiet on.
  const reminders = createReminders({
    reminders: createPgReminderStore(pool),
    offers,
    store,
    search,
    bookingPage: rulesSources.bookingPage,
    send: core.send,
  });
  const reminderWorker = options.backgroundWorkers
    ? startConciergeWorker({
        run: (stopped) => reminders.run(20, stopped),
        intervalMs: CONCIERGE_REMINDER_INTERVAL_MS,
        done(run) {
          if (run.handled > 0) options.log.info(run, "Concierge handled offer reminders");
        },
        failed(error) {
          options.log.error({ err: error }, "Concierge's offer reminders failed");
        },
      })
    : null;
  // VAY-2552: a daily check that each connection's token still works.
  const tokenChecks = createTokenChecks({
    connections,
    graph,
    openToken,
    propertyIds: config.propertyIds,
  });
  const tokenCheckWorker = options.backgroundWorkers
    ? startConciergeWorker({
        run: (stopped) => tokenChecks.run(20, stopped),
        intervalMs: CONCIERGE_TOKEN_CHECK_INTERVAL_MS,
        done(run) {
          if (run.retried > 0 || run.lostPropertyIds.length > 0)
            options.log.warn(run, "Concierge checked its Instagram tokens");
        },
        failed(error) {
          options.log.error({ err: error }, "Concierge's token check failed");
        },
      })
    : null;
  // VAY-2552: the hotel's emails about handovers and its Instagram connection.
  const hotelAlerts = options.emailDelivery
    ? createHotelAlerts({
        store: createPgHotelAlertStore(pool),
        delivery: options.emailDelivery,
        bookingAdminOrigin: config.redirectOrigin,
        propertyIds: config.propertyIds,
      })
    : null;
  const hotelAlertWorker =
    options.backgroundWorkers && hotelAlerts
      ? startConciergeWorker({
          run: (stopped) => hotelAlerts.run(20, stopped),
          intervalMs: CONCIERGE_HOTEL_ALERT_INTERVAL_MS,
          done(run) {
            if (run.failed > 0 || run.unaddressed > 0)
              options.log.warn(run, "Concierge could not send every hotel email");
          },
          failed(error) {
            options.log.error({ err: error }, "Concierge's hotel emails failed");
          },
        })
      : null;
  const readGuestProfile = async (connection: ActiveConnection, guestId: string) =>
    instagram.readGuestProfile(
      {
        channel: connection.channel,
        externalAccountId: connection.externalAccountId,
        externalPageId: connection.externalPageId,
        accessToken: await openToken(connection),
      },
      guestId,
    );
  const intake = createConciergeIntake({
    connections: store,
    inbox,
    handle: core.handle,
    guestProfile: readGuestProfile,
    log: options.log,
  });
  let stopping: Promise<void> | undefined;
  const stop = () =>
    (stopping ??= stopConcierge(
      [confirmationWorker, reminderWorker, tokenCheckWorker, hotelAlertWorker],
      intake,
    ));
  return {
    routes: {
      graph,
      state: createConnectStateSigner(config.appSecret),
      connections,
      tokens,
      resolvePropertyId: options.resolvePropertyId,
      hotelName,
      propertyIds: allowed,
      allowedOrigins: [config.redirectOrigin],
    } satisfies Omit<ConciergeConnectRoutesOptions, "propertyAccessRepository">,
    deauthorize: { appSecret: config.appSecret, connections },
    webhooks: { appSecret: config.appSecret, adapter: instagram, intake },
    offers: { offers, search },
    tokens,
    pool,
    /** VAY-2714: before staff search for a deletion request. */
    nameMissingGuests: createGuestNamer({
      pool,
      store,
      inbox,
      readProfile: readGuestProfile,
      log: options.log,
    }),
    stop,
    async close() {
      await stop();
      await Promise.all([pool.end(), liveStaySearch.close()]);
      kms.close();
    },
  };
}

/**
 * Stops the workers, then the intake. In this order a reminder or confirmation being sent has its
 * send stored before the intake runs waiting echoes early: its echo then isn't read as the team's.
 */
export async function stopConcierge(
  workers: ReadonlyArray<{ close(): Promise<void> } | null | undefined>,
  intake: { close(): Promise<void> },
): Promise<void> {
  await Promise.all(workers.map((worker) => worker?.close()));
  await intake.close();
}

/** How long the shutdown waits for Concierge before it goes on without it. */
export const CONCIERGE_STOP_LIMIT_MS = 20_000;

/**
 * VAY-2691: on shutdown Concierge stops while every database connection is still open. Before the
 * server stops listening it takes no new webhook (503: Meta delivers it again), stops its workers
 * and finishes the chats it took; its own connections close with the others. Without this, a guest
 * message accepted just before a deploy could go unanswered, as the pools close first. A stop that
 * hangs holds the rest of the shutdown for at most `limitMs`.
 */
export function closeConciergeOnShutdown(
  app: Pick<FastifyInstance, "addHook" | "log">,
  runtime: { stop(): Promise<void>; close(): Promise<void> },
  limitMs = CONCIERGE_STOP_LIMIT_MS,
): void {
  app.addHook("preClose", async () => {
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<void>((resolve) => {
      timer = setTimeout(() => {
        app.log.warn({ limitMs }, "Concierge did not stop in time; the shutdown goes on");
        resolve();
      }, limitMs);
    });
    try {
      await Promise.race([runtime.stop(), late]);
    } finally {
      clearTimeout(timer);
    }
  });
  app.addHook("onClose", async () => {
    await runtime.close();
  });
}
