FROM node:24-alpine AS build

ARG REACT_APP_API_URL=http://localhost:5001/api
ARG REACT_APP_CONTRACT_ADDRESS=
ENV REACT_APP_API_URL=$REACT_APP_API_URL
ENV REACT_APP_CONTRACT_ADDRESS=$REACT_APP_CONTRACT_ADDRESS
ENV CI=false

WORKDIR /app
COPY package*.json ./
RUN npm ci
COPY . .
RUN npm run build

FROM nginx:alpine
COPY nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build /app/build /usr/share/nginx/html
EXPOSE 80
CMD ["nginx", "-g", "daemon off;"]
