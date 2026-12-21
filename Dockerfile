# Production image for Brimble: built and pushed by .github/workflows/deploy.yml
# (from deploy/app/Dockerfile), then pinned here by commit. Brimble builds this
# file, which only pulls the image (brimble.toml build.dockerfile). Roll back by
# pointing this at an older tag. Edit a comment to redeploy the same image.
# Redeploy: 2026-12-14 (fbf69c3c: migration waited on the nightly backup).
FROM ghcr.io/cencori/cencori:6bd399fd3bde51aab7f2694da5b55b8fa2d64f82
# redeploy 2026-11-15T12:08Z
