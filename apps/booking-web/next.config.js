const path = require("path");
const createNextIntlPlugin = require("next-intl/plugin");
const isDevelopment = process.env.NODE_ENV === "development";
const bookingWebApiOrigin =
  process.env.BOOKING_WEB_API_URL ||
  process.env.NEXT_PUBLIC_BOOKING_WEB_API_URL ||
  "https://api.localhost";
const bookingApiOrigin =
  process.env.BOOKING_API_URL || process.env.NEXT_PUBLIC_API_URL || "https://api.booking.localhost";

const withNextIntl = createNextIntlPlugin("./i18n/request.ts");

/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  output: "standalone",
  allowedDevOrigins: ["127.0.0.1", "hotel-alpenrose.booking.localhost", "*.booking.localhost"],
  turbopack: {
    root: path.join(__dirname, "../.."),
  },
  // VAY-2543: a Concierge offer's address holds its link's secret: never sent on as a referrer
  // (also before the page's own meta tag is read) and never indexed.
  async headers() {
    const offer = [
      { key: "Referrer-Policy", value: "no-referrer" },
      { key: "X-Robots-Tag", value: "noindex" },
    ];
    // VAY-2545: checkout from "Book this offer" holds the secret until the page takes it out of
    // its address; no referrer meanwhile either.
    const book = [{ key: "Referrer-Policy", value: "no-referrer" }];
    return [
      { source: "/offer/:token", headers: offer },
      { source: "/:locale/offer/:token", headers: offer },
      { source: "/book", headers: book },
      { source: "/:locale/book", headers: book },
    ];
  },
  async rewrites() {
    return [
      {
        source: "/api/booking-web/:path*",
        destination: `${bookingWebApiOrigin}/api/booking-web/:path*`,
      },
      {
        source: "/api/hotels/:path*",
        destination: `${bookingApiOrigin}/api/hotels/:path*`,
      },
    ];
  },
  images: {
    // The local media CDN uses portless HTTPS. Let the browser (which trusts
    // the portless CA) load it directly instead of proxying it through Node.
    unoptimized: isDevelopment,
    qualities: [75, 90],
    remotePatterns: [
      {
        protocol: "https",
        hostname: "api.vayada.com",
      },
      {
        protocol: "https",
        hostname: "**.amazonaws.com",
      },
      {
        protocol: "https",
        hostname: "images.unsplash.com",
      },
      {
        protocol: "https",
        hostname: "cdn.vayada.com",
      },
      {
        // Platform media CDN serving published property photos.
        protocol: "https",
        hostname: "images.vayada.com",
      },
      {
        protocol: "http",
        hostname: "localhost",
      },
      ...(isDevelopment
        ? [
            {
              protocol: "https",
              hostname: "media.localhost",
            },
            {
              protocol: "https",
              hostname: "hotel.media.localhost",
            },
          ]
        : []),
    ],
  },
};

module.exports = withNextIntl(nextConfig);
