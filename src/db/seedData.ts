import type { Book, BookSourceRecord, ReplaceRule } from '@/types/models';

export interface SeedChapter {
  title: string;
  content: string;
}

export interface SeedBookBundle {
  book: Book;
  chapters: SeedChapter[];
}

const now = Date.now();

export const SEED_BOOKS: SeedBookBundle[] = [
  {
    book: {
      id: 'demo-welcome-guide',
      title: 'EasyRead 使用指南与排版试读',
      author: 'EasyRead',
      bookType: 'novel',
      origin: 'local',
      inShelf: true,
      sourceId: null,
      sourceName: '内置试读 · 本地分章',
      bookUrl: null,
      coverUrl: null,
      coverColor: '#1E293B',
      intro: '演示 EasyRead 的 5 种翻页手势、主题配色、目录跳转、正文净化与系统语音朗读能力。',
      totalChapters: 3,
      currentChapterIndex: 0,
      currentPageIndex: 0,
      latestChapterTitle: '第三章 后续扩展：书源与漫画规划',
      unreadCount: 0,
      lastReadAt: now,
      createdAt: now,
    },
    chapters: [
      {
        title: '第一章 欢迎使用 EasyRead',
        content: [
          '欢迎来到 EasyRead —— 一款专为 iOS 阅读手感打造的轻量级自定义阅读器。',
          '你可以轻触屏幕中央区域随时呼出或隐藏顶部与底部工具栏；轻触屏幕右侧或向左滑动进入下一页，轻触左侧或向右滑动返回上一页。',
          '在底部的「排版主题」面板中，我们内置了五种翻页方式：仿真、覆盖、平移、上下滚动以及无动画瞬切。你可以根据阅读习惯自由切换，并实时调整字号、行距以及纯白、羊皮纸、护眼绿、纯黑夜间四套配色。',
          '所有本地导入的 TXT 电子书都会在导入阶段自动识别编码并按章切分落盘，哪怕导入几十兆的长篇小说，打开与翻页依然保持轻量流畅、不占内存。',
          '试试点一下屏幕中央，切换成「覆盖」或「仿真」翻页，然后左右滑动翻看下一页吧。',
          '长文阅读最讲究留白与呼吸感。本段专门用于填充版面，让你能够直观体验多页分页、页眉页脚进度显示、以及跨页翻动时的阻尼和阴影过渡效果。',
          '当你在安静的夜晚打开深色模式，低对比度的暖灰文字搭配纯粹的深黑背景，可以显著减少 OLED 屏幕的刺眼眩光，让你专注沉浸在故事本身。',
        ].join('\n\n'),
      },
      {
        title: '第二章 听书与正文净化',
        content: [
          '除了视觉阅读，EasyRead 内置了基于 iOS 系统语音引擎（AVSpeechSynthesizer）的离线听书功能。',
          '呼出底部菜单点击「听书」，即可按当前章节自动朗读，并支持灵活调节语速。无需联网，在通勤、散步或睡前闭目养神时非常顺手。',
          '针对网络文学中常见的广告段落、防盗水印网址和多余空行，你可以在「设置 → 正文替换净化规则」里开启或关闭正则净化规则，所有净化都会在渲染正文前自动生效。',
          '如果你手头已经有小说 TXT 文件，返回「书架」点击右上角的「+ 导入」，从 iPhone 的「文件」App 选中即可自动分章加入书架。',
        ].join('\n\n'),
      },
      {
        title: '第三章 后续扩展：书源与漫画规划',
        content: [
          'EasyRead 在底层数据库架构上已完整对齐 Legado 3.0 协议设计，并预留了 novel（小说）、comic（漫画）与 audio（有声书）多内容类型字段。',
          '下一阶段（Phase 2）将上线纯 TypeScript 编写的 Legado 3.0 书源解析引擎，支持导入网络书源 JSON、多源并发聚合搜索、一键换源以及自动预加载下两章缓存。',
          '同时，后续接入漫画书源或本地 CBZ 压缩包时，阅读器将自动按书籍类型分流到高性能图片流视图，支持条漫无缝下拉与日漫双指缩放阅读。',
        ].join('\n\n'),
      },
    ],
  },
  {
    book: {
      id: 'demo-night-watch',
      title: '雪夜观星录（试读样章）',
      author: '清风客',
      bookType: 'novel',
      origin: 'local',
      inShelf: true,
      sourceId: null,
      sourceName: '内置试读 · TXT',
      bookUrl: null,
      coverUrl: null,
      coverColor: '#5C3D2E',
      intro: '一段用于体验羊皮纸主题与章节切换的古风短篇试读样章。',
      totalChapters: 2,
      currentChapterIndex: 0,
      currentPageIndex: 0,
      latestChapterTitle: '第二回 风雪故人来',
      unreadCount: 0,
      lastReadAt: now - 3600_000,
      createdAt: now - 3600_000,
    },
    chapters: [
      {
        title: '第一回 寒山孤灯',
        content: [
          '腊月二十三，朔风卷着碎雪扑在青石阶上，整座观星台仿佛沉在一片无边无际的银雾里。',
          '少年将铜炉里的炭火拨旺了些，橘红色的火光映在他袖口的旧墨迹上。案头摊着半卷残缺的星图，边缘被岁月磨出了毛边，唯有北斗七星的位置被朱砂重新点过，在灯影下隐隐生辉。',
          '檐下铁马叮咚作响。山门外忽然传来一阵极轻的脚步声，踩在积雪上竟几乎不闻咯吱之声。',
          '少年抬起头，吹亮了纸捻，轻轻挑起门帘一角。风雪漫天之中，只见一位披着青色蓑衣的旅人正立在石碑前，手里提着一盏早已熄灭的旧风灯。',
        ].join('\n\n'),
      },
      {
        title: '第二回 风雪故人来',
        content: [
          '来人掸去肩头积雪，迈步踏入暖阁，将那盏旧风灯搁在门边的木架上。',
          '“三年不见，山上的松枝又长高了不少。”他的声音平缓，像是刚从极远的南方赶来，眉宇间却不见半分风尘倦色。',
          '少年连忙斟了一杯滚热的苦丁茶推过案去，目光却不由自主落在旅人腰间那枚半残的玉珏上——那正是师父当年下山时带走的信物。',
          '窗外风声渐息，云层裂开一道细缝，几颗冷冽的寒星悄然垂落天际。',
        ].join('\n\n'),
      },
    ],
  },
];

export const SEED_REPLACE_RULES: ReplaceRule[] = [
  {
    id: 'rule-clean-ad-ps',
    name: '过滤「求月票/推荐票」作者尾注',
    pattern: '(?:PS|ps|注)[:：].*?(?:月票|推荐票|求收藏|求订阅).*',
    replacement: '',
    isRegex: true,
    enabled: true,
    scope: 'global',
  },
  {
    id: 'rule-clean-urls',
    name: '清除防盗网址水印（www.xxx.com）',
    pattern: '(?:https?:\\/\\/)?(?:www\\.)?[a-zA-Z0-9-]+\\.(?:com|net|org|cc|cn)(?:\\/\\S*)?',
    replacement: '',
    isRegex: true,
    enabled: true,
    scope: 'global',
  },
  {
    id: 'rule-compact-blanks',
    name: '合并正文多余空行',
    pattern: '\\n{3,}',
    replacement: '\n\n',
    isRegex: true,
    enabled: true,
    scope: 'global',
  },
];

export const SEED_SOURCES: BookSourceRecord[] = [];
