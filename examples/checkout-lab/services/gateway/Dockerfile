FROM node:24-alpine

WORKDIR /app
COPY package.json ./
COPY server.js ./
COPY public ./public

ENV NODE_ENV=production
USER node
EXPOSE 8080
CMD ["node", "server.js"]
