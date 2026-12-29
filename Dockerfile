# Step 1: build the web page
FROM node:26.15.1-alpine AS web
WORKDIR /web
COPY web/package.json web/package-lock.json ./
RUN npm ci
COPY web .
RUN npm run build

# Step 2: the backend. Node.js runs TypeScript directly, so there is no build step.
FROM node:26.15.1-alpine AS backend
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY src src
# Node.js looks up host names with these threads (default 4). When some services are down, such a question
# can hang for seconds. More threads keep the others working.
ENV UV_THREADPOOL_SIZE=16
USER node

# Only for "npm test"
FROM backend AS tests
COPY tests tests
COPY web/src web/src
CMD ["sh", "-c", "npm run test:unit && npm run test:integration"]

# Step 3: backend + web page
FROM backend
COPY --from=web /web/dist web/dist
CMD ["node", "src/gateway/main.ts"]
