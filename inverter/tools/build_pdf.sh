#!/usr/bin/env bash
# Build out/sample_report.pdf = sample report (out/report.html) + appendix A (docs/design_guide.html, #pdf view).
set -euo pipefail
cd "$(dirname "$0")/.."
tmp=$(mktemp -d)
node tools/html_to_pdf.js out/report.html "$tmp/main.pdf"
node tools/html_to_pdf.js docs/design_guide.html "$tmp/appendix.pdf" '#pdf' 0.84
pdfunite "$tmp/main.pdf" "$tmp/appendix.pdf" out/sample_report.pdf
rm -rf "$tmp"
echo "wrote out/sample_report.pdf"
