#!/usr/bin/env bash
set -euo pipefail

packages=(
  gstreamer1.0-plugins-base gstreamer1.0-plugins-good gstreamer1.0-plugins-bad
  gstreamer1.0-plugins-ugly gstreamer1.0-nice gstreamer1.0-x gstreamer1.0-pipewire
)
mode=${1:-runtime}
case "$mode" in
  runtime) ;;
  development|test)
    packages+=(pkg-config gstreamer1.0-tools libgstreamer1.0-dev libgstreamer-plugins-base1.0-dev libgstreamer-plugins-bad1.0-dev libnice-dev)
    ;;
  *) printf 'Usage: bash scripts/desktop/install-gstreamer-linux.sh [runtime|development|test]\n' >&2; exit 2 ;;
esac
if [[ "$mode" == test ]]; then
  packages+=(coturn xvfb xauth)
fi

sudo apt-get install -y --no-install-recommends "${packages[@]}"
