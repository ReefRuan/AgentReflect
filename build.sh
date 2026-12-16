#!/bin/sh
set -eu
cd "$(dirname "$0")/source"
unset CARGO_TARGET_DIR
for crate in collector master registry; do
    cargo build --locked --release --manifest-path "backend/$crate/Cargo.toml"
done
