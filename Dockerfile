# Production image for Brimble: built and pushed by .github/workflows/deploy.yml
# (from deploy/app/Dockerfile), then pinned here by commit. Brimble builds this
# file, which only pulls the image (brimble.toml build.dockerfile). Roll back by
# pointing this at an older tag. Edit a comment to redeploy the same image.
# Redeploy: 2026-12-14 (fbf69c3c: migration waited on the nightly backup).
FROM ghcr.io/cencori/cencori:93cea6675ccafaef3d82d29cec05e7c178e97d91
# redeploy 2026-12-23T11:15Z (d97eb83b: Brimble could not push the built image)
