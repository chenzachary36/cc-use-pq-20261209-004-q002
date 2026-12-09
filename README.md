# 直播内容复核台

为人工复核节目转录提供队列、时间线、证据和处置历史。应用自带虚构节目及审核员，可从本机录入合成转录。处置结果是工作台内的记录。

## 运行

使用 Node.js 22.23.4、锁定的 Rollup 3.29.5 和 Playwright Core 1.56.0。已安装依赖的环境中可执行：

- `npm start` 打开本地工作台 `http://127.0.0.1:4173`。
- `npm test` 检查收录、案卷、正式凭证、重启及 HTTP 行为。
- `npm run build` 构建按需与整包。使用 `/?delivery=full` 查看整包。
- `npm run acceptance` 用 Chromium 录制同一复核办理的脚本传输、布局偏移和业务结果。默认使用镜像 Chromium 1194，也可用 `CHROMIUM_EXECUTABLE` 设置路径。

`REVIEW_ARCHIVE` 选择本地档案路径，默认 `.local/review.json`。每份档案由一个本地进程负责。切换审核员是合成演示的一部分。

## 联合复核

同一工作室的两场节目（如青屿工作室的 `garden` 屋顶花园讲解与 `lights` 灯具使用说明）可能提到同一种示范材料的共同说明。队列页右上角「联合复核」进入联合卷列表，「登记联合卷」会按工作室归并两场节目中同编号的片段，选择共同说明、每场关联的单场案卷（R 编号）与引用版本后登记为 `J1`。

- 联合卷的每条引用独立指向某一场节目、该场原案卷和一个不可改写的转录版本；卷内卡片可直接「定位原案卷」，单场正常结案仍使用 `POST /api/cases/Rn/decide` 原入口，联合办理不会改动两场各自的处置。
- 某一场后来更正说明（同片段收到更高版本）后，联合卷只把该条标记为「必须重核」并给出 pinned/current 版本；另一场引用仍为当前版本时继续显示「有效」，其已结案结论和已签发凭证不会被自动撤销。
- 签发新的机构级联合凭证前，台内逐条核对：只要还有引用停留在旧版本，`decide` 返回 409 `joint-stale-evidence`，`details.valid` 与 `details.stale` 列出每条涉及的场次、案卷和版本。工作人员对照新旧版本后，对每条待核引用执行 `recheck` 确认当前新版，全部有效后才能签发新凭证。
- 每份联合凭证保存当时每条引用的完整转录快照（含场次与原案卷编号）；之后任何修订都不影响旧凭证，可用 `GET /api/joints/Jn/export?rev=<票面版本>` 下载核对，缺省为最近一次签发。
- 联合复核界面在 `split` 交付中是独立懒加载块（`joint-view-*.js`），不进入普通案卷时间线路径。冷启动移动 Chromium 打开不参加联合复核的普通案卷时，时间线可读前累计脚本约 16.7 KiB（解码）/ 17.6 KiB（传输），低于 20 KiB；`npm run acceptance:joint` 会录制完整联合办理链并复验该预算。

## 办理

在队列中打开案卷并在时间线选中已有版本。处置前若当前证据片段已修订，须查看新版、再次保存证据。时间线可按秒定位，查看已收到的不同版本或所选版本附近的当前上下文。当前案卷由一人办理，另一人可从相同票面接手；已结案可由当前负责人重新复核。每次正式处置的证据快照可单独下载。收录可处理具有相同标识的新版本，重复的完全相同版本会保留首份，旧版晚到会被忽略。重复提交同一操作编号可得到原回执。

## 接口

`GET /api/cases` 支持 `phase`、`program`、`owner` 筛选。打开案卷后，`GET /api/cases/R1` 返回票面和当前证据。`GET /api/cases/R1/export?rev=3` 针对指定正式处置版本下载，未给版本时为最近的一次处置。

新建案卷使用 `POST /api/cases`，提交 `actor`、`request`、`program`、`topic`、`priority`、`note`。在案卷路径下使用 `annotate`、`claim`、`decide`、`reopen` 办理。这些请求均带 `actor`、`request` 和 `base`，其中 `annotate` 带 `choice` 片段编号和版本的数组，其他带 `note`，处置带 `outcome`。

`/api/programs/garden/captions` 可读取当前片段，支持 `from`（毫秒）、`limit` 和前页给出的 `after`。向同入口提交 `request` 和 `items` 接收片段，条目包含 `id`、`rev`、`start`、`end` 和 `text`。在入口后加片段编号可读取旧版，继续附加 `compare?left=1&right=2` 或 `context?rev=1` 可核对修订或相邻当前片段。

联合卷接口与案卷同构：`GET /api/joints` 支持 `group`、`program`、`owner` 筛选，`GET /api/joints/candidates` 返回同一工作室下至少两场共有的片段候选。`POST /api/joints` 提交 `actor`、`request`、`note` 和 `links`（每项 `{ case, id, rev }`），也可用 `cases: [R1, R2]` 从各场最近正式处置的证据推导引用。`GET /api/joints/J1` 返回票面与每条引用的有效/待重核投影；`POST /api/joints/J1/recheck` 提交 `base`、`key`（`节目/片段`）或 `program`+`id`、`rev`；`POST /api/joints/J1/decide` 提交 `base`、`outcome`、`note` 签发联合凭证；`POST /api/joints/J1/claim` 用于交接。`GET /api/joints/J1/export?rev=N` 下载指定票面版本的联合凭证，未给版本时为最近一次签发。所有写请求同样带 `actor`、`request` 和 `base`，重复操作编号返回原回执。
