FROM node:22-slim

# Fonts for card text rendering (slim images ship without any); ca-certificates
# for outbound HTTPS (Discord API + OAuth token exchange for the website)
RUN apt-get update && apt-get install -y --no-install-recommends \
    fonts-dejavu-core openssl ca-certificates && rm -rf /var/lib/apt/lists/*

WORKDIR /app

COPY package*.json ./
COPY prisma ./prisma
RUN npm ci

COPY . .

# This image is the PRODUCTION artifact: production always uses PostgreSQL
# (see docs/CLAUDE.md — "SQLite dev, PostgreSQL prod"). The checked-in schema
# stays sqlite for zero-setup local dev; only the image's copy is switched.
RUN sed -i 's/provider = "sqlite"/provider = "postgresql"/' prisma/schema.prisma
RUN npx prisma generate && npm run build

RUN chmod +x docker-entrypoint.sh
CMD ["./docker-entrypoint.sh"]
