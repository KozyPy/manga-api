# Dockerfile
# Single-stage on purpose: the API has no native dependencies, so the image
# stays small and builds fast on free CI minutes.

FROM node:22-alpine

ENV NODE_ENV=production
WORKDIR /app

# Install deps first so layer caching survives source edits.
COPY package*.json ./
RUN npm ci --omit=dev || npm install --omit=dev

COPY src ./src

# Run unprivileged.
USER node

ENV PORT=3000
EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||3000)+'/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["node", "src/index.js"]
