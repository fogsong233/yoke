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
    copy_release() {
        case "$1" in
            https://*)
                progress=--silent
                if [ "${3:-}" = archive ] && [ -t 2 ]; then progress=--progress-bar; fi
                curl --fail --show-error --location "$progress" --proto '=https' --proto-redir '=https' -o "$2" "$1"
                ;;
            *) cp -- "$1" "$2" ;;
        esac
    }
    root=$source_dir
    digest=
    expanded=
    unset YOKE_INSTALL_STAGING
    if [ ! -f "$root/runtime/installer.mjs" ] || { [ -n "$version" ] && [ -f "$root/LATEST" ]; }; then
        target=${install_dir:-"$HOME/.local/opt/yoke"}
        case "$target" in
            /*) ;;
            *) echo 'Choose an absolute installation directory' >&2; exit 1 ;;
        esac
        while [ ! -d "$target" ]; do target=$(dirname -- "$target"); done
        tmp=$(mktemp -d "${target%/}/.yoke-install.XXXXXXXX" 2>/dev/null) ||
            tmp=$(mktemp -d "${TMPDIR:-/tmp}/.yoke-install.XXXXXXXX")
        trap 'if [ -n "$expanded" ]; then rm -rf -- "$expanded"; fi; rm -rf -- "$tmp"' EXIT
        trap 'exit 1' HUP INT TERM
        printf 'Yoke: Resolving release\n' >&2
        case "$source_dir" in
            *.tar.gz) archive=$source_dir ;;
            *)
                if [ -z "$version" ]; then
                    copy_release "${source_dir%/}/LATEST" "$tmp/version"
                    version=$(cat "$tmp/version")
                fi
                case "$version" in
                    ''|*[!0-9A-Za-z.+-]*|.*|*..*) echo "Invalid version" >&2; exit 1 ;;
                esac
                archive="${source_dir%/}/yoke-$version-linux-x64-$flavor.tar.gz"
                ;;
        esac
        copy_release "$archive.sha256" "$tmp/digest"
        printf 'Yoke: Downloading %s\n' "${archive##*/}" >&2
        copy_release "$archive" "$tmp/release.tar.gz" archive
        printf 'Yoke: Verifying SHA-256\n' >&2
        digest=$(cat "$tmp/digest")
        actual=$(sha256sum "$tmp/release.tar.gz")
        [ "${actual%% *}" = "$digest" ] || { echo "Archive checksum mismatch" >&2; exit 1; }
        destination=$tmp
        config_home=${XDG_CONFIG_HOME:-"$HOME/.config"}
        if [ -z "$install_dir" ] && { [ -n "$data_dir" ] || [ -f "$config_home/yoke/bootstrap.toml" ]; }; then
            mkdir "$tmp/probe"
            if tar -xf "$tmp/release.tar.gz" -C "$tmp/probe" --occurrence --no-same-owner runtime/node runtime/installer.mjs runtime/cli.cjs 2>/dev/null; then
                set -- staging-root
                if [ -n "$data_dir" ]; then set -- "$@" --data-dir "$data_dir"; fi
                resolved=$("$tmp/probe/runtime/node" "$tmp/probe/runtime/installer.mjs" "$@" 2>/dev/null) || resolved=
                case "$resolved" in
                    /*)
                        while [ ! -d "$resolved" ]; do resolved=$(dirname -- "$resolved"); done
                        if [ "$resolved" != "$target" ]; then
                            expanded=$(mktemp -d "${resolved%/}/.yoke-install.XXXXXXXX" 2>/dev/null) || expanded=
                            destination=${expanded:-$tmp}
                        fi
                        ;;
                esac
            fi
        fi
        root=$destination/release
        mkdir "$root"
        printf 'Yoke: Extracting to %s\n' "$root" >&2
        tar -xzf "$tmp/release.tar.gz" -C "$root" --no-same-owner
        export YOKE_INSTALL_STAGING=$root
    fi
    set -- install --source "$source_dir"
    if [ -n "$digest" ]; then set -- "$@" --digest "$digest"; fi
    if [ -n "$version" ]; then set -- "$@" --version "$version"; fi
    if [ -n "$install_dir" ]; then set -- "$@" --install-dir "$install_dir"; fi
    if [ -n "$data_dir" ]; then set -- "$@" --data-dir "$data_dir"; fi
    if [ "$flavor" = cli ]; then set -- "$@" --cli-only; fi
    printf 'Yoke: Installing\n' >&2
    "$root/runtime/node" "$root/runtime/installer.mjs" "$@"
)
install_yoke "$@"
