FROM node:22-slim

WORKDIR /app
COPY package.json bun.lock* ./
RUN npm install --omit=dev
COPY . .
RUN npm run build

ENV PORT=3000
EXPOSE 3000
CMD ["npm", "run", "start"]
