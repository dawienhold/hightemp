FROM node:22-alpine
ENV NODE_ENV=production CRYPTO_DATA_ROOT=/data
WORKDIR /app
COPY scripts/crypto/ ./scripts/crypto/
COPY scripts/crypto-live/ ./scripts/crypto-live/
RUN mkdir -p /data && chown node:node /data
USER node
VOLUME ["/data"]
HEALTHCHECK --interval=30s --timeout=5s --start-period=60s CMD node scripts/crypto/healthcheck.js
CMD ["node", "scripts/crypto/runner.js"]
