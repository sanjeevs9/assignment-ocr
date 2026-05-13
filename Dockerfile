# --- build stage ------------------------------------------------------------
FROM node:24-bookworm-slim AS builder

WORKDIR /app

# Native deps that better-sqlite3 + sharp + tesseract.js need for build.
RUN apt-get update && apt-get install -y --no-install-recommends \
    python3 build-essential libvips-dev ca-certificates \
  && rm -rf /var/lib/apt/lists/*

COPY package.json package-lock.json* ./
RUN if [ -f package-lock.json ]; then npm ci; else npm install; fi

COPY . .
ENV NEXT_TELEMETRY_DISABLED=1
RUN npm run build

# --- runtime stage ----------------------------------------------------------
FROM node:24-bookworm-slim AS runner

WORKDIR /app
ENV NODE_ENV=production
ENV NEXT_TELEMETRY_DISABLED=1
ENV PEARSON_DATA_DIR=/data
ENV PEARSON_DB_PATH=/data/pearson.sqlite

# Runtime libvips (sharp). better-sqlite3 ships its own prebuilt binary.
RUN apt-get update && apt-get install -y --no-install-recommends \
    libvips42 ca-certificates \
  && rm -rf /var/lib/apt/lists/*

COPY --from=builder /app/.next ./.next
COPY --from=builder /app/node_modules ./node_modules
COPY --from=builder /app/package.json ./package.json
COPY --from=builder /app/next.config.ts ./next.config.ts
COPY --from=builder /app/samples ./samples
COPY --from=builder /app/scripts ./scripts
COPY --from=builder /app/lib ./lib
COPY --from=builder /app/tsconfig.json ./tsconfig.json

VOLUME ["/data"]
EXPOSE 3000

CMD ["npm", "start"]
