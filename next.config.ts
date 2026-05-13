import type { NextConfig } from "next";

const config: NextConfig = {
  // Native/binary-heavy packages stay outside Next's RSC bundle.
  serverExternalPackages: [
    "better-sqlite3",
    "@xenova/transformers",
    "tesseract.js",
    "pdf-parse",
    "mammoth",
    "sharp",
    "pdf-to-png-converter",
    "@napi-rs/canvas",
    "canvas",
  ],
  webpack: (cfg, { isServer }) => {
    // Belt-and-braces for platform-specific .node binaries loaded by their
    // parents via dynamic require() that can slip past serverExternalPackages.
    if (isServer) {
      // Server build: emit a runtime require for any .node file webpack
      // encounters so Node loads it at runtime instead of bundling it.
      cfg.externals = cfg.externals || [];
      cfg.externals.push(
        (
          { request }: { request?: string },
          cb: (err: null, res?: string) => void,
        ) => {
          if (request && /\.node$/.test(request)) {
            return cb(null, "commonjs " + request);
          }
          cb(null);
        },
      );
    } else {
      // Client build: server-only packages should never reach the browser.
      cfg.resolve.alias = {
        ...cfg.resolve.alias,
        "pdf-to-png-converter": false,
        "@napi-rs/canvas": false,
        "better-sqlite3": false,
        "tesseract.js": false,
        "pdf-parse": false,
        mammoth: false,
        sharp: false,
        "@xenova/transformers": false,
      };
    }
    return cfg;
  },
};

export default config;
