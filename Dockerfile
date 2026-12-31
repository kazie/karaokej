# Built and run with Podman; see deploy/systemd/karaokej.service.

# Full version and digest: each Node release then comes as a Dependabot patch PR, and a rebuild never reuses a
# stale cached image. Keep both FROM lines on the same image.
FROM node:26.15.1-alpine@sha256:5f34ae846dc28d3666d2929d94301a3cf79ca946c36f467525ee869dfb171e33 AS base
WORKDIR /app
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
# Install the exact pnpm version pinned in package.json ("packageManager").
RUN npm install -g "$(node -p "require('./package.json').packageManager")"

FROM base AS build
RUN pnpm install --frozen-lockfile
COPY . .
# The commit shown in the app; README.md has the build command.
ARG COMMIT
RUN pnpm build

FROM base AS prod-deps
RUN pnpm install --prod --frozen-lockfile

FROM node:26.15.1-alpine@sha256:5f34ae846dc28d3666d2929d94301a3cf79ca946c36f467525ee869dfb171e33
ENV NODE_ENV=production \
    PORT=3000 \
    KARAOKEJ_LIBRARY=/library \
    KARAOKEJ_DB=/data/karaokej.db
WORKDIR /app
COPY --from=prod-deps /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY --from=build /app/dist-server ./dist-server
COPY package.json ./
RUN mkdir -p /data && chown node:node /data
# For `podman exec karaokej karaokej log`; README.md has the commands.
RUN ln -s /app/dist-server/cli.mjs /usr/local/bin/karaokej
USER node
# The song index lives here; mount your .kfn library read-only at /library.
# The health check is defined in the systemd unit (Podman ignores HEALTHCHECK in OCI images).
VOLUME ["/data"]
EXPOSE 3000
CMD ["node", "dist-server/index.mjs"]
