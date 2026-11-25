FROM oven/bun:alpine AS base
WORKDIR /app

# Install dependencies first (better layer caching)
COPY package.json bun.lock ./
RUN bun install --frozen-lockfile --production

# Copy source
COPY src ./src
COPY assets ./assets
COPY tsconfig.json ./

# Run as non-root
USER bun

ENV PORT=7000
EXPOSE 7000

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD wget -qO- http://localhost:${PORT:-7000}/manifest.json > /dev/null || exit 1

CMD ["bun", "run", "src/index.ts"]
