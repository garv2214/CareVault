FROM node:24-alpine

ENV NODE_ENV=production
WORKDIR /app

COPY package*.json ./
RUN npm ci --omit=dev

COPY . .

RUN mkdir -p /data
ENV PORT=5001 DB_PATH=/data/carevault.json

EXPOSE 5001
CMD ["node", "index.js"]
