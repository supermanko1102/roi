#!/usr/bin/env bash
# 資料庫只在每日更新時臨時開起來,平常以備份檔的形式放在 R2(私有的 houseland-backup)。
#   etl/db-snapshot.sh restore   把最新備份還原到臨時資料庫
#   etl/db-snapshot.sh save      備份回 R2:db/latest.dump 與 daily/日期.dump
#   etl/db-snapshot.sh import    搬家用:從 SOURCE_DATABASE_URL 整批複製過來,並逐表核對筆數
# 需要 PG_CONTAINER(臨時 Postgres 的容器),R2_TARGET 可設 --local 在本機測試。
set -euo pipefail

DB="${PG_DATABASE:-houseland}" DB_USER="${PG_USER:-roi}" BUCKET=houseland-backup TARGET="${R2_TARGET:---remote}"
# 複製舊資料庫用的工具版本要不低於對方的伺服器
CLIENT_IMAGE="${PG_CLIENT_IMAGE:-postgres:18}"
WORK=$(mktemp -d); trap 'rm -rf "$WORK"' EXIT

r2() { WRANGLER_HIDE_BANNER=true WRANGLER_SEND_METRICS=false pnpm exec wrangler r2 object "$@" "$TARGET"; }
sql() { docker exec -i "$PG_CONTAINER" psql -U "$DB_USER" -d "$DB" -v ON_ERROR_STOP=1 -qAt "$@"; }
tables() { sql -c "SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename NOT LIKE '%drizzle%' AND tablename <> 'tmp_coord_backup' ORDER BY 1"; }

case "${1:-}" in
restore)
  r2 get "$BUCKET/db/latest.dump" --file "$WORK/db.dump"
  docker cp -q "$WORK/db.dump" "$PG_CONTAINER:/tmp/db.dump"
  docker exec "$PG_CONTAINER" pg_restore -U "$DB_USER" -d "$DB" --clean --if-exists --no-owner --exit-on-error -j 4 /tmp/db.dump
  docker exec "$PG_CONTAINER" rm /tmp/db.dump
  sql -c ANALYZE  # 備份不含統計資訊,沒有它查詢會慢好幾倍
  echo "[db] 已還原:預售成交 $(sql -c 'SELECT count(*) FROM presale_deals') 筆"
  ;;
save)
  n=$(sql -c 'SELECT count(*) FROM presale_deals')
  # 空的或殘缺的資料庫不能蓋掉好的備份
  if [ "$n" -lt 10000 ]; then echo "[db] 預售成交只有 $n 筆,不備份" >&2; exit 1; fi
  docker exec "$PG_CONTAINER" pg_dump -U "$DB_USER" -d "$DB" -Fc -Z zstd:9 -f /tmp/db.dump
  docker cp -q "$PG_CONTAINER:/tmp/db.dump" "$WORK/db.dump"
  docker exec "$PG_CONTAINER" rm /tmp/db.dump
  r2 put "$BUCKET/daily/$(date -u +%F).dump" --file "$WORK/db.dump"
  r2 put "$BUCKET/db/latest.dump" --file "$WORK/db.dump"
  echo "[db] 已備份 $(du -h "$WORK/db.dump" | cut -f1),預售成交 $n 筆"
  ;;
import)
  : "${SOURCE_DATABASE_URL:?}"
  export SOURCE_DATABASE_URL
  source_psql() { docker run --rm -i ${SOURCE_DOCKER_ARGS:-} -e SOURCE_DATABASE_URL "$CLIENT_IMAGE" sh -c "$1"; }
  list=$(tables)
  {
    echo "TRUNCATE $(echo "$list" | sed 's/.*/"&"/' | paste -sd, -) CASCADE;"
    # 新版工具會寫出舊版伺服器不認得的設定,拿掉
    source_psql 'pg_dump "$SOURCE_DATABASE_URL" --data-only --schema=public --disable-triggers --no-owner --exclude-table=tmp_coord_backup --exclude-table="*drizzle*"' \
      | sed -E '/^SET transaction_timeout/d; /^\\(un)?restrict /d'
  } > "$WORK/data.sql"
  sql -1 -f - < "$WORK/data.sql" > /dev/null
  sql -c ANALYZE
  count=$(echo "$list" | sed "s/.*/SELECT '&', count(*) FROM \"&\"/" | sed '$!s/$/ UNION ALL/')
  echo "$count ORDER BY 1" | sql -f - > "$WORK/new.txt"
  echo "$count ORDER BY 1" | source_psql 'psql "$SOURCE_DATABASE_URL" -v ON_ERROR_STOP=1 -qAt -f -' > "$WORK/old.txt"
  if ! diff "$WORK/old.txt" "$WORK/new.txt"; then echo "[db] 搬過來的筆數和來源不同" >&2; exit 1; fi
  echo "[db] 已從舊資料庫複製,$(wc -l < "$WORK/new.txt" | tr -d ' ') 張表筆數一致:"; tr '\n' ' ' < "$WORK/new.txt"; echo
  ;;
*) echo "用法:$0 restore|save|import" >&2; exit 2 ;;
esac
