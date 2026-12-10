# The CMS as an image, for hosts that run containers (Kamal, for one) rather
# than Railway's build. One image serves any site: everything site-specific is
# in the environment (APP_URL, SITE_APP_URL, DATABASE_URL, S3_*,
# MEDIA_PUBLIC_BASE_URL). It runs its `cms_` migrations as it starts.
#
# Built from the repo root because the app depends on packages/billet-cms
# through `workspace:*`. Published by .github/workflows/image.yml.

# Keep the tag in step with .bun-version.
ARG BUN_VERSION=1.4.0

FROM oven/bun:${BUN_VERSION} AS build
WORKDIR /repo
COPY . .
RUN bun install --frozen-lockfile --ignore-scripts && bun run build

FROM oven/bun:${BUN_VERSION}
WORKDIR /repo
ENV NODE_ENV=production
ENV PORT=3000
COPY --from=build /repo /repo
USER bun
EXPOSE 3000
HEALTHCHECK --interval=10s --timeout=3s --start-period=20s \
  CMD bun -e "fetch('http://localhost:' + process.env.PORT + '/health').then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"
CMD ["bun", "run", "--cwd", "app", "start"]
