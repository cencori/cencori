# Production image for Brimble: built and pushed by .github/workflows/deploy.yml
# (from deploy/app/Dockerfile), then pinned here by commit. Brimble builds this
# file, which only pulls the image (brimble.toml build.dockerfile). Roll back by
# pointing this at an older tag. Edit a comment to redeploy the same image.
# Redeploy: 2026-12-14 (fbf69c3c: migration waited on the nightly backup).
FROM ghcr.io/cencori/cencori:f64cf9c74c7110e6d1ea0cec25c2cabcf10ce9b4
# redeploy 2026-12-23T11:15Z (d97eb83b: Brimble could not push the built image)
