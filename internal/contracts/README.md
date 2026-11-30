# P0 接入约定

- Go DTO 见 `types_*.go`。修改契约后运行 `go generate ./internal/contracts`。不要手改 `frontend/src/contracts/types.ts`。`scripts/verify.sh` 会检查 Go 与 TypeScript 是否一致。
- 方法、路径与请求体见 `frontend/src/contracts/api.ts`。普通成功响应是直接 JSON。删除无返回值时用 `204`。附件和备份上传用 multipart 的 `file` 字段。附件读取返回图片；导出与备份下载返回 `application/zip`。
- 失败响应是 `{"error":{"code":"…","message":"…"}}`。P0 空列表返回 `[]`。未实现的写操作和下载返回 `501 NOT_IMPLEMENTED`，不会假装写成功。设置偏好已经真实读写 SQLite。
- 价格、金额、手数和 R 用十进制字符串。`null` 表示未记录或不可计算，不能替换为 `"0"`。百分比字段用 0–100 标尺，如 `"62.7"` 表示 62.7%；盈亏比和盈利因子是无单位比值。时间戳用 RFC3339，成交时间入库时转 UTC。`weekday` 从星期日 `0` 起算。
- `AnalyticsFilter.workbook_id` 省略时，合并参与统计且未归档的 `LIVE` 表。日期范围两端都包含。`last-r` 默认取 100 笔，`limit=0` 表示不限制。初始风险缺失时保留 `realized_r: null`，除非用户手填。
- `stock_activities.net_amount` 记录账户实际现金变化。入金为正，买入付款为负；拆股不产生现金变化。拆股比例用新股数除以旧股数。第 10 类股票流水暂定 `INTEREST`（现金利息），与出入金分别记录。

## 按工作包替换

- 后端保留各域 `routes.go` 的 `RegisterRoutes` 签名，在独占包替换处理函数。不需要修改 `internal/server`。SQL 列见 `internal/db/schema.sql`。`app_settings` 按键保存 JSON；规则用 `{enabled,threshold}`，界面偏好用对应 JSON 标量。
- 前端保留各 feature `index.tsx` 的命名导出即可接入现有导航。通过 `useAppShell()` 读取全局工作表、时段、单位和偏好。工作表写入成功后调用 `reloadWorkbooks()`。日历点击可以调用 `navigate('journal', {date, workbookId})`。
- 美元值用 `formatMoney`；隐私模式下不要把真值写入 DOM、辅助文本或图表提示。设置未加载时，页面壳不会挂载账本内容。`--positive`、`--negative`、`--surface` 等色值由全局双主题提供。
