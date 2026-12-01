# History Adaptive Dossier Specification

## ADDED Requirements

### Requirement: Scoped Data-Page Ultrawide Expansion and Content-Driven Bento Dossier
交易历史（`#history`）SHALL 在超宽屏下仅放大数据工作台宽度而不破坏复盘日志阅读行宽，并根据该笔交易的实际腿数、笔记与截图数量自适应切换展开详情版式。

#### Scenario: 超宽屏重度多腿多图单零嵌套横滚且满幅对齐
- **WHEN** 视口宽度为 `2560px` 或 `3440px` 且用户在 `#history` 展开一笔含 `>2` 条成交腿、复盘心得与截图的交易
- **THEN** `.dz` MUST 撑满表格可视宽度无右侧歪斜留白，下半区成交表横跨双栏不产生内层横向滚动条，下方并排展示「交易心得 ｜ 经验总结」双卡，右侧平铺截图胶片；同时 `#journal` 页面仍保持舒适阅读宽度上限

#### Scenario: 普通 2 腿单与三无裸单自动收敛不留空灰框
- **WHEN** 用户展开一笔仅有 1 买 1 卖共 2 条腿或无笔记、0 张截图的裸交易记录
- **THEN** 2 腿开平摘要收进上排价格标尺卡底部而不重复渲染空旷大表；0 截图时不渲染大块空灰框；三无裸单下半区收敛为紧凑的一键补全引导条（提供「内联快编」与「AI 起草本笔」入口）
