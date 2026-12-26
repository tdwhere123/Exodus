#!/bin/sh
# Installs the Exodus CLI from a release archive. Needs only sh, tar,
# sha256sum or shasum, and curl or wget; no Node, npm, or compiler.
#
#   EXODUS_RELEASE_BASE_URL=<mirror-url> EXODUS_VERSION=<version> ./scripts/distribution/install.sh
#
# Environment:
#   EXODUS_CHANNEL           release train to check: stable or preview
#                            (default: stable; preview is a maintainers' test train)
#   EXODUS_VERSION           required exact version to install
#   EXODUS_HOME              Exodus home directory (default: ~/.exodus-release)
#   EXODUS_INSTALL_BIN_DIR   where the `exodus` command goes (default: ~/.local/bin)
#   EXODUS_RELEASE_BASE_URL  required release mirror; Exodus does not use T3 GitHub
#   EXODUS_RELEASE_REPOSITORY optional owner/repo for later version discovery
#
# The archive is unpacked into $EXODUS_HOME/cli-runtime/versions/<version>, the
# same layout `exodus service install` uses, so the service reuses this download
# instead of fetching the release again.
set -eu

base_url="${EXODUS_RELEASE_BASE_URL:-}"
# Match the PowerShell installer before appending /v<version>/<asset>.
while [ "${base_url%/}" != "$base_url" ]; do base_url="${base_url%/}"; done
exodus_home="${EXODUS_HOME:-$HOME/.exodus-release}"
case "$exodus_home" in
  /*) ;;
  *)
    # Preserve cwd's trailing newlines; trim only pwd's newline and the sentinel.
    exodus_cwd="$(pwd -P && printf .)"
    exodus_home="${exodus_cwd%??}/$exodus_home"
    ;;
esac
bin_dir="${EXODUS_INSTALL_BIN_DIR:-$HOME/.local/bin}"
# Trailing slashes would put `//` in the paths the Exodus command guard compares.
while [ "${exodus_home%/}" != "$exodus_home" ] && [ "$exodus_home" != / ]; do exodus_home="${exodus_home%/}"; done
while [ "${bin_dir%/}" != "$bin_dir" ] && [ "$bin_dir" != / ]; do bin_dir="${bin_dir%/}"; done
# Absolute, so the PATH hint never adds a folder that changes with the working directory.
case "$bin_dir" in /*) ;; *) bin_dir="$PWD/$bin_dir" ;; esac

fail() {
  printf '\nexodus install: %s\n' "$1" >&2
  exit 1
}

# Resolve existing parents physically, and keep missing leaves beneath them.
# The trailing dot preserves paths whose last character is a newline.
canonical_install_path() (
  case "$1" in /*) ;; *) exit 1 ;; esac
  if [ -d "$1" ]; then
    CDPATH='' cd -P -- "$1" && printf '%s.' "$PWD"
    exit
  fi
  [ ! -L "$1" ] || exit 1
  parent="${1%/*}"
  [ -n "$parent" ] || parent=/
  resolved="$(canonical_install_path "$parent")" || exit 1
  resolved="${resolved%.}"
  case "${1##*/}" in
    '' | .) printf '%s.' "$resolved" ;;
    ..)
      parent="${resolved%/*}"
      printf '%s.' "${parent:-/}"
      ;;
    *) printf '%s/%s.' "${resolved%/}" "${1##*/}" ;;
  esac
)

assert_install_destination() {
  for name in .t3 .pi .codex .claude; do
    case "$1" in "$HOME/$name" | "$HOME/$name/"*) fail "unsafe install destination: $1" ;; esac
  done
  destination="$(canonical_install_path "$1")" || fail "cannot resolve install destination: $1"
  for name in .t3 .pi .codex .claude; do
    protected="$(canonical_install_path "$HOME/$name")" || fail "cannot resolve protected home: $HOME/$name"
    protected="${protected%.}"
    case "${destination%.}" in
      "$protected" | "${protected%/}/"*) fail "unsafe install destination: $1" ;;
    esac
  done
}

[ -n "$base_url" ] || fail "EXODUS_RELEASE_BASE_URL is not set; Exodus does not download T3 Code GitHub releases."

# ANSI stays on stderr, so `curl ... | sh` still gets progress.
interactive=false
if [ -t 2 ] && [ "${TERM:-}" != dumb ]; then interactive=true; fi
reset= bold= muted= accent= green=
if "$interactive" && [ -z "${NO_COLOR:-}" ]; then
  reset="$(printf '\033[0m')"; bold="$(printf '\033[1m')"
  muted="$(printf '\033[2m')"; accent="$(printf '\033[94m')"; green="$(printf '\033[32m')"
fi
step() {
  if "$interactive"; then printf '\r\033[2K  %s%s%s' "$muted" "$1" "$reset" >&2
  else printf '  %s\n' "$1" >&2; fi
}
if "$interactive"; then
  printf '\n%s' "$bold" >&2
  printf '  %s\n' '██████████ ████████ ' >&2
  printf '  %s\n' '    ███       ▄██▀       Exodus' >&2
  printf '  %s%s     %sCLI installer%s\n' '    ███       ████▄ ' "$reset" "$muted" "$reset$bold" >&2
  printf '  %s\n' '    ███    ▄     ███' >&2
  printf '  %s\n' '    ███    ███████▀ ' >&2
  printf '%s\n' "$reset" >&2
fi
step "Finding your release..."

# Sleeps 1, 2, then 4 s before retrying a 408, 429, 5xx, or network error. Not curl
# --retry: older curl waits out any Retry-After, however long.
backoff() {
  case "$1" in 408 | 429) ;; 4??) return 1 ;; esac
  [ "$2" -lt 4 ] && sleep "$((1 << ($2 - 1)))"
}

# Exit 44 on a 404 so callers can tell "no such asset" from a network failure.
fetch() {
  if command -v curl >/dev/null 2>&1; then
    attempt=1
    while :; do
      code=0; status="$(curl -sSL -H "Accept: ${3:-*/*}" -w '%{http_code}' "$1" -o "$2")" || code=$?
      case "$code:$status" in 0:2??) break ;; esac
      backoff "$status" "$attempt" || break
      attempt=$((attempt + 1))
    done
    [ "$code" -eq 0 ] || return 1
    case "$status" in
      2??) return 0 ;;
      404) return 44 ;;
      *) printf 'GET %s returned HTTP %s\n' "$1" "$status" >&2; return 1 ;;
    esac
  elif command -v wget >/dev/null 2>&1; then
    wget -q --server-response --header="Accept: ${3:-*/*}" "$1" -O "$2" 2>"$2.headers" && rm -f "$2.headers" && return 0
    if grep -q ' 404 ' "$2.headers" 2>/dev/null; then rm -f "$2.headers"; return 44; fi
    cat "$2.headers" >&2; rm -f "$2.headers"; return 1
  else
    fail "curl or wget is required"
  fi
}

mb() {
  tenths=$((($1 * 10 + 524288) / 1048576))
  printf '%s.%s' "$((tenths / 10))" "$((tenths % 10))"
}
download_start() {
  if command -v curl >/dev/null 2>&1; then
    curl -fsSL -w '%{http_code}' -D "$2.headers" "$1" -o "$2" >"$2.status" 2>"$2.errors" &
  else
    wget -q --server-response "$1" -O "$2" 2>"$2.headers" &
  fi
  download_pid=$!
}
# Reaps the finished download, then restarts it if curl hit a transient error.
download_retry() {
  result=0; wait "$download_pid" || result=$?
  download_pid=
  [ "$result" -ne 0 ] && [ -f "$2.status" ] && backoff "$(cat "$2.status")" "$attempt" || return 1
  attempt=$((attempt + 1))
  download_start "$1" "$2"
}
# Poll the file written by the downloader; no progress-output parsing or extra request.
download() {
  if ! "$interactive"; then fetch "$1" "$2"; return; fi
  attempt=1
  download_start "$1" "$2"
  previous=-1
  cr="$(printf '\r')"
  while kill -0 "$download_pid" 2>/dev/null || download_retry "$1" "$2"; do
    bytes=0; total=0
    if [ -f "$2" ]; then bytes="$(wc -c < "$2")"; fi
    if [ -f "$2.headers" ]; then
      while read -r key value; do
        case "$key" in
          HTTP/*) total=0 ;;
          [Cc]ontent-[Ll]ength:) total="${value%"$cr"}" ;;
        esac
      done < "$2.headers"
    fi
    case "$total" in ''|*[!0-9]*) total=0 ;; esac
    if [ "$bytes" -ne "$previous" ]; then
      if [ "$total" -gt 0 ]; then
        percent=$((bytes * 100 / total)); [ "$percent" -le 100 ] || percent=100
        filled=$((percent * 32 / 100)); bar=; rest=; n=0
        while [ "$n" -lt 32 ]; do
          if [ "$n" -lt "$filled" ]; then bar="${bar}■"; else rest="${rest}·"; fi
          n=$((n + 1))
        done
        printf '\r\033[2K  %s%s%s%s%s %3d%%  %s%s / %s MB%s' "$accent" "$bar" "$reset$muted" "$rest" "$reset" "$percent" "$muted" "$(mb "$bytes")" "$(mb "$total")" "$reset" >&2
      else
        printf '\r\033[2K  %sDownloading%s  %s MB' "$muted" "$reset" "$(mb "$bytes")" >&2
      fi
      previous="$bytes"
    fi
    sleep 0.1
  done
  if [ "$result" -ne 0 ]; then
    printf '\n' >&2
    if [ -f "$2.errors" ]; then cat "$2.errors" >&2; else cat "$2.headers" >&2; fi
    return "$result"
  fi
  size="$(mb "$(wc -c < "$2")")"
  printf '\r\033[2K  %s■■■■■■■■■■■■■■■■■■■■■■■■■■■■■■■■%s 100%%  %s%s / %s MB%s\n' "$accent" "$reset" "$muted" "$size" "$size" "$reset" >&2
  rm -f "$2.headers" "$2.errors" "$2.status"
}

case "$(uname -s)" in
  Darwin) platform="darwin" ;;
  Linux) platform="linux" ;;
  *) fail "unsupported operating system $(uname -s); use the desktop app or npm" ;;
esac
case "$(uname -m)" in
  arm64 | aarch64) arch="arm64" ;;
  x86_64 | amd64) arch="x64" ;;
  *) fail "unsupported architecture $(uname -m)" ;;
esac
if [ "${platform}-${arch}" = darwin-x64 ]; then
  fail "there is no exodus CLI archive for Intel Macs. Install the desktop app, or run a server from source (see docs/operations/development.md)."
fi
command -v tar >/dev/null 2>&1 || fail "tar is required"
if command -v sha256sum >/dev/null 2>&1; then
  checksum() { sha256sum < "$1" | cut -d' ' -f1; }
elif command -v shasum >/dev/null 2>&1; then
  checksum() { shasum -a 256 < "$1" | cut -d' ' -f1; }
else
  fail "sha256sum or shasum is required"
fi

channel="${EXODUS_CHANNEL:-stable}"
case "$channel" in
  stable | preview) ;;
  *) fail "EXODUS_CHANNEL must be stable or preview" ;;
esac
version="${EXODUS_VERSION:-}"
[ -n "$version" ] || fail "EXODUS_VERSION is not set; set EXODUS_VERSION alongside EXODUS_RELEASE_BASE_URL (Exodus does not query GitHub releases)."
case "$version" in
  . | .. | */*) fail "EXODUS_VERSION must be a single version name" ;;
  *-preview.*)
    printf '%s\n' \
      "exodus ${version} is a preview build." \
      "  Preview builds are cut by maintainers from unreleased branches to exercise the release" \
      "  pipeline. They can be broken, receive no fixes, and are never offered as updates." \
      "  Set EXODUS_CHANNEL=stable (the default) for a supported build." >&2
    if [ "$channel" != "preview" ] && [ -z "${EXODUS_VERSION:-}" ]; then
      fail "refusing a preview build that was not explicitly requested"
    fi
    ;;
esac

stem="exodus-${version}-${platform}-${arch}"
archive="${stem}.tar.gz"
versions_dir="${exodus_home}/cli-runtime/versions"
target_dir="${versions_dir}/${version}"
launchers="${exodus_home}/cli-runtime/launchers"
release_source="${exodus_home}/cli-runtime/release-source"
repository="${EXODUS_RELEASE_REPOSITORY:-}"
source_cr="$(printf '\r')"
case "$base_url$repository" in
  *'
'* | *"$source_cr"*) fail "release source values must be single-line" ;;
esac
for destination_path in "$exodus_home" "${exodus_home}/runtime" "${exodus_home}/cli-runtime" "$versions_dir" "$target_dir" \
  "${target_dir}/.install-complete" "${target_dir}/exodus" "$launchers" "$release_source" "$bin_dir"; do
  assert_install_destination "$destination_path"
done

if [ -f "${target_dir}/.install-complete" ] && [ "$(cat "${target_dir}/.install-complete")" = "$version" ]; then
  step "Version ${version} is already downloaded."
else
  mkdir -p "$versions_dir"
  staging="$(mktemp -d "${versions_dir}/.staging-XXXXXX")"
  download_pid=
  trap '[ -z "$download_pid" ] || { kill "$download_pid" 2>/dev/null || true; wait "$download_pid" 2>/dev/null || true; }; rm -rf "$staging"' EXIT
  trap 'printf "\n" >&2; exit 130' INT
  trap 'printf "\n" >&2; exit 143' TERM

  if "$interactive"; then printf '\r\033[2K' >&2; fi
  printf '  %sInstalling%s Exodus %s%s%s\n\n' "$muted" "$reset" "$bold" "$version" "$reset" >&2
  step "Downloading..."
  fetch_status=0
  fetch "${base_url}/v${version}/SHA256SUMS" "${staging}/SHA256SUMS" || fetch_status=$?
  if [ "$fetch_status" -eq 44 ]; then
    fail "exodus ${version} has no release archive for ${platform}-${arch}; try installing with \`npm install -g @exodus/cli@${version}\`"
  elif [ "$fetch_status" -ne 0 ]; then
    fail "could not download the release checksums"
  fi
  expected="$(grep " \*\{0,1\}${archive}\$" "${staging}/SHA256SUMS" | cut -d' ' -f1)"
  [ -n "$expected" ] || fail "exodus ${version} has no release archive for ${platform}-${arch}"
  download "${base_url}/v${version}/${archive}" "${staging}/${archive}" || fail "could not download ${archive}"

  step "Verifying the download..."
  actual="$(checksum "${staging}/${archive}")"
  [ "$actual" = "$expected" ] || fail "checksum mismatch for ${archive}"

  step "Extracting Exodus..."
  tar -xzf "${staging}/${archive}" -C "$staging" --strip-components=1
  rm -f "${staging}/${archive}" "${staging}/SHA256SUMS"
  "${staging}/exodus" --version >/dev/null || fail "the downloaded executable does not run"
  printf '%s\n' "$version" > "${staging}/.install-complete"

  rm -rf "$target_dir"
  mv "$staging" "$target_dir"
  # When a concurrent install published first, mv moved this copy inside it; keep only theirs.
  rm -rf "${target_dir}/${staging##*/}"
  trap - EXIT
fi

step "Setting up the exodus command..."
mkdir -p "$bin_dir"
# Exec by absolute path: through a symlink, argv0 is the link, and the Cursor SDK looks for its
# helpers beside it. t3 update and t3 install write the same script.
nl='
'
launcher_head="#!/bin/sh${nl}exec '"
launcher_tail="' \"\$@\"${nl}"
# The x keeps a trailing newline in the path through command substitution.
launcher_script() {
  quoted="$(printf '%sx' "$1" | sed "s/'/'\\\\''/g")"
  printf '%s%s%s' "$launcher_head" "${quoted%x}" "$launcher_tail"
}
# The executable an unedited launcher script at $1 runs; a user's own wrapper prints nothing.
script_exodus() {
  [ -f "$1" ] && [ ! -L "$1" ] && [ "$(wc -c < "$1")" -le 4096 ] || return 0
  contents="$(cat "$1"; printf x)"
  contents="${contents%x}"
  case "$contents" in "$launcher_head"*"$launcher_tail") ;; *) return 0 ;; esac
  quoted="${contents#"$launcher_head"}"
  unquoted="$(printf '%sx' "${quoted%"$launcher_tail"}" | sed "s/'\\\\''/'/g")"
  unquoted="${unquoted%x}"
  [ -n "$unquoted" ] && [ "$(launcher_script "$unquoted"; printf x)" = "${contents}x" ] && printf '%s' "$unquoted"
  return 0
}
# Replace only this home's own t3 launchers: into its versions, or the desktop app's launcher.
# Anything else (a user's script, a copied binary) belongs to someone else.
# Exactly <versions>/<version>/exodus ($1 under $2), never another program inside a version.
version_exodus() {
  case "$1" in "$2"/*) ;; *) return 1 ;; esac
  case "${1#"$2"/}" in */*/*) return 1 ;; */exodus) return 0 ;; *) return 1 ;; esac
}
slot_empty=true
if [ -e "${bin_dir}/exodus" ] || [ -L "${bin_dir}/exodus" ]; then
  slot_empty=false
  owned=false
  real_versions_dir="$(CDPATH='' cd -P -- "$versions_dir" && pwd)"
  if [ -L "${bin_dir}/exodus" ]; then
    existing="$(readlink "${bin_dir}/exodus" 2>/dev/null || true)"
    case "$existing" in /*) ;; *) existing="${bin_dir}/${existing}" ;; esac
  else
    existing="$(script_exodus "${bin_dir}/exodus")"
  fi
  if [ -n "$existing" ]; then
    # Through a symlinked T3 home the path names the alias; resolve its folder to compare.
    existing_dir="$(CDPATH='' cd -P -- "$(dirname -- "$existing")" 2>/dev/null && pwd || true)"
    # The text alone counts only without . or .. segments (a pruned version leaves a dangling path).
    case "$existing" in
      */./* | */../* | */. | */..) ;;
      *)
        if version_exodus "$existing" "$versions_dir" || version_exodus "$existing" "$real_versions_dir" ||
          [ "$existing" = "${exodus_home}/bin/exodus" ]; then owned=true; fi
        ;;
    esac
    if [ -n "$existing_dir" ] && version_exodus "${existing_dir}/${existing##*/}" "$real_versions_dir"; then
      owned=true
    fi
  fi
  "$owned" || fail "another exodus is already at ${bin_dir}/exodus. Remove it and run this again, or run ${target_dir}/exodus directly."
fi
launcher_tmp="$(mktemp "${bin_dir}/.exodus.XXXXXX")"
trap 'rm -f "$launcher_tmp"' EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
launcher_script "${target_dir}/exodus" > "$launcher_tmp"
chmod 755 "$launcher_tmp"
# An empty spot is hard-linked without -f, so a file that appears after the check above is kept.
if "$slot_empty"; then
  ln "$launcher_tmp" "${bin_dir}/exodus" || fail "could not write ${bin_dir}/exodus; something else was created there."
else
  # Known race, accepted: a file written here after the ownership check above is overwritten.
  # mv replaces a legacy symlink rather than writing through it.
  mv -f "$launcher_tmp" "${bin_dir}/exodus"
fi
rm -f "$launcher_tmp"
trap - EXIT
# Pruning keeps what this launcher points at; a background service cannot see bin_dir otherwise.
launcher="$(CDPATH='' cd -P -- "$bin_dir" && pwd)/exodus"
grep -qxF "$launcher" "$launchers" 2>/dev/null || printf '%s\n' "$launcher" >> "$launchers"
source_channel=stable
case "$version" in *-preview.*) source_channel=preview ;; esac
source_temp="$(mktemp "${exodus_home}/cli-runtime/.release-source-XXXXXX")"
printf '%s\n%s\n%s\n' "$source_channel" "$base_url" "$repository" > "$source_temp"
chmod 600 "$source_temp"
mv -f "$source_temp" "$release_source"
printf '  Update source saved. Use exodus update, or exodus update <version> for a mirror without a release index.\n' >&2
if "$interactive"; then printf '\r\033[2K' >&2; fi
printf '  %sInstalled Exodus %s%s\n\n' "$green" "$version" "$reset" >&2
# The folder a shell reads its startup file from: $1 when set and safe to paste, else $2 when
# unset. A set but unsafe folder prints nothing, since the default would never be read.
read_from() {
  case "$1" in
    "") printf '%s' "$2" ;;
    /*) case "$1" in *[!A-Za-z0-9_./-]*) ;; *) printf '%s' "$1" ;; esac ;;
  esac
}
# A command to paste for zsh, Linux bash, or fish, like `t3 install` prints. macOS bash reads only
# one of several startup files, so no single file is safe to change there.
path_command=
path_rest="$bin_dir"
path_prefix=
case "$bin_dir" in "$HOME"/*) path_rest="${bin_dir#"$HOME"}" path_prefix='$HOME' ;; esac
case "$path_rest" in *[!A-Za-z0-9_./-]*) path_rest= ;; esac
if [ -n "$path_rest" ]; then
  # Last on PATH, so it never shadows another exodus.
  path_line="export PATH=\"\$PATH:${path_prefix}${path_rest}\""
  shell_name="${SHELL:-}"
  case "${shell_name##*/}" in
    zsh)
      # zsh reads .zshrc from ZDOTDIR when it is set; ~/.zshrc would never be read then.
      zsh_dir="$(read_from "${ZDOTDIR:-}" '~')"
      [ -z "$zsh_dir" ] || path_command="printf '\\n%s\\n' '${path_line}' >> ${zsh_dir}/.zshrc" ;;
    bash) [ "$platform" = darwin ] || path_command="printf '\\n%s\\n' '${path_line}' >> ~/.bashrc" ;;
    fish)
      # --path changes $PATH itself; fish_user_paths would go ahead of the system folders.
      config_dir="$(read_from "${XDG_CONFIG_HOME:-}" '~/.config')"
      fish_dir="${config_dir}/fish"
      [ -z "$config_dir" ] || path_command="mkdir -p ${fish_dir} && printf '\\n%s\\n' 'fish_add_path --append --path ${path_prefix}${path_rest}' >> ${fish_dir}/config.fish" ;;
  esac
fi
# An exodus earlier on PATH runs instead; the PATH command adds this folder last.
# A PATH entry with a trailing slash gives `dir//exodus`.
first_t3="$(command -v exodus 2>/dev/null | tr -s / || true)"
case "$first_t3" in "" | "${bin_dir}/exodus") first_t3= ;; esac
if [ -n "$first_t3" ]; then
  printf '  Another exodus at %s runs first, so run %s%s/exodus%s to use this one.\n\n' "$first_t3" "$bold" "$bin_dir" "$reset"
else
  case ":${PATH}:" in
    *":${bin_dir}:"* | *":${bin_dir}/:"*) printf '  Run %sexodus%s to use Exodus here, or %sexodus up%s to use it from your other devices.\n\n' "$bold" "$reset" "$bold" "$reset" ;;
    *)
      if [ -n "$path_command" ]; then
        printf '  %s is not on your PATH yet. Add it with:\n\n    %s\n\n  Then open a new terminal and run %sexodus%s.\n\n' "$bin_dir" "$path_command" "$bold" "$reset"
      else
        printf '  Add %s to your PATH, then run %sexodus%s.\n\n' "$bin_dir" "$bold" "$reset"
      fi
      ;;
  esac
fi
