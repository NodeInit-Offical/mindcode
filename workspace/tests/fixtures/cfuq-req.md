# CFUQ 客户反馈管理系统需求说明

CFUQ（Customer Feedback & Question）用于集中受理客户反馈、跟踪工单处理，并沉淀可复用的知识条目。

## 功能结构

### 反馈受理

#### 反馈登记

- 界面：反馈登记 /cfuq/feedback/new
- 支持匿名与登录客户提交反馈，自动记录来源渠道。

#### 反馈查询

- 界面：反馈列表 /cfuq/feedback
- 按状态、渠道、时间筛选反馈，支持导出当前结果。

### 工单处理

#### 工单分派

- 界面：工单看板 /cfuq/tickets
- 按负责组与优先级分派工单，超时自动升级。

#### 工单处理

- 界面：处理详情 /cfuq/tickets/:id
- 记录处理过程与回复内容，关闭前必须填写处理结论。

### 知识库

#### 知识检索

- 界面：知识库首页 /cfuq/kb
- 支持关键词与标签检索，显示命中条目与关联工单。

#### 知识维护

- 界面：知识编辑 /cfuq/kb/edit
- 编辑草稿、发布与下架知识条目，保留修订记录。

### 系统管理

#### 用户管理

- 界面：用户列表 /cfuq/users
- 维护客户与内部坐席账号，支持禁用与重置密码。

#### 角色权限

- 界面：角色配置 /cfuq/roles
- 配置角色可访问的功能与数据范围。

## 入口

- 反馈登记 → /cfuq/feedback/new（默认）
- 反馈列表 → /cfuq/feedback
- 工单看板 → /cfuq/tickets
- 知识库首页 → /cfuq/kb
- 用户列表 → /cfuq/users

## 库表

### 主库（MYSQL）

- 数据表：cfuq_feedback（反馈单）
- 关联模块：反馈受理/反馈登记
- 字段：id BIGINT 主键
- 字段：title VARCHAR(200)
- 字段：content TEXT
- 字段：status VARCHAR(40)
- 字段：channel VARCHAR(40)
- 字段：created_at DATETIME

- 数据表：cfuq_ticket（处理工单）
- 关联模块：工单处理/工单分派，工单处理/工单处理
- 字段：id BIGINT 主键
- 字段：feedback_id BIGINT
- 字段：assignee VARCHAR(80)
- 字段：priority VARCHAR(20)
- 字段：conclusion TEXT
- 字段：closed_at DATETIME

- 数据表：cfuq_knowledge（知识条目）
- 关联模块：知识库/知识检索，知识库/知识维护
- 字段：id BIGINT 主键
- 字段：title VARCHAR(200)
- 字段：body TEXT
- 字段：tags VARCHAR(200)
- 字段：published BOOLEAN

- 数据表：cfuq_user（账号）
- 关联模块：系统管理/用户管理
- 字段：id BIGINT 主键
- 字段：account VARCHAR(80)
- 字段：display_name VARCHAR(80)
- 字段：role_code VARCHAR(40)
- 字段：enabled BOOLEAN

### 报表库（POSTGRESQL）

- 数据表：cfuq_daily_stat（每日统计）
- 关联模块：系统管理/角色权限
- 字段：stat_date DATE 主键
- 字段：feedback_count INT
- 字段：ticket_count INT
- 字段：avg_close_hours NUMERIC(6,2)
