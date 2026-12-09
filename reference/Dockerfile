# Build from the repository root so the preset folder is available:
#   docker build -f reference/Dockerfile -t guildwright .
FROM oven/bun:1.4.4

WORKDIR /app

COPY reference/package.json reference/bun.lock ./reference/
RUN cd reference && bun install --frozen-lockfile

COPY reference ./reference
COPY presets ./presets

WORKDIR /app/reference

ENV PRESET_PATH=../presets/oss-project/preset.json
ENV DATABASE_PATH=/app/data/guildwright.sqlite

RUN mkdir -p /app/data

CMD ["bun", "src/index.ts"]
