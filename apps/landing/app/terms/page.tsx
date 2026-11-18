import { Navigation, Footer } from "@/components/layout";

const H2 = "text-2xl font-bold text-primary-800 mb-4";
const H3 = "text-xl font-semibold text-gray-900 mb-3";

export default function TermsPage() {
  return (
    <div className="min-h-screen bg-white flex flex-col">
      <Navigation />
      <main className="flex-1 pt-20">
        <div className="max-w-4xl mx-auto px-4 sm:px-6 lg:px-8 py-16">
          <div className="mb-8">
            <h1 className="text-4xl md:text-5xl font-bold text-primary-800 mb-4">
              Terms of Service (AGB)
            </h1>
            <p className="text-gray-600">
              <strong>Effective Date:</strong> November 18, 2026
            </p>
          </div>

          <div className="prose prose-lg max-w-none space-y-8 text-gray-700">
            <p className="text-lg leading-relaxed">
              These Terms of Service (&quot;Terms&quot;) are a legally binding agreement between
              vayada UG (haftungsbeschränkt) (&quot;vayada,&quot; &quot;we,&quot; &quot;us,&quot; or
              &quot;our&quot;) and the hotel, villa or other accommodation business
              (&quot;Hotel,&quot; &quot;you,&quot; or &quot;your&quot;) that registers for or uses
              the vayada property management system, booking engine and related services.
            </p>
            <p className="text-lg leading-relaxed">
              By creating an account, accessing or using the Services, you confirm that you have
              read, understood and agree to be bound by these Terms. The Services are offered to
              businesses only, not to consumers.
            </p>
            <p className="text-lg leading-relaxed">
              If you are a guest booking a stay on a hotel&apos;s booking site that runs on vayada,
              your contract is with that hotel. These Terms do not apply to you; see Section 6.
            </p>

            <section className="mt-12">
              <h2 className={H2}>1. Definitions</h2>
              <div className="space-y-3">
                <p>
                  <strong>Platform:</strong> The websites, applications and technology operated by
                  vayada, including vayada.com, Booking Admin and the PMS.
                </p>
                <p>
                  <strong>Services:</strong> The property management system (PMS), the booking
                  engine with the hosted booking sites it serves, the channel connections, the hotel
                  setup and all related features, tools and support offered by vayada.
                </p>
                <p>
                  <strong>Hotel:</strong> The business that holds the account. Hotels may run one or
                  more properties from the same account.
                </p>
                <p>
                  <strong>User:</strong> Any natural person who accesses the Services on behalf of a
                  Hotel, such as an owner, manager or staff member.
                </p>
                <p>
                  <strong>Guest: </strong>A person who views a Hotel&apos;s booking site, books a
                  stay through it or messages the Hotel through Concierge.
                </p>
                <p>
                  <strong>Hotel Content:</strong> Any text, images, rates, availability, policies
                  and other data a Hotel enters into or uploads to the Platform.
                </p>
                <p>
                  <strong>AI Features: </strong>Features of the Services that use AI models run for
                  vayada, such as translating, summarising and drafting replies to Guest messages,
                  the in-app assistant and Concierge.
                </p>
                <p>
                  <strong>Connected AI App: </strong>An AI app, such as Claude or ChatGPT, that a
                  User connects to the Hotel&apos;s account, for example through vayada&apos;s MCP
                  connection.
                </p>
              </div>
            </section>

            <section className="mt-12">
              <h2 className={H2}>2. Eligibility and Account Registration</h2>

              <div className="mt-6">
                <h3 className={H3}>2.1 Eligibility</h3>
                <p>
                  The Services are available only to businesses and to individuals who are at least
                  18 years old and act on behalf of a business. The person who registers represents
                  and warrants that they have the authority to bind the Hotel to these Terms.
                </p>
              </div>

              <div className="mt-6">
                <h3 className={H3}>2.2 Account Registration</h3>
                <div className="space-y-3">
                  <p>
                    <strong>Accurate Information:</strong> You must provide accurate, complete and
                    current information when you register and set up your property, and keep it up
                    to date. We may ask you to confirm your email address and to verify your
                    business before certain features (for example card payouts) are enabled.
                  </p>
                  <p>
                    <strong>Security:</strong> You are responsible for keeping your login details
                    confidential, for every User you invite to your account and for all activity
                    that occurs under your account. Tell us immediately if you suspect unauthorised
                    use.
                  </p>
                  <p>
                    <strong>Refusal and Suspension:</strong> vayada may refuse a registration or
                    suspend an account if information turns out to be false or misleading, or if an
                    account is used in breach of these Terms.
                  </p>
                </div>
              </div>
            </section>

            <section className="mt-12">
              <h2 className={H2}>3. The Services</h2>

              <div className="mt-6">
                <h3 className={H3}>3.1 Property Management System</h3>
                <p>
                  The PMS lets you manage rooms, rates, availability, reservations, guests and
                  related operations of your property. You decide what you enter and remain
                  responsible for the correctness of your rates, availability, policies and guest
                  records.
                </p>
              </div>

              <div className="mt-6">
                <h3 className={H3}>3.2 Booking Engine and Hosted Booking Sites</h3>
                <p>
                  The booking engine lets Guests book your property on a booking site that vayada
                  hosts for you, under a vayada address or your own domain. vayada provides the
                  software and the hosting; the booking contract is concluded between you and the
                  Guest. You are responsible for the content of your booking site, for your prices,
                  taxes, cancellation and payment policies, and for fulfilling every booking.
                </p>
              </div>

              <div className="mt-6">
                <h3 className={H3}>3.3 Third-Party Connections</h3>
                <p>
                  The Services can connect to third-party services you choose to use, such as a
                  channel manager and online travel agencies, an Airbnb listing import, Stripe for
                  card payments and payouts, Instagram for Concierge, or the AI apps your Users
                  connect (Section 3.6). Those services run under their own terms and require your
                  own accounts with them. vayada is not responsible for their availability, their
                  fees or the way they handle your data.
                </p>
              </div>

              <div className="mt-6">
                <h3 className={H3}>3.4 Availability and Changes</h3>
                <p>
                  We work to keep the Services available at all times but cannot guarantee
                  uninterrupted operation. We may change, add or remove features, and we may
                  interrupt the Services for maintenance, security or legal reasons. Where a change
                  materially reduces the Services you pay for, we will inform you in advance.
                </p>
              </div>

              <div className="mt-6">
                <h3 className={H3}>3.5 AI Features</h3>
                <div className="space-y-3">
                  <p>
                    <strong>Results: </strong>AI Features help you and your Users, but their results
                    can be wrong or incomplete. Check translations, summaries, drafts and
                    suggestions before you rely on them. You remain responsible for what you send to
                    Guests and for the changes made in your account.
                  </p>
                  <p>
                    <strong>Replies and changes: </strong>Replies to Guests from the PMS and the
                    in-app assistant are sent only after a User confirms them. Concierge, once you
                    turn it on, answers Guests&apos; Instagram messages on its own and tells them
                    that an AI is answering. Changes the assistant makes at a User&apos;s request
                    count as that User&apos;s changes; they are logged and, where the Services offer
                    it, can be undone for a limited time. Actions that can&apos;t be undone, such as
                    cancellations, refunds and messages to Guests, need the User&apos;s yes in
                    vayada first. Concierge&apos;s answers are the exception you turn on.
                  </p>
                  <p>
                    <strong>Usage allowance: </strong>AI Features come with a usage allowance that
                    vayada sets for your account. When it is used up, AI Features pause until the
                    next period, unless vayada raises the allowance.
                  </p>
                  <p>
                    <strong>No training: </strong>vayada does not use your data or your Guests&apos;
                    data to train AI models, and does not let the AI providers it uses do so.
                  </p>
                </div>
              </div>

              <div className="mt-6">
                <h3 className={H3}>3.6 Connected AI Apps</h3>
                <div className="space-y-3">
                  <p>
                    <strong>Switched on: </strong>AI connections are switched on for every Hotel
                    account. Your account admin can switch them off and revoke any connection at any
                    time in the Services.
                  </p>
                  <p>
                    <strong>Who may connect: </strong>Any User may connect an AI app that vayada
                    supports. vayada lists the supported apps and may add others at a Hotel&apos;s
                    request after checking them. A Connected AI App can see and do only what its
                    User can see and do in vayada; Guests&apos; names, messages and contact details
                    are available to it only if you turn that on. Actions taken through a Connected
                    AI App count as actions of the User who connected it. Actions that can&apos;t be
                    undone need that User&apos;s yes on a vayada page.
                  </p>
                  <p>
                    <strong>Your choice: </strong>You and your Users choose the AI app and its plan,
                    business or personal, and are responsible for that choice. vayada sends data to
                    a Connected AI App only in answer to the app&apos;s requests through its
                    User&apos;s connection; vayada does not send the data to that AI company on its
                    own. The AI company handles the data under its own terms with you or your User.
                    Depending on the plan and its settings, it may use chats to train its models, so
                    check the AI app&apos;s training setting before connecting. vayada is not
                    responsible for Connected AI Apps, their availability, their answers or the way
                    their providers handle data.
                  </p>
                  <p>
                    <strong>Records and alerts: </strong>vayada logs each connection and every
                    request made through it, emails your account admin about each new connection and
                    a daily summary of changes made with AI, and may suspend a connection to protect
                    your account or the Platform.
                  </p>
                </div>
              </div>
            </section>

            <section className="mt-12">
              <h2 className={H2}>4. Hotel Obligations</h2>
              <p>You agree to:</p>
              <ul className="list-disc list-inside ml-4 space-y-2 mt-2">
                <li>
                  operate your property lawfully and hold every licence, registration and insurance
                  your business requires;
                </li>
                <li>
                  describe your property accurately and keep rates, availability and policies on the
                  Platform correct and up to date;
                </li>
                <li>
                  honour every booking taken through the Services at the price and under the
                  conditions shown to the Guest;
                </li>
                <li>
                  handle Guest data lawfully, inform your Guests as required by data protection law
                  and use Guest data only for the stay and your own lawful purposes;
                </li>
                <li>account for all taxes and tourist levies that apply to your bookings;</li>
                <li>
                  make sure your Users use AI Features and Connected AI Apps lawfully, including
                  that sharing Guest data with an AI app they connect is allowed, and inform your
                  Guests about it where data protection law requires;
                </li>
                <li>
                  not upload unlawful, misleading or infringing content, not interfere with the
                  Platform and not use it to send unsolicited messages.
                </li>
              </ul>
            </section>

            <section className="mt-12">
              <h2 className={H2}>5. Fees and Payment</h2>
              <div className="space-y-3">
                <p>
                  <strong>Plans:</strong> The Services are offered under the plans shown on our
                  pricing page or agreed with you in writing, either as a commission on bookings
                  taken through the booking engine or as a subscription. The plan you choose, its
                  price and its billing period are shown in your account.
                </p>
                <p>
                  <strong>Billing:</strong> Subscriptions are invoiced in advance for each billing
                  period. Commissions are calculated from the completed bookings of each period and
                  invoiced afterwards. All prices are net of VAT unless stated otherwise.
                </p>
                <p>
                  <strong>Card Payments:</strong> You choose how card payments from Guests reach
                  you. With Stripe Connect, card payments are processed by Stripe on a Stripe
                  account in your name. Guest funds are paid out to you by Stripe; our fees are
                  deducted or invoiced as described in your plan, and vayada does not hold those
                  funds. With vayada Payment, the next paragraph applies.
                </p>
                <p>
                  <strong>vayada Payment: </strong>If you choose vayada Payment, you appoint vayada
                  to receive card payments from Guests on your behalf. Guests pay into vayada&apos;s
                  Stripe account, and their card statement shows vayada and your property&apos;s
                  name. We keep the amounts received for you until they are paid out and pay them to
                  the bank account you give us, less our fees: the fee of your plan and a vayada
                  Payment fee of 6% of each card payment. Payouts are made weekly, on Mondays, for
                  stays that checked out on or before the previous Sunday, in the currency of your
                  prices; vayada bears the cost of currency conversion. Each payout comes with a
                  statement of the bookings, fees, refunds and disputes it covers. You must keep
                  your payout bank account correct and up to date; a payout sent to the account you
                  gave us settles what we owed for it. We may hold back a payout while we look into
                  suspected fraud, a dispute or an error, and we will tell you why.
                </p>
                <p>
                  <strong>Card Refunds: </strong>When a booking paid by card on your booking site is
                  cancelled, vayada instructs Stripe to refund the Guest automatically. The amount
                  follows the cancellation terms of the booked rate: if the Guest cancels, the Guest
                  gets back what those terms do not let you keep; if you cancel for a reason on your
                  side, the Guest gets back everything paid by card. With Stripe Connect, refunds
                  are paid from your Stripe account. The part of our fee on the refunded amount is
                  returned to you; Stripe&apos;s own processing fees are not. With vayada Payment,
                  refunds are paid from vayada&apos;s Stripe account and deducted from your next
                  payouts; the part of your plan&apos;s fee on the refunded amount is returned to
                  you, the vayada Payment fee is not. A refund never exceeds what the Guest paid by
                  card. If a refund fails, it is shown in your account so that you can retry it or
                  settle it with the Guest.
                </p>
                <p>
                  <strong>Disputes: </strong>If a Guest disputes a card payment with their bank (a
                  chargeback), Stripe handles the dispute on your Stripe account. You are
                  responsible for responding to it and for the disputed amount and any dispute fee
                  charged by Stripe. With vayada Payment, vayada answers the dispute on its Stripe
                  account with the information you give us, and you must answer our requests
                  promptly. The disputed amount and Stripe&apos;s dispute fee are deducted from your
                  next payouts and are paid back to you if the dispute is decided in your favour.
                </p>
                <p>
                  <strong>Negative Balance:</strong> If your Stripe balance cannot cover a refund, a
                  dispute or a fee, Stripe may recover the amount from your bank account. If Stripe
                  charges vayada for a negative balance on your Stripe account, you must reimburse
                  vayada for that amount, and we may set it off against amounts we owe you. With
                  vayada Payment, if refunds, disputes and fees exceed what we owe you, the
                  difference is deducted from later payouts; if it is still open after 30 days, we
                  invoice it to you.
                </p>
                <p>
                  <strong>Late Payment:</strong> If an invoice is not paid when due, we may remind
                  you, charge statutory default interest and, after notice, suspend the Services
                  until the amount is settled.
                </p>
                <p>
                  <strong>Price Changes: </strong>We may change our prices with at least 30
                  days&apos; notice. If you do not accept a change, you may terminate before it
                  takes effect.
                </p>
              </div>
            </section>

            <section className="mt-12">
              <h2 className={H2}>6. Guest Bookings and Payments</h2>
              <p>
                Every booking made on your booking site is a contract between you and the Guest.
                vayada is not a party to that contract, does not act as a travel agent and is not
                responsible for the stay, its price, cancellations, refunds or disputes between you
                and a Guest. With vayada Payment, vayada only receives the Guest&apos;s card payment
                on your behalf, as described in Section 5. Guest payments are handled according to
                the payment methods and policies you configure. Refunds to Guests are your
                responsibility and are executed through the payment method the Guest used: for card
                payments on your booking site, vayada sends them to Stripe automatically on your
                behalf, as described in Section 5; for bank transfer, PayPal and payment at the
                property, you make them yourself.
              </p>
            </section>

            <section className="mt-12">
              <h2 className={H2}>7. Data Protection</h2>
              <div className="space-y-3">
                <p>
                  Our{" "}
                  <a href="/privacy" className="text-primary-600 hover:text-primary-700 underline">
                    Privacy Policy
                  </a>{" "}
                  describes how we handle personal data of Users and Guests.
                </p>
                <p>
                  For Guest data and other personal data you enter into the Services, you are the
                  controller and vayada processes that data on your behalf and on your instructions
                  (Article 28 GDPR).
                </p>
                <p>
                  The terms of that processing are set out in our{" "}
                  <a
                    href="/terms/dpa"
                    className="text-primary-600 hover:text-primary-700 underline"
                  >
                    Data Processing Agreement
                  </a>
                  , an annex to these Terms. It also covers the AI Features. Connected AI Apps are
                  not vayada&apos;s sub-processors: vayada passes data to them on your instruction,
                  given by the User who connected the app (Section 3.6).
                </p>
              </div>
            </section>

            <section className="mt-12">
              <h2 className={H2}>8. Intellectual Property and Content</h2>

              <div className="mt-6">
                <h3 className={H3}>8.1 Hotel Content</h3>
                <p>
                  You keep all rights in your Hotel Content. By entering it into the Platform you
                  grant vayada a non-exclusive, worldwide, royalty-free licence to host, display,
                  reproduce and transmit it as far as necessary to provide the Services, for example
                  to show your property on your booking site and to send it to the channels you
                  connect. You warrant that you hold the rights needed for this.
                </p>
              </div>

              <div className="mt-6">
                <h3 className={H3}>8.2 vayada Software</h3>
                <p>
                  The Platform, its software, design and documentation remain the property of vayada
                  or its licensors. You receive a non-exclusive, non-transferable right to use them
                  for your business during the term of these Terms. You may not copy, modify, resell
                  or reverse-engineer the Platform.
                </p>
              </div>
            </section>

            <section className="mt-12">
              <h2 className={H2}>9. Disclaimers and Limitation of Liability</h2>

              <div className="mt-6">
                <h3 className={H3}>9.1 No Warranty</h3>
                <p>
                  The Services are provided on an &quot;as is&quot; and &quot;as available&quot;
                  basis. vayada makes no warranty, express or implied, about the number of bookings
                  or the revenue you will achieve, or about the services of third parties you
                  connect to the Platform.
                </p>
              </div>

              <div className="mt-6">
                <h3 className={H3}>9.2 Limitation of Liability (Haftungsbeschränkung)</h3>
                <ul className="list-disc list-inside ml-4 space-y-2">
                  <li>
                    vayada shall only be liable for damages caused by intent or gross negligence.
                  </li>
                  <li>
                    vayada shall only be liable for typical, foreseeable damages arising from the
                    negligent breach of essential contractual obligations (cardinal obligations).
                  </li>
                  <li>Any other liability on the part of vayada is excluded.</li>
                  <li>
                    The limitations of liability above do not apply to damages resulting from injury
                    to life, body or health, or under the German Product Liability Act.
                  </li>
                  <li>
                    vayada is not liable for the actions, omissions or content of any Hotel or
                    Guest, nor for any breach of a booking contract between a Hotel and a Guest.
                  </li>
                </ul>
              </div>
            </section>

            <section className="mt-12">
              <h2 className={H2}>10. Term, Termination and Data After Termination</h2>
              <div className="space-y-3">
                <p>
                  <strong>Term:</strong> These Terms start when you register and continue until
                  terminated. Subscriptions run for the billing period shown in your account and
                  renew automatically unless terminated before the period ends.
                </p>
                <p>
                  <strong>Termination by the Hotel:</strong> You may terminate at any time from your
                  account or by writing to us; a subscription ends at the end of the current billing
                  period.
                </p>
                <p>
                  <strong>Termination by vayada: </strong>vayada may terminate or suspend your
                  access immediately, without prior notice, if you breach these Terms, provide false
                  information, fail to pay after a reminder, or engage in fraudulent or illegal
                  activity. Otherwise vayada may terminate with 30 days&apos; notice.
                </p>
                <p>
                  <strong>Your Data:</strong> After termination you can export your data from your
                  account for 30 days. We then delete your account data, except where we must keep
                  it under statutory retention periods. Bookings already confirmed to Guests remain
                  your responsibility.
                </p>
              </div>
            </section>

            <section className="mt-12">
              <h2 className={H2}>11. Changes to These Terms</h2>
              <p>
                We may update these Terms. We will inform you of material changes by email or in
                your account at least 30 days before they take effect. If you continue to use the
                Services after that date, the updated Terms apply. If you do not agree, you may
                terminate before the changes take effect.
              </p>
            </section>

            <section className="mt-12">
              <h2 className={H2}>12. Governing Law and Jurisdiction</h2>
              <div className="space-y-3">
                <p>
                  <strong>Governing Law:</strong> These Terms and any dispute or claim arising out
                  of or in connection with them or their subject matter or formation (including
                  non-contractual disputes or claims) shall be governed by and construed in
                  accordance with the laws of Germany, excluding its conflicts of law principles and
                  the UN Convention on Contracts for the International Sale of Goods (CISG).
                </p>
                <p>
                  <strong>Jurisdiction:</strong> The exclusive place of jurisdiction for all
                  disputes arising from or in connection with these Terms shall be Düsseldorf,
                  Germany, provided the Hotel is a merchant, a legal entity under public law, or a
                  special fund under public law.
                </p>
              </div>
            </section>
          </div>
        </div>
      </main>
      <Footer />
    </div>
  );
}
