#!/bin/bash
# HarnessRoom hub-side install (run on the POSIX hub as the data-root owner).
#   bash remote_install.sh <tarball>      # extract into ~/harnessroom, link into ~/bin, fix PATH
set -euo pipefail
TGZ="${1:-$HOME/harnessroom_deploy.tgz}"
mkdir -p "$HOME/bin" "$HOME/.harnessroom" "$HOME/harnessroom"
tar -xzf "$TGZ" -C "$HOME/harnessroom" --strip-components=1
rm -f "$TGZ"
chmod +x "$HOME/harnessroom/bin/hroom" "$HOME/harnessroom/bin/hroom-seat"
ln -sfn "$HOME/harnessroom/bin/hroom" "$HOME/bin/hroom"
ln -sfn "$HOME/harnessroom/bin/hroom-seat" "$HOME/bin/hroom-seat"
ln -sfn "$HOME/harnessroom/bin/hroom-mcp.mjs" "$HOME/bin/hroom-mcp"
# Non-interactive ssh commands source ~/.bashrc on Debian/Ubuntu bash, but the stock file
# returns early for non-interactive shells; put the PATH line in front of that guard.
if ! grep -q 'HarnessRoom seat hub' "$HOME/.bashrc" 2>/dev/null; then
  cp "$HOME/.bashrc" "$HOME/.bashrc.bak-$(date +%Y%m%d)-harnessroom"
  python3 - "$HOME/.bashrc" <<'PY'
import sys, io
p = sys.argv[1]
s = open(p, encoding='utf-8').read()
marker = '# If not running interactively'
block = ('# HarnessRoom seat hub: hroom-seat must be on the non-interactive ssh PATH\n'
         'export PATH="$HOME/bin:$PATH"\n\n')
if marker in s:
    s = s.replace(marker, block + marker, 1)
else:
    s = block + s
open(p, 'w', encoding='utf-8').write(s)
PY
fi
echo "bashrc head:"; head -8 "$HOME/.bashrc"
echo "bin:"; ls -la "$HOME/bin"
echo "tree:"; ls "$HOME/harnessroom"
echo DEPLOY_OK
