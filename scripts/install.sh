#!/bin/sh
set -eu
umask 077

install_yoke() (
    source_dir=${YOKE_RELEASES:-'@YOKE_RELEASES@'}
    version= flavor=desktop install_dir= data_dir=
    while [ "$#" -gt 0 ]; do
        case "$1" in
            --source) source_dir=${2:?Missing source}; shift ;;
            --version) version=${2:?Missing version}; shift ;;
            --install-dir) install_dir=${2:?Missing install directory}; shift ;;
            --data-dir) data_dir=${2:?Missing data directory}; shift ;;
            --cli-only) flavor=cli ;;
            *) printf 'Unknown option: %s\n' "$1" >&2; exit 2 ;;
        esac
        shift
    done
    if [ -z "$source_dir" ] || [ "$source_dir" = '@YOKE_'RELEASES@ ]; then
        case "$0" in
            */install.sh) source_dir=$(CDPATH='' cd -P -- "$(dirname "$0")" && pwd) ;;
            *) echo "Use --source <release directory or HTTPS URL>" >&2; exit 2 ;;
        esac
    fi
    case "$source_dir" in
        https://*) ;;
        *://*) echo "Remote releases require HTTPS" >&2; exit 2 ;;
        /*) ;;
        *) source_dir=$PWD/$source_dir ;;
    esac
    if [ "$(uname -s)" != Linux ] || [ "$(uname -m)" != x86_64 ]; then
        echo "Yoke currently requires Linux x64" >&2
        exit 1
    fi
    unset NODE_PATH NODE_OPTIONS
    tmp=$(mktemp -d "${TMPDIR:-/tmp}/yoke-install.XXXXXXXX")
    trap 'rm -rf -- "$tmp"' EXIT
    trap 'exit 1' HUP INT TERM
    copy_release() {
        case "$1" in
            https://*) curl -fsSL --proto '=https' --proto-redir '=https' -o "$2" "$1" ;;
            *) cp -- "$1" "$2" ;;
        esac
    }
    root=$source_dir
    digest=
    if [ ! -f "$root/runtime/installer.mjs" ]; then
        case "$source_dir" in
            *.tar.gz) archive=$source_dir ;;
            *)
                if [ -z "$version" ]; then
                    copy_release "${source_dir%/}/LATEST" "$tmp/version"
                    version=$(cat "$tmp/version")
                fi
                case "$version" in
                    ''|*[!0-9A-Za-z.-]*|.*|*..*) echo "Invalid version" >&2; exit 1 ;;
                esac
                archive="${source_dir%/}/yoke-$version-linux-x64-$flavor.tar.gz"
                ;;
        esac
        copy_release "$archive.sha256" "$tmp/digest"
        copy_release "$archive" "$tmp/release.tar.gz"
        digest=$(cat "$tmp/digest")
        actual=$(sha256sum "$tmp/release.tar.gz")
        [ "${actual%% *}" = "$digest" ] || { echo "Archive checksum mismatch" >&2; exit 1; }
        root=$tmp/release
        mkdir "$root"
        tar -xzf "$tmp/release.tar.gz" -C "$root" --no-same-owner
    fi
    set -- install --source "$source_dir"
    if [ -n "$digest" ]; then set -- "$@" --digest "$digest"; fi
    if [ -n "$version" ]; then set -- "$@" --version "$version"; fi
    if [ -n "$install_dir" ]; then set -- "$@" --install-dir "$install_dir"; fi
    if [ -n "$data_dir" ]; then set -- "$@" --data-dir "$data_dir"; fi
    if [ "$flavor" = cli ]; then set -- "$@" --cli-only; fi
    "$root/runtime/node" "$root/runtime/installer.mjs" "$@"
)
install_yoke "$@"
