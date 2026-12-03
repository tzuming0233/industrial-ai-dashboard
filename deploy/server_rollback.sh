#!/usr/bin/env bash
# 운영 서버에서 실행 — server_deploy.sh가 만든 백업으로 되돌린다(DB는 건드리지 않음).
#   bash ~/server_rollback.sh ~/backups/20261203-153000 frontend|backend|all
# 백업 목록: ls ~/backups
set -euo pipefail
BACKUP=${1:-}; TARGET=${2:-}
API=~/api
if [ ! -d "$BACKUP" ]; then echo "백업 폴더가 없습니다: '$BACKUP'  (ls ~/backups 로 확인)"; exit 1; fi
case "$TARGET" in frontend|backend|all) ;; *) echo "사용법: bash ~/server_rollback.sh <백업폴더> frontend|backend|all"; exit 1 ;; esac

if [ "$TARGET" = backend ] || [ "$TARGET" = all ]; then
  rm -rf "$API/backend"
  tar xzf "$BACKUP/backend-before.tar.gz" -C "$API"
  sudo systemctl restart kpc-api
  echo "서버 코드 복원 완료 — kpc-api: $(systemctl is-active kpc-api)"
fi
if [ "$TARGET" = frontend ] || [ "$TARGET" = all ]; then
  rm -rf ~/dist-restore && mkdir -p ~/dist-restore
  tar xzf "$BACKUP/frontend-dist-before.tar.gz" -C ~/dist-restore
  rsync -a --delete ~/dist-restore/ "$API/frontend/dist/"
  echo "화면 복원 완료 — $(grep -o 'assets/index-[A-Za-z0-9_-]*\.js' "$API/frontend/dist/index.html")"
fi
