FROM node:24-alpine
WORKDIR /app
ENV NODE_ENV=production
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund
COPY tsconfig.json ./
COPY src ./src
# result files live on a volume mounted here; owned by the unprivileged user
RUN mkdir -p /data/files && chown -R node:node /data
ENV FILES_DIR=/data/files
USER node
EXPOSE 8787
HEALTHCHECK --interval=30s --timeout=5s --retries=3 --start-period=60s --start-interval=2s CMD wget -qO- http://127.0.0.1:8787/v1/health || exit 1
CMD ["node_modules/.bin/tsx", "src/server.ts"]
