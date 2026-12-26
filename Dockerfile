# Production image for Brimble: built and pushed by .github/workflows/deploy.yml
# (from deploy/app/Dockerfile), then pinned here by commit. Brimble builds this
# file, which only pulls the image (brimble.toml build.dockerfile). Roll back by
# pointing this at an older tag. Edit a comment to redeploy the same image.
# Redeploy: 2026-12-14 (fbf69c3c: migration waited on the nightly backup).
FROM ghcr.io/cencori/cencori:1d9df0d68c421b389ced39b3f853f8ee64a95952
# redeploy 2026-12-23T11:15Z (d97eb83b: Brimble could not push the built image)
