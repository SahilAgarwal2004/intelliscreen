FROM node:22-alpine AS base

WORKDIR /app

ENV NODE_ENV=production

# Install production dependencies reproducibly from lockfile
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force

# Copy application source
COPY src ./src

# Drop root privileges
RUN chown -R node:node /app
USER node

ARG GIT_REVISION=dev
LABEL org.opencontainers.image.title="IntelliScreen Backend" \
      org.opencontainers.image.description="Node.js Express API and Socket.IO coordinator for IntelliScreen AI proctoring" \
      org.opencontainers.image.source="https://github.com/SahilAgarwal2004/intelliscreen" \
      org.opencontainers.image.revision="${GIT_REVISION}" \
      org.opencontainers.image.licenses="AGPL-3.0-only"

ENV PORT=5001
EXPOSE 5001

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.PORT || 5001) + '/health').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["node", "src/index.js"]
