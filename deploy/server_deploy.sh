#!/usr/bin/env bash
# 운영 서버에서 실행하는 배포 스크립트 — 업로드한 파일로 교체한다.
#   bash ~/server_deploy.sh frontend | backend | all
# 홈 폴더(~)에 deploy/package.sh로 만든 frontend-dist.tar.gz / backend-code.tar.gz를 먼저 올려 둔다.
# 순서: 백업(DB·서버 코드·화면) → 서버 코드 교체·점검·재시작(실패하면 자동 복원) → 화면 교체.
set -euo pipefail
TARGET=${1:-}
case "$TARGET" in frontend|backend|all) ;; *) echo "사용법: bash ~/server_deploy.sh frontend|backend|all"; exit 1 ;; esac

API=~/api
BACKUP=~/backups/$(date +%Y%m%d-%H%M%S)
mkdir -p "$BACKUP"

echo "== 1. 백업: $BACKUP"
# SQLite 온라인 백업 — 서비스가 돌고 있어도 일관된 사본을 만든다.
"$API/venv/bin/python" - "$API/db" "$BACKUP" <<'PY'
import pathlib, sqlite3, sys
src_dir, dst_dir = pathlib.Path(sys.argv[1]), pathlib.Path(sys.argv[2])
for src in sorted(src_dir.glob("*.db")):
    s, d = sqlite3.connect(src), sqlite3.connect(dst_dir / src.name)
    s.backup(d)
    d.close(); s.close()
    print("  DB:", src.name)
PY
tar czf "$BACKUP/backend-before.tar.gz" -C "$API" --exclude=__pycache__ ai_agent.py backend
tar czf "$BACKUP/frontend-dist-before.tar.gz" -C "$API/frontend/dist" .
echo "  화면(이전): $(grep -o 'assets/index-[A-Za-z0-9_-]*\.js' "$API/frontend/dist/index.html")"

restore_backend() {
  echo "!! 서버 코드를 배포 전으로 되돌립니다"
  rm -rf "$API/backend"
  tar xzf "$BACKUP/backend-before.tar.gz" -C "$API"
  sudo systemctl restart kpc-api
}

if [ "$TARGET" = backend ] || [ "$TARGET" = all ]; then
  test -f ~/backend-code.tar.gz
  echo "== 2. 서버 코드 교체"
  rm -rf "$API/backend"
  tar xzf ~/backend-code.tar.gz -C "$API"
  "$API/venv/bin/pip" install -q -r "$API/backend/requirements.txt"
  if ! (cd "$API" && venv/bin/python -c "import backend.app.main"); then
    restore_backend; exit 1
  fi
  sudo systemctl restart kpc-api
  code=000
  for _ in $(seq 1 15); do
    sleep 2
    code=$(curl -s -o /dev/null -w '%{http_code}' http://127.0.0.1:8800/api/schedule/alerts || true)
    [ "$code" = "401" ] && break
  done
  # 로그인 없이 부르면 401이 정상(서버가 떴고 새 코드가 있음).
  if [ "$code" != "401" ]; then
    echo "!! API 응답이 예상과 다릅니다: $code"
    sudo journalctl -u kpc-api -n 30 --no-pager || true
    restore_backend; exit 1
  fi
  echo "  kpc-api: $(systemctl is-active kpc-api) (응답 $code = 정상)"
fi

if [ "$TARGET" = frontend ] || [ "$TARGET" = all ]; then
  test -f ~/frontend-dist.tar.gz
  echo "== 3. 화면 교체"
  rm -rf ~/dist-new && mkdir -p ~/dist-new
  tar xzf ~/frontend-dist.tar.gz -C ~/dist-new
  test -f ~/dist-new/index.html
  rsync -a --delete ~/dist-new/ "$API/frontend/dist/"
  echo "  화면(새): $(grep -o 'assets/index-[A-Za-z0-9_-]*\.js' "$API/frontend/dist/index.html")"
fi

echo "== 완료. 백업 위치: $BACKUP"
