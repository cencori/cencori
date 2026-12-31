# Production image for Brimble: built and pushed by .github/workflows/deploy.yml
# (from deploy/app/Dockerfile), then pinned here by commit. Brimble builds this
# file, which only pulls the image (brimble.toml build.dockerfile). Roll back by
# pointing this at an older tag. Edit a comment to redeploy the same image.
# Redeploy: 2026-12-14 (fbf69c3c: migration waited on the nightly backup).
FROM ghcr.io/cencori/cencori:77fcd01af5c86f41ea51b51ba62a66fc15233ec8
# redeploy 2026-12-31T11:45Z (ab7a1f0f: Brimble's builder ran out of disk)
