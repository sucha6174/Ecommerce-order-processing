# Use lightweight official Node.js LTS image
FROM node:22-alpine AS base

WORKDIR /app

# Install production dependencies first for better layer caching
COPY package.json package-lock.json* ./
RUN npm ci --omit=dev || npm install --omit=dev

# Copy application source and database migration files
COPY src ./src
COPY db ./db

# Run as non-root user
RUN chown -R node:node /app
USER node

ENV NODE_ENV=production
EXPOSE 8080

# Built-in healthcheck targeting the live DB-backed /health endpoint
HEALTHCHECK --interval=10s --timeout=5s --start-period=15s --retries=5 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.API_PORT || 8080) + '/health').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["node", "src/index.js"]
