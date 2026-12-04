# agent/main

迁移真源为 [Alembic revisions](../../migrations/versions/)，本次从 `0001` 升至 `0002_usage`。准备备份，先升级 Web 及其授权端点，再升级 Agent。应用启动与导出契约不迁移数据库。共享部署给运行账号授予 demo 表读取和 usage_record 的 SELECT、INSERT、UPDATE，DDL 与受管迁移连接只交给所有者。

```sh
pnpm db:sql -F agent
pnpm db:sql:check -F agent
pnpm db:apply-sql -F agent -- --from empty
# 旧库升级时改用 --from 0001
```

生成与校验不连接数据库。受管应用需要 `AGENT_MIGRATION_DATABASE_URL`（libpq 格式）。部署者先核实目标是 Agent 的专用库，再给数据库设置注释 `compass:agent/main`，不得给未知数据库补标。工具核对标记、public 表清单和版本，在 advisory lock 和同一事务内执行交付 SQL；到达目标后重跑不重复写入。不修改 0001 历史。

恢复时停止流量，使用升级前的 pg_dump 备份恢复至新供应的空库，检查版本、数据、运行授权，确认后再切换连接。原数据库保留。安装 PostgreSQL 17 的 pg_dump/pg_restore 并配置专用回环集群管理连接 `AGENT_TEST_ADMIN_URL`，从根运行：

```sh
uv run --locked python apps/agent/tests/verify_postgres.py
```

测试创建唯一命名的数据库并保留现场；不操作已有库。
