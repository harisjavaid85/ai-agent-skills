#!/usr/bin/env bash
# Builds the image sandbox phase sessions run in: to-done:base from this
# repo, then the target repo's .to-done/Dockerfile on top. It holds programs
# only; the run's skills are mounted. The final image carries the contract
# label, the hash of both Dockerfiles, which the loop checks before a run.
set -euo pipefail

script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

base_image="to-done:base"
image_name=""
build_flags=()

usage() {
  cat <<'EOF'
Usage: build-image.sh [--image-name <name>] [--no-cache]

Run from the root of the repo you want an image for.

  --image-name  Final image tag (default: $TO_DONE_IMAGE, else to-done:<repo>).
  --no-cache    Rebuild every layer from scratch.
EOF
}

while [ $# -gt 0 ]; do
  case "$1" in
    --image-name) image_name="${2:?--image-name needs a value}"; shift 2 ;;
    --no-cache) build_flags+=(--no-cache); shift ;;
    -h|--help) usage; exit 0 ;;
    *) echo "Unknown argument: $1" >&2; usage >&2; exit 2 ;;
  esac
done

command -v docker >/dev/null 2>&1 || {
  echo "docker is not installed." >&2
  exit 2
}
docker info >/dev/null 2>&1 || {
  echo "The Docker daemon is not reachable. Start it and re-run." >&2
  exit 2
}

# The target repo is where this was invoked; the skills repo is where the script
# lives. Usually different, so each is derived from its own anchor.
target_dir="$(git rev-parse --show-toplevel 2>/dev/null || pwd)"
repo_tag="$(basename "$target_dir" | tr '[:upper:]' '[:lower:]' | tr -c 'a-z0-9._-' '-')"
repo_tag="${repo_tag%-}"
[ -n "$image_name" ] || image_name="${TO_DONE_IMAGE:-to-done:${repo_tag}}"

echo "Building ${base_image} as uid $(id -u):$(id -g)"

docker build "${build_flags[@]}" \
  --build-arg "AGENT_UID=$(id -u)" \
  --build-arg "AGENT_GID=$(id -g)" \
  --tag "$base_image" \
  --file "$script_dir/Dockerfile" \
  "$script_dir"

overlay="${target_dir}/.to-done/Dockerfile"
# Hashed exactly as runtime.mts contractOf hashes it.
b=$(sha256sum < "$script_dir/Dockerfile" | cut -c1-64)
o=none; [ -f "$overlay" ] && o=$(sha256sum < "$overlay" | cut -c1-64)
contract=$(printf 'base:%s\noverlay:%s\n' "$b" "$o" | sha256sum | cut -c1-64)

if [ -f "$overlay" ]; then
  echo "Building ${image_name} from ${overlay#"${target_dir}"/}"
  # Context is the repo root, so an overlay can COPY the lockfiles it warms
  # caches from.
  docker build "${build_flags[@]}" \
    --build-arg "BASE_IMAGE=${base_image}" \
    --label "to-done.contract=$contract" \
    --tag "$image_name" \
    --file "$overlay" \
    "$target_dir"
else
  echo "No .to-done/Dockerfile in ${target_dir}: labelling the base as ${image_name}"
  printf 'FROM %s\n' "$base_image" | docker build --label "to-done.contract=$contract" --tag "$image_name" -
fi

echo "Built ${image_name}."
