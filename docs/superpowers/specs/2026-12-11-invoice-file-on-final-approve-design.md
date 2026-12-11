# 开票终审上传开票文件

日期：2026-12-11  
状态：已确认设计，待实现

## 背景

开票申请审批通过后，验收期次会变成「已开票」，但财务实际开出的发票文件没有归档入口。业务要求：最终把整单变成「已通过」的人（通常是财务；管理员代审通过时同样）必须先上传开票文件，审批记录与验收与回款列表都能预览。

## 已确认的行为

1. 仅当本次「通过」会使开票审批变为「已通过」时，才强制上传；中间节点通过不要求。
2. 管理员代审且该次通过会变成「已通过」时，同样必须先上传。
3. 「拒绝」不需要上传，直接填意见拒绝。
4. 允许多个文件（PDF / 图片等，沿用 `OssUpload` `fileType: 'invoice'`），至少一个才能通过。
5. 文件先写在审批单 `fields.invoice_files`，通过后再同步到对应验收期次 `ProjectAcceptance.invoice_file`。
6. 项目详情开票申请记录、审批详情、验收与回款列表均可预览 / 下载。
7. 验收与回款表在「发票」状态旁展示文件名链接；多个文件时列文件名或「查看开票文件」小弹层。

## 数据

不新增 Prisma 字段。`ProjectAcceptance.invoice_file` 已存在（与供应商 `invoice_file` 同形：OSS 文件 JSON 字符串）。

| 位置 | 字段 | 形态 |
|------|------|------|
| `Approval.fields`（JSON） | `invoice_files` | `[{ url, name, size }, …]` |
| `ProjectAcceptance.invoice_file` | 同左 | 同上 JSON 字符串；未开票或未传为 null |

发起开票申请时不必带 `invoice_files`。终审上传后：先把 `invoice_files` 合并进审批单 `fields` 再调通过逻辑；通过成功时把同一份数组 `JSON.stringify` 写入期次 `invoice_file`。

解析复用供应商侧已有的 `parseSupplierFiles`（或抽成共用小函数），避免两套解析。

## 审批详情 UI

改 `ApprovalDetailPanel`（及调用 `onApprove` 的页面：审批管理、项目详情等）：

- 当 `canApprove` 且单据为开票申请（`type === 'invoice'` 或 `type_label === '开票申请'`），且**预判本次通过后状态为已通过**（当前待审步是最后一个有效审批步，或无步骤单直接通过）时：
  - 展示 `OssUpload`（`multiple`，`fileType: 'invoice'`）。
  - 本地未满 1 个文件时，「通过」按钮禁用，并提示「请先上传开票文件」。
  - 「拒绝」不受影响。
- 中间节点审批：不展示必传上传区（可选只读展示已有 `fields.invoice_files`，若有）。
- 任意状态：若 `fields.invoice_files` 已有内容，只读列出可点预览 / 下载。

`onApprove(id, true)` 需改为能带上文件列表（或面板内先 `Approval.update` 写 fields 再调现有通过）。推荐：**先更新 fields，再调 `applyApprovalDecision`**，避免改决策函数签名过多。

预判「会变成已通过」的逻辑与 `applyApprovalDecision` 一致：解析 steps，当前 pending 非拒绝通过后，若所有有效步骤均 done+passed，则为终审。

## 决策与同步

`applyApprovalDecision` 在现有开票通过分支（`action === true && newStatus === '已通过'`）中：

1. 解析 `fields.invoice_files`（及可选入参覆盖）。
2. 若为空数组 / 缺失：**抛错，不更新为已通过**（若已先写了 steps/status，实现时须保证校验在写库之前，或事务式：先校验再 update）。推荐顺序：先算 `newStatus` → 若开票且将已通过则校验文件 → 再 `Approval.update` → 再同步期次。
3. 有 `acceptance_id` 时，更新期次：`invoice_status`、`invoice_amount`、`invoice_date`（保持现逻辑），并增加 `invoice_file: JSON.stringify(files)`。

同步失败打日志；审批已通过时尽量重试写期次，避免「已通过但无附件」不一致。前端在 catch 时 toast 明确错误（如「请先上传开票文件」）。

## 验收与回款列表

`AcceptanceSection` 表格「发票」列：

- `uiStatus === '已开票'` 且解析出 `invoice_file` 非空：状态徽标旁显示文件名链接（单文件直接开；多文件弹出小层列文件，点击预览）。
- 预览方式对齐供应商发票：图片新开或内嵌，PDF / 其它用 `url` 新窗口打开。
- 行点击仍打开登记弹窗；点文件链接 `stopPropagation`，避免误开编辑。

项目详情「开票申请」时间线 / 记录：从关联审批 `fields.invoice_files` 展示（已通过后与期次文件一致）。

## 边界

| 场景 | 行为 |
|------|------|
| 中间人通过 | 不校验文件 |
| 终审拒绝 | 不校验文件 |
| 终审通过无文件 | 前后端均拦截 |
| 无 steps 的开票单直接通过 | 视为终审，要文件 |
| 已通过后再看 | 只读展示，本需求不提供改附入口 |
| 旧已开票期次无 `invoice_file` | 列表不显示链接，不报错 |
| 非开票类型审批 | 行为不变 |

## 测试

- 纯函数 / 小测：解析 `invoice_files`；「是否终审通过」预判（多步最后一步、中间步、无 steps）。
- `applyApprovalDecision`：开票终审无文件抛错；有文件则 Approval 与 Acceptance 都带上文件；拒绝不校验；中间通过不校验。
- 手工：财务终审上传后通过 → 列表可预览；管理员在最后一步代审同样；拒绝无需上传；中间节点通过按钮可用且无上传闸门。

## 范围外

- 不改开票流程节点配置、不新增审批类型。
- 不在登记弹窗里直接上传开票文件绕过审批。
- 不做已通过后的附件覆盖 / 补传（若以后要补，另开需求）。
- 不改超期回款、期次算法等已有逻辑。
