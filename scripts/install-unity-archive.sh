#!/bin/bash

# usage: install-unity-archive.sh <url> <integrity> <TAR_XZ|PKG> <destination>
# Extracts while downloading.

set -euo pipefail

url="$1"
algorithm="${2%%-*}"
expected="${2#*-}"
type="$3"
destination="$4"
name="${url##*/}"

case "$algorithm" in
  md5 | sha1 | sha256 | sha384 | sha512) ;;
  *)
    echo "Unsupported integrity: $2" >&2
    exit 1
    ;;
esac

chunk_size=$((32 * 1024 * 1024))
connections=16
curl_options=(-fsSL --connect-timeout 30 --speed-limit 1024 --speed-time 60)

work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT

if [ "$type" = PKG ] && ! command -v bsdtar > /dev/null; then
  echo "$name: bsdtar is required in the image to install this module. Install libarchive-tools." >&2
  exit 1
fi

# Writes the file to stdout in order while downloading chunks in parallel.
# Unity's server is about 10 MiB/s per connection for files which are not downloaded recently.
download() {
  local headers size ranges count i oldest
  local pids=()
  headers="$(curl "${curl_options[@]}" -I --retry 5 "$url" | tr -d '\r' | tr A-Z a-z)" || return 1
  # With redirects, headers of every response are printed, and only the last one is for the file
  IFS=: read -r size ranges <<< "$(awk '
    $1 ~ /^http\// { size = ""; ranges = "" }
    $1 == "content-length:" { size = $2 }
    $1 == "accept-ranges:" { ranges = $2 }
    END { print size ":" ranges }' <<< "$headers")"
  if [ -z "$size" ] || [ "$ranges" != bytes ]; then
    curl "${curl_options[@]}" "$url"
    return
  fi
  count=$(((size + chunk_size - 1) / chunk_size))

  for ((i = 0; i < count + connections; i++)); do
    oldest=$((i - connections))
    if ((oldest >= 0)); then
      wait "${pids[oldest]}" && cat "$work/$oldest" || {
        kill "${pids[@]:oldest}" 2> /dev/null
        return 1
      }
      rm "$work/$oldest"
    fi
    if ((i < count)); then
      # --max-filesize prevents downloading the whole file for each chunk if the server ignores the range
      curl "${curl_options[@]}" --retry 5 --retry-all-errors --max-filesize "$chunk_size" \
        -r "$((i * chunk_size))-$(((i + 1) * chunk_size - 1))" -o "$work/$i" "$url" &
      pids[i]=$!
    fi
  done
}

extract() {
  case "$type" in
    TAR_XZ) xz -dc -T0 | tar -xf - -C "$destination" --no-same-owner ;;
    PKG) bsdtar -xOf - '*/Payload' | bsdtar -xf - -C "$destination" --no-same-owner ;;
    *)
      echo "Unsupported archive type: $type" >&2
      return 1
      ;;
  esac
}

install_archive() {
  # Each attempt has its own file because the digest of a failed attempt might be written late
  local digest_file="$work/digest.$1"
  mkdir -p "$destination"

  # cat consumes what extract left, so that the digest covers the whole file
  download \
    | tee >("${algorithm}sum" > "$digest_file.tmp" && mv "$digest_file.tmp" "$digest_file") \
    | { extract && cat > /dev/null; } \
    || return 1

  # bash does not wait for the process substitution in a pipeline
  local i
  for i in {1..100}; do
    [ -s "$digest_file" ] && break
    sleep 0.1
  done

  local actual
  actual="$(cut -d' ' -f1 < "$digest_file" | tr a-f A-F | basenc --base16 -d | base64 -w0)"
  if [ "$actual" != "$expected" ]; then
    echo "$name: integrity mismatch: expected $expected but was $actual" >&2
    return 1
  fi
}

for attempt in 1 2 3; do
  echo "$name: installing (attempt $attempt)"
  SECONDS=0
  if install_archive "$attempt"; then
    echo "$name: installed in ${SECONDS}s"
    exit 0
  fi
done

echo "$name: failed to install" >&2
exit 1
