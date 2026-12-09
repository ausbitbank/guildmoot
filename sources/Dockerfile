# Build from the repository root:
#   docker build -f sources/Dockerfile -t guildwright-sources .
FROM oven/bun:1.4.4

WORKDIR /app

COPY sources/package.json sources/bun.lock ./
RUN bun install --frozen-lockfile

COPY sources ./
RUN mkdir -p /app/data

ENV SOURCES_CONFIG=/app/sources.json
ENV SOURCES_DATABASE=/app/data/sources.sqlite

CMD ["bun", "src/index.ts"]
