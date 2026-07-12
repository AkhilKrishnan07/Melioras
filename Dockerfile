FROM node:22-slim

# Fonts for card text rendering (slim images ship without any)
RUN apt-get update && apt-get install -y --no-install-recommends fonts-dejavu-core openssl && rm -rf /var/lib/apt/lists/*

WORKDIR /app

COPY package*.json ./
COPY prisma ./prisma
RUN npm ci

COPY . .
RUN npx prisma generate && npm run build

# Sharded entry point; scales to any number of shards automatically
CMD ["node", "dist/index.js"]
