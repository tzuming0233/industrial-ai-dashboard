#!/usr/bin/env bash
# 배포 파일 만들기 — 내 PC(저장소 루트)에서 실행. Windows는 Git Bash에서.
#   bash deploy/package.sh frontend   # 화면만 바뀌었을 때
#   bash deploy/package.sh backend    # 서버 코드(backend/, ai_agent.py)만 바뀌었을 때
#   bash deploy/package.sh all        # 둘 다
# 결과: deploy/out/frontend-dist.tar.gz, deploy/out/backend-code.tar.gz (git에 올라가지 않음)
set -euo pipefail
cd "$(dirname "$0")/.."
TARGET=${1:-all}
OUT=deploy/out
mkdir -p "$OUT"
rm -f "$OUT"/*.tar.gz

if [ "$TARGET" = frontend ] || [ "$TARGET" = all ]; then
  echo "== 화면 빌드 (frontend/.env.production의 운영 API 주소 사용)"
  (cd frontend && npm run build)
  tar czf "$OUT/frontend-dist.tar.gz" -C frontend/dist .
  echo "  화면 빌드: $(grep -o 'assets/index-[A-Za-z0-9_-]*\.js' frontend/dist/index.html)"
fi

if [ "$TARGET" = backend ] || [ "$TARGET" = all ]; then
  echo "== 서버 코드 묶기"
  python -c "import ast,pathlib; [ast.parse(p.read_text(encoding='utf-8')) for p in [pathlib.Path('ai_agent.py'), *pathlib.Path('backend/app').glob('*.py')]]"
  tar czf "$OUT/backend-code.tar.gz" --exclude=__pycache__ --exclude=backend/tests ai_agent.py backend
fi

echo "== 완료:"
ls -l "$OUT"
