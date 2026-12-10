# 合同日滚动验收期次与开票审批 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 验收期次从项目开始日按结算周期往后推，开票必须走现有开票审批，超期未回款出现在首页待办。

**Architecture:** 期次切分、超期判断、开票申请校验是纯函数。登记弹窗同一次保存里写验收和回款，并在勾选申请开票时创建 `invoice` 审批。审批全部通过后回写该期为已开票。首页待办打开时实时计算，不写通知表。

**Tech Stack:** React 18、TanStack Query、Prisma、node:test。

## Global Constraints

- 年付 +12 个月，半年付 +6，季付 +3，月付 +1；本期结束于下一期起点的前一天。
- 2026-08-20 至 2027-08-19 的年付只有一期。最后不满一期截到项目结束日。
- 目标日不存在时落到该月最后一天。
- 期次名称是「第N期」，结束后支付是「全周期」。
- 金额按期数平均分到分，余数在最后一期。
- 已有期次不自动重算；已有已验收时禁止重新生成。
- 不能直接把期次改成已开票。申请开票与验收保存在同一次提交；未验收、无验收金额、无发票类型、或已有进行中的开票审批时，整次保存失败。
- 审批通过后才写已开票。拒绝保持未开票。
- 超期条件：预计回款日已填、已验收、已开票、回款金额未填或为 0、今天晚于预计回款日。文案「项目超过回款日期，未收到回款！」。
- 管理员看全部超期期次，其他人只看 `manager` 为自己的项目。每一期一条。
- 两个 `schema.prisma` 保持一致。不新增审批类型。

---

### Task 1: 期次算法与超期、开票校验

**Files:**
- Modify: `src/lib/acceptancePeriods.js`
- Test: `src/lib/acceptancePeriods.test.js`

**Interfaces:**
- Produces: `buildAcceptancePeriods({ startDate, endDate, paymentMethod, contractAmount })`
- Produces: `isCollectionOverdue(row, today) -> boolean`
- Produces: `listOverdueCollections(projects, acceptances, { today, userName, isAdmin })`
- Produces: `validateAcceptanceInvoiceRequest({ status, acceptedAmount, requestInvoice, invoiceType, invoiceAmount, pendingApproval }) -> { ok, error? }`
- Produces: `invoiceUiStatus(row, approval) -> '已开票' | '审批中' | '未开票'`

- [x] 先改测试并确认失败，再改纯函数直到 `node --test src/lib/acceptancePeriods.test.js` 通过。

### Task 2: 期次表字段

**Files:**
- Modify: `prisma/schema.prisma`
- Modify: `server/prisma/schema.prisma`

- [x] `ProjectAcceptance` 增加 `expected_received_date String?`、`invoice_approval_id String?`。
- [x] 在 `server` 目录执行 `npx prisma db push`。

### Task 3: 登记弹窗同一次保存并申请开票

**Files:**
- Modify: `src/components/project/AcceptanceSection.jsx`
- Modify: `src/pages/ProjectDetail.jsx`

- [x] 预计回款日、申请开票（普票/专票、开票金额）与验收回款同一次保存。
- [x] 用 `createApprovalWithSteps` 创建 `type=invoice` 的开票单，字段含 `acceptance_id` 与期次名称。
- [x] 表格显示开票审批中、预计回款日和超期文案。

### Task 4: 审批通过后回写已开票

**Files:**
- Modify: `src/lib/applyApprovalDecision.js`
- Modify: `src/pages/ApprovalManagement.jsx`
- Modify: `src/pages/ProjectDetail.jsx`

- [x] 开票单变为已通过且字段有 `acceptance_id` 时，回写已开票、开票金额、开票日期。找不到期次不阻断审批。
- [x] 审批后刷新验收期次查询。

### Task 5: 开票申请记录与首页待办

**Files:**
- Modify: `src/pages/ProjectDetail.jsx`
- Modify: `src/components/dashboard/MyNotificationsWidget.jsx`

- [x] 开票申请记录展开审批进度，点击打开审批详情。
- [x] 首页「待我处理」前置实时超期项，点击进入项目。

### Task 6: 验证

- [x] `node --test` 全部通过。
- [x] 浏览器核对年付期次、申请开票、审批回写、超期提示。
