# AI-Anything-App Runtime（AAA Runtime）设计方案

## 一、项目定位

### 1.1 项目背景

随着 AI Agent 能力不断增强，大量个人软件实际上都属于同一种软件类型：

> **结构化数据 + CRUD + AI**

例如：

- 图书管理
    
- 收藏管理
    
- 小说人物管理
    
- 世界观管理
    
- 游戏角色管理
    
- 旅行记录
    
- 食谱管理
    
- 客户管理
    
- 资产管理
    
- TODO
    
- 知识库
    
- Prompt 管理
    

这些应用之间真正不同的，仅仅是**数据结构（Schema）**。

因此，没有必要为每一个业务重新开发一套 Electron + Vue3 应用，而应该构建一个统一的 Runtime，由 Agent 根据用户需求动态创建新的应用。

整个 Runtime 被称为：

> **AI-Anything-App Runtime（AAA Runtime）**

AAA Runtime 并不是一个低代码平台，而是一个**AI 原生应用运行时（AI Native Runtime）**。

---

# 二、设计目标

AAA Runtime 的目标包括：

- AI 自动生成应用
    
- 极轻量级
    
- 无代码生成
    
- 本地数据存储
    
- AI 与人工共同操作
    
- Runtime 长期可扩展
    
- Widget 可持续扩充
    
- Storage 可自由替换
    

最终达到：

> **Agent 创建配置，而 Runtime 负责运行。**

---

# 三、总体架构

```
                User

                  │

                  ▼

            AI Agent

                  │
        Intent Parser
                  │

                  ▼

         Application Generator

                  │

     ┌────────────┴────────────┐

 Schema      Layout      Capability

     └────────────┬────────────┘

                  ▼

        AAA Runtime Engine

      ┌────────────────────┐
      │ Schema Engine       │
      │ Widget Engine       │
      │ Query Engine        │
      │ Action Engine       │
      │ Storage Engine      │
      │ AI Engine           │
      └────────────────────┘

                  │

                  ▼

       JSON / CSV / SQLite
```

AAA Runtime 永远只有一份。

所有业务应用仅由配置组成。

---

# 四、核心思想

Runtime 不负责业务。

业务全部来自：

```
Schema
+
Layout
+
Capability
```

例如：

```
Book Manager
Movie Manager
Recipe Manager
NPC Manager
Inventory Manager
```

实际上运行的是同一个 Runtime。

---

# 五、应用组成

一个 AI Application 仅由几个配置文件组成。

```
Book/

    manifest.json

    schema.json

    layout.json

    capability.json

    data.json
```

---

## manifest.json

描述整个应用。

例如：

```json
{
    "id":"book",
    "name":"Book Manager",
    "icon":"book",
    "version":"1.0",
    "entry":"layout.json"
}
```

Runtime 启动时扫描 Manifest 自动注册应用。

---

## schema.json

定义数据结构。

例如：

```json
{
    "name":"Book",

    "fields":[

        {
            "id":"title",
            "type":"string",
            "label":"书名"
        },

        {
            "id":"author",
            "type":"string"
        },

        {
            "id":"publisher",
            "type":"string"
        },

        {
            "id":"status",
            "type":"enum",
            "options":[
                "未开始",
                "阅读中",
                "已完成"
            ]
        },

        {
            "id":"cover",
            "type":"image"
        },

        {
            "id":"currentPage",
            "type":"number"
        }
    ]
}
```

Schema 描述业务，而不是数据库。

---

## layout.json

定义 UI。

例如：

```json
{
    "views":[

        {
            "name":"列表",

            "widgets":[

                "SearchBar",

                "Table",

                "Pagination"
            ]
        },

        {
            "name":"详情",

            "widgets":[

                "Form",

                "Image",

                "Toolbar"
            ]
        }
    ]
}
```

Layout 只描述页面，不包含业务逻辑。

---

## capability.json

定义功能能力。

例如：

```json
{
    "capabilities":[

        "crud",

        "search",

        "statistics",

        "import_csv",

        "export_csv",

        "ai_summary"
    ]
}
```

Runtime 自动加载对应能力。

---

## data.json

真正的数据。

例如：

```json
[
    {

        "title":"三体",

        "author":"刘慈欣",

        "status":"阅读中",

        "currentPage":256
    }
]
```

---

# 六、Runtime 组成

## 1）Schema Engine

负责：

- 加载 Schema
    
- 校验数据
    
- 类型转换
    
- 默认值
    
- 数据约束
    

---

## 2）Widget Engine

负责：

根据 Schema 自动选择 Widget。

例如：

```
string

↓

TextInput
```

```
number

↓

NumberInput
```

```
enum

↓

Select
```

```
boolean

↓

Switch
```

```
date

↓

DatePicker
```

```
image

↓

ImageViewer
```

```
list

↓

Table
```

整个 UI 全部来自 Widget。

不生成 Vue 页面。

---

## 3）Storage Engine

负责：

统一数据存储接口。

```
create()

update()

delete()

query()

count()
```

Storage 可以替换：

```
JSON

↓

SQLite

↓

DuckDB
```

Runtime 无需修改。

---

## 4）Action Engine

Agent 永远不直接修改文件。

统一调用：

```
Book.create()

Book.update()

Book.delete()

Book.query()
```

Action Engine 再调用 Storage。

这样以后任何存储方式都不会影响 Agent。

---

## 5）Query Engine

负责：

- 条件查询
    
- 排序
    
- 分页
    
- 聚合
    
- 全文搜索
    

例如：

```
阅读中的图书

作者=刘慈欣

出版社=机械工业出版社

最近30天新增
```

---

## 6）AI Engine

提供统一 AI 能力。

例如：

```
总结

推荐

问答

OCR

自动分类

批量修改

自动标签

自动填写
```

AI Engine 不关心业务。

只读取 Schema。

---

# 七、Widget 系统

Widget 全部预置。

例如：

```
Text

Number

Textarea

Markdown

Code

Switch

Checkbox

Radio

Select

MultiSelect

Date

Time

Image

File

Tag

Table

Gallery

Kanban

Timeline

Calendar

Chart
```

Runtime 根据 Layout 自动组合。

永远不生成 Vue 文件。

---

# 八、View 系统

同一份数据可以拥有多个 View。

例如：

Book

```
Table View

Gallery View

Reading View

Statistics View

Timeline View
```

View 本质就是：

```
Widget Layout
```

Agent 可以自动新增 View。

---

# 九、Agent 工作流程

用户：

> 创建一个图书管理应用。

Agent：

第一步

分析需求。

得到：

```
Book

Title

Author

Publisher

Status

Cover

CurrentPage
```

第二步

生成：

```
manifest

schema

layout

capability
```

第三步

注册：

```
Application Registry
```

第四步

Runtime 自动发现。

第五步

立即可使用。

整个过程中：

**不会生成任何 Vue 页面。**

---

# 十、应用注册中心

Runtime 启动：

```
Scan Apps/

↓

Read Manifest

↓

Register

↓

Sidebar

↓

Open Runtime
```

因此新增应用：

只需要复制一个目录。

无需重新编译。

---

# 十一、数据存储策略

推荐：

小型数据：

```
schema.json

data.json
```

中型数据：

```
SQLite
```


```

Storage Engine 屏蔽所有差异。

---

# 十二、为什么不推荐 CSV

CSV 存在天然限制：

- 无类型系统
    
- 不支持对象
    
- 不支持数组
    
- 不支持附件
    
- 不支持图片
    
- 不支持复杂字段
    
- 不利于未来升级
    

JSON 更适合作为 Runtime 的默认存储格式。

---

# 十三、技术栈建议

## 桌面端

- Electron
    
- Vue3
    
- Pinia
    
- Vite
    

---

## Runtime

- TypeScript
    

---

## Widget

- Vue Component
    

---

## Storage

默认：

```
JSON
```

可扩展：

```
SQLite

```

---

## AI

    
- Function Calling
    

---



# 十四、设计原则

AAA Runtime 遵循以下核心原则：

1. **配置优于代码**：Agent 只生成配置，不生成业务代码。
    
2. **Runtime 统一运行**：所有应用共享同一套运行时。
    
3. **声明式设计**：Schema、Layout、Capability 描述应用，而非实现细节。
    
4. **组件驱动 UI**：界面由预置 Widget 动态组合，保证稳定性与一致性。
    
5. **存储解耦**：通过 Storage Engine 屏蔽 JSON、SQLite、DuckDB 等存储差异。
    
6. **AI 原生**：Agent 可理解、创建、查询和维护所有应用数据。
    
7. **持续演化**：通过新增 Widget、Capability 与 Runtime 能力，不断提升整个生态，而无需修改已有应用。
    

---

# 十五、总结

AAA Runtime 的核心价值并非“动态生成应用”，而是构建一个 **AI Native Runtime**：

- **用户负责表达意图**（我要一个图书管理应用）
    
- **Agent 负责生成声明式配置**（Schema、Layout、Capability）
    
- **Runtime 负责解释配置并运行应用**
    
- **数据统一由 Storage Engine 管理**
    
- **AI 通过 Action 与 Query 接口参与所有应用的创建、查询、分析和维护**
    

这种架构避免了代码生成带来的复杂性，使整个系统具备极高的稳定性、可维护性和扩展能力。随着 Runtime 能力的增强，新应用无需修改核心代码即可获得新的 Widget、AI 能力和数据处理能力，最终形成一个真正意义上的 **AI Anything App Runtime**。