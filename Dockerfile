FROM node:22-alpine

WORKDIR /app

COPY package*.json ./
RUN npm ci --omit=dev

COPY . .

ENV NODE_ENV=production
ENV NO_TUNNEL=1
ENV PORT=7860

EXPOSE 7860

CMD ["node", "server/index.js"]
