#!/usr/bin/env bash

set -euxo pipefail

STARSHIP_VERSION="1.28.1"
STARSHIP_BASE_URL="https://github.com/starship/starship/releases/download/v${STARSHIP_VERSION}"

ZELLIJ_VERSION="0.46.1"
ZELLIJ_BASE_URL="https://github.com/zellij-org/zellij/releases/download/v${ZELLIJ_VERSION}"

BAT_VERSION="0.27.0"
BAT_BASE_URL="https://github.com/sharkdp/bat/releases/download/v${BAT_VERSION}"

JJ_VERSION="0.48.0"
JJ_BASE_URL="https://github.com/jj-vcs/jj/releases/download/v${JJ_VERSION}"

JQ_VERSION="1.8.2"
JQ_BASE_URL="https://github.com/jqlang/jq/releases/download/jq-${JQ_VERSION}"

TUICR_VERSION="0.31.0"
TUICR_BASE_URL="https://github.com/agavra/tuicr/releases/download/v${TUICR_VERSION}"

CRIT_VERSION="0.25.1"
CRIT_BASE_URL="https://github.com/tomasz-tomczyk/crit/releases/download/v${CRIT_VERSION}"

FZF_VERSION="0.76.0"
FZF_BASE_URL="https://github.com/junegunn/fzf/releases/download/v${FZF_VERSION}"

ATUIN_VERSION="18.29.0"
ATUIN_BASE_URL="https://github.com/atuinsh/atuin/releases/download/v${ATUIN_VERSION}"

GH_VERSION="2.108.0"
GH_BASE_URL="https://github.com/cli/cli/releases/download/v${GH_VERSION}"

# Every tool spells the same platform differently, and bat, jj and tuicr publish no
# checksum assets at all, so each platform keeps its identifier spellings and its pinned
# digests together.
function download_platform() {
	local PLATFORM="$1"
	local TRIPLE JQ_NAME CRIT_NAME FZF_NAME GH_ARCHIVE BAT_SHA256 JJ_SHA256 TUICR_SHA256
	case "${PLATFORM}" in
		Linux/aarch64)
			TRIPLE="aarch64-unknown-linux-musl"
			JQ_NAME="linux-arm64"
			CRIT_NAME="linux-arm64"
			FZF_NAME="linux_arm64"
			GH_ARCHIVE="gh_${GH_VERSION}_linux_arm64.tar.gz"
			BAT_SHA256="4a071fc6bcf3cd6eca70981b172cf0f0e25ba8caa286daddaf4303576172f9bd"
			JJ_SHA256="70e76772b37f5ef6bab8f896958b9bff9c9ace880b7219f7ca22a31887603dd9"
			TUICR_SHA256="acafb49843dfe86bb7327a5e3d086bc4b2a70ee2dbd6eab08ebd3a159247bb5a"
			;;
		Linux/x86_64)
			TRIPLE="x86_64-unknown-linux-musl"
			JQ_NAME="linux-amd64"
			CRIT_NAME="linux-amd64"
			FZF_NAME="linux_amd64"
			GH_ARCHIVE="gh_${GH_VERSION}_linux_amd64.tar.gz"
			BAT_SHA256="350b244087c555d316f82c3c2ee45e3273b4dac2530890be892452eb8aa3d22c"
			JJ_SHA256="8b9f6a597d9c06a6e12cc4462438ce0b19c8bf493344423f8d66a099601ffd2e"
			TUICR_SHA256="8171308b47244e8a072c13922bb62c57bf9ea46149d14f11278021e923da96ae"
			;;
		Darwin/arm64)
			TRIPLE="aarch64-apple-darwin"
			JQ_NAME="macos-arm64"
			CRIT_NAME="darwin-arm64"
			FZF_NAME="darwin_arm64"
			GH_ARCHIVE="gh_${GH_VERSION}_macOS_arm64.zip"
			BAT_SHA256="3bd50d70e1a2c52c57b4ffaaee3113595ec970604bf1b4e2e0992e3e1752c23b"
			JJ_SHA256="b07c08bb399066b4997322f368a2b55c0cac904e20027a2cd8ba0dbbcca65ede"
			TUICR_SHA256="2957303a5d2101c93be6cfbf408e3783271820dfa671da746eaa67f6900ce53f"
			;;
		*)
			echo "unsupported platform ${PLATFORM}" >&2
			exit 1
			;;
	esac

	local OUTDIR="${BINARIES_DIR}/${PLATFORM}"
	mkdir -p "${OUTDIR}"

	# NOTE: Using musl on Linux because those binaries are statically linked. This
	# prevents glibc issues.
	download_starship "${TRIPLE}" "${OUTDIR}"
	download_zellij "${TRIPLE}" "${OUTDIR}"
	download_bat "${TRIPLE}" "${OUTDIR}" "${BAT_SHA256}"
	download_jj "${TRIPLE}" "${OUTDIR}" "${JJ_SHA256}"
	download_jq "${JQ_NAME}" "${OUTDIR}"
	download_crit "${CRIT_NAME}" "${OUTDIR}"
	download_fzf "${FZF_NAME}" "${OUTDIR}"
	download_tuicr "${TRIPLE}" "${OUTDIR}" "${TUICR_SHA256}"
	download_atuin "${TRIPLE}" "${OUTDIR}"
	download_gh "${GH_ARCHIVE}" "${OUTDIR}"
}

# macOS reports arm64 where Linux reports aarch64. The directory layout follows `uname` on
# each so that .shellrc-common can build its PATH entry from it directly.
function host_platform() {
	local PLATFORM
	PLATFORM="$(uname -s)/$(uname -m)"
	case "${PLATFORM}" in
		Linux/aarch64|Linux/x86_64|Darwin/arm64)
			echo "${PLATFORM}"
			;;
		*)
			echo "unsupported platform ${PLATFORM}" >&2
			exit 1
			;;
	esac
}

function download_starship() {
	local PLATFORM="$1"
	local OUTDIR="$2"
	local TARBALL="starship-${PLATFORM}.tar.gz"
	curl -fL --output "${TARBALL}" "${STARSHIP_BASE_URL}/${TARBALL}"
	curl -fL --output "${TARBALL}.sha256" "${STARSHIP_BASE_URL}/${TARBALL}.sha256"
	verify "${TARBALL}" "$(cut -d' ' -f1 "${TARBALL}.sha256")"
	tar --directory "${OUTDIR}" -xf "${TARBALL}"
}

# Unlike starship, zellij publishes the digest of the *extracted* binary rather
# than of the tarball, so we extract into the platform directory first and then
# verify the resulting `zellij` binary. We use the `no-web` build, which omits
# the bundled web client.
function download_zellij() {
	local PLATFORM="$1"
	local OUTDIR="$2"
	local TARBALL="zellij-no-web-${PLATFORM}.tar.gz"
	local DIGEST="zellij-no-web-${PLATFORM}.sha256sum"
	curl -fL --output "${TARBALL}" "${ZELLIJ_BASE_URL}/${TARBALL}"
	curl -fL --output "${DIGEST}" "${ZELLIJ_BASE_URL}/${DIGEST}"
	tar --directory "${OUTDIR}" -xf "${TARBALL}"
	verify "${OUTDIR}/zellij" "$(cut -d' ' -f1 "${DIGEST}")"
}

# bat publishes no checksum assets at all; the digests passed in above are pinned
# from the sha256 digests in the GitHub release asset metadata. The tarball nests
# everything in a directory, so extract just the binary.
function download_bat() {
	local PLATFORM="$1"
	local OUTDIR="$2"
	local SHA256="$3"
	local NAME="bat-v${BAT_VERSION}-${PLATFORM}"
	curl -fL --output "${NAME}.tar.gz" "${BAT_BASE_URL}/${NAME}.tar.gz"
	verify "${NAME}.tar.gz" "${SHA256}"
	tar --directory "${OUTDIR}" --strip-components 1 -xf "${NAME}.tar.gz" "${NAME}/bat"
}

# jj publishes no checksum assets either, so its digests are pinned the same
# way as bat's. The tarball root also carries LICENSE/README, so extract just
# the binary.
function download_jj() {
	local PLATFORM="$1"
	local OUTDIR="$2"
	local SHA256="$3"
	local TARBALL="jj-v${JJ_VERSION}-${PLATFORM}.tar.gz"
	curl -fL --output "${TARBALL}" "${JJ_BASE_URL}/${TARBALL}"
	verify "${TARBALL}" "${SHA256}"
	tar --directory "${OUTDIR}" -xf "${TARBALL}" ./jj
}

# jq publishes raw binaries instead of tarballs, plus a single sha256sum.txt
# covering all of them.
function download_jq() {
	local PLATFORM="$1"
	local OUTDIR="$2"
	local BINARY="jq-${PLATFORM}"
	curl -fL --output jq-sha256sum.txt "${JQ_BASE_URL}/sha256sum.txt"
	curl -fL --output "${BINARY}" "${JQ_BASE_URL}/${BINARY}"
	verify "${BINARY}" "$(grep " ${BINARY}\$" jq-sha256sum.txt | cut -d' ' -f1)"
	install -m 755 "${BINARY}" "${OUTDIR}/jq"
}

# crit publishes raw binaries plus a checksums.txt file. The binary names
# use darwin/linux and amd64/arm64 rather than the platform triplets used by
# other tools.
function download_crit() {
	local PLATFORM="$1"
	local OUTDIR="$2"
	local BINARY="crit-${PLATFORM}"
	curl -fL --output checksums.txt "${CRIT_BASE_URL}/checksums.txt"
	curl -fL --output "${BINARY}" "${CRIT_BASE_URL}/${BINARY}"
	verify "${BINARY}" "$(grep " ${BINARY}\$" checksums.txt | cut -d' ' -f1)"
	install -m 755 "${BINARY}" "${OUTDIR}/crit"
}

# fzf publishes a checksums file covering all platforms, like crit. The tarball
# contains only the binary at its root.
function download_fzf() {
	local PLATFORM="$1"
	local OUTDIR="$2"
	local TARBALL="fzf-${FZF_VERSION}-${PLATFORM}.tar.gz"
	curl -fL --output fzf-checksums.txt "${FZF_BASE_URL}/fzf_${FZF_VERSION}_checksums.txt"
	curl -fL --output "${TARBALL}" "${FZF_BASE_URL}/${TARBALL}"
	verify "${TARBALL}" "$(grep " ${TARBALL}\$" fzf-checksums.txt | cut -d' ' -f1)"
	tar --directory "${OUTDIR}" -xf "${TARBALL}" fzf
}

# tuicr publishes no checksum assets, so its release asset metadata digests are
# pinned above. Each tarball contains only the binary at its root.
function download_tuicr() {
	local PLATFORM="$1"
	local OUTDIR="$2"
	local SHA256="$3"
	local TARBALL="tuicr-${TUICR_VERSION}-${PLATFORM}.tar.gz"
	curl -fL --output "${TARBALL}" "${TUICR_BASE_URL}/${TARBALL}"
	verify "${TARBALL}" "${SHA256}"
	tar --directory "${OUTDIR}" -xf "${TARBALL}" tuicr
}

# atuin publishes a .sha256 file per tarball, like starship. The tarball nests
# everything in a directory, so extract just the binary.
function download_atuin() {
	local PLATFORM="$1"
	local OUTDIR="$2"
	local NAME="atuin-${PLATFORM}"
	curl -fL --output "${NAME}.tar.gz" "${ATUIN_BASE_URL}/${NAME}.tar.gz"
	curl -fL --output "${NAME}.tar.gz.sha256" "${ATUIN_BASE_URL}/${NAME}.tar.gz.sha256"
	verify "${NAME}.tar.gz" "$(cut -d' ' -f1 "${NAME}.tar.gz.sha256")"
	tar --directory "${OUTDIR}" --strip-components 1 -xf "${NAME}.tar.gz" "${NAME}/atuin"
}

# gh publishes a checksums file covering all platforms, like fzf and crit. Linux ships
# a tarball and macOS a zip, and both nest the binary in a directory named after the
# archive, so the binary is extracted from there.
function download_gh() {
	local ARCHIVE="$1"
	local OUTDIR="$2"
	curl -fL --output gh-checksums.txt "${GH_BASE_URL}/gh_${GH_VERSION}_checksums.txt"
	curl -fL --output "${ARCHIVE}" "${GH_BASE_URL}/${ARCHIVE}"
	verify "${ARCHIVE}" "$(grep " ${ARCHIVE}\$" gh-checksums.txt | cut -d' ' -f1)"
	case "${ARCHIVE}" in
		*.zip)
			unzip -p "${ARCHIVE}" "${ARCHIVE%.zip}/bin/gh" > "${OUTDIR}/gh"
			;;
		*)
			tar --directory "${OUTDIR}" --strip-components 2 -xf "${ARCHIVE}" "${ARCHIVE%.tar.gz}/bin/gh"
			;;
	esac
	chmod 755 "${OUTDIR}/gh"
}

# Verify a downloaded file against its expected sha256 digest before we trust
# it. Uses sha256sum on Linux and shasum on macOS.
function verify() {
	local FILE="$1"
	local expected="$2"
	local actual
	if command -v sha256sum > /dev/null; then
		actual="$(sha256sum "${FILE}" | cut -d' ' -f1)"
	else
		actual="$(shasum -a 256 "${FILE}" | cut -d' ' -f1)"
	fi
	if [[ "${expected}" != "${actual}" ]]; then
		echo "checksum mismatch for ${FILE}: expected ${expected}, got ${actual}" >&2
		exit 1
	fi
}

BINARIES_DIR="$(cd "$(dirname "$0")" && pwd)"

if [[ "${1:-}" == "--all" ]]; then
	PLATFORMS=(Linux/aarch64 Linux/x86_64 Darwin/arm64)
else
	PLATFORMS=("$(host_platform)")
fi

# Downloads and unpacked intermediates land in a scratch directory so that a failed or
# interrupted run leaves nothing behind in the repo.
SCRATCH="$(mktemp -d)"
trap 'rm -rf "${SCRATCH}"' EXIT
cd "${SCRATCH}"

for PLATFORM in "${PLATFORMS[@]}"; do
	download_platform "${PLATFORM}"
done
