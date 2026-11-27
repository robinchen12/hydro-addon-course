# 课程系统

> course 0.1.0 · HydroOJ 插件

新版自研插件（重写版）：课程系统。后台两级分类 → 课程 → 章 → 节 三级目录管理；每节课下有 课程资料（PPT/PDF/Markdown/视频/网页/图片等，文件本体走 AList 存储）、课堂同步练习、课堂笔记、课后作业 四块内容。花硬币购买课程，管理员也可直接加人；完成度按题目 AC 自动判定。

## 演示视频

> [观看中文配音介绍视频](https://github.com/robinchen12/hydro-addon-course/releases/tag/video)（1280×720，约 1 分钟）

## 功能

- 后台两级分类 → 课程 → 章 → 节 三级目录管理
- 每节课下有 课程资料（PPT/PDF/Markdown/视频/网页/图片等，文件本体走 AList 存储）、课堂同步练习、课堂笔记、课后作业 四块内容
- 花硬币购买课程，管理员也可直接加人
- 完成度按题目 AC 自动判定

## 路由

`/course`、`/course/mine`、`/course/:cid`、`/course/:cid/lesson/:lid`、`/course/:cid/buy`、`/course/material/:mid`、`/manage/course/*`；首页模块 `course`（默认关）

## 安装

```bash
# 1. 放进 Hydro 的 addons 目录
git clone https://github.com/robinchen12/hydro-addon-course.git /root/.hydro/addons/course

# 2. 登记到 /root/.hydro/addon.json 的 addons 数组
#    形如 "/root/.hydro/addons/course"

# 3. 重启
pm2 restart hydrooj
```

## 配置

安装后在「控制面板 → 系统设置」中搜索 `course` 对应的配置项。部分插件需要先安装同站点的其他插件（如宠物/课程依赖硬币系统），请按「功能」一节说明准备。

## 兼容

- HydroOJ 5.x Community
- Node.js 18+

## License

MIT，详见 [LICENSE](./LICENSE)
