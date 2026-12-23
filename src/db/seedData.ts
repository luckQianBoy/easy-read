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

const welcomeGuideChapters: SeedChapter[] = [
  {
    title: '第一章 书架与小说阅读',
    content: [
      '欢迎使用闪耀之书。有本地小说时，在「书架」右上角点「导入」，选择 TXT 文件。应用会尝试识别编码和章节，将分好的章节加入书架。',
      '在小说正文里点屏幕中央呼出菜单，用「目录」跳章，或点「上一章」「下一章」。横向翻页时，点屏幕右侧或向左滑看下一页，反方向返回上一页。选择「上下」模式后，可以连续滚动阅读。',
      '在「排版翻页」里可以调字号、行距和主题，也可以切换仿真、覆盖、平移、上下或无动画。试着选一个喜欢的主题，再翻一页看看。',
    ].join('\n\n'),
  },
  {
    title: '第二章 听书与正文净化',
    content: [
      '阅读小说时，点屏幕中央，再点「听书」和「开始听书」，就能从当前阅读位置开始朗读。播放时可以在听书面板调语速。',
      '到「设置」的「听书语音引擎」可以切换 Edge、系统离线或 Azure，也可以试听音色。Edge 和 Azure 使用网络，Azure 需要填写语音服务密钥与区域。想离线听已下载的正文，可以选择「系统离线」。',
      '正文里的广告尾注或多余空行可以在「设置」的「正文替换净化规则」中处理。可以关闭单条规则，也可以点「新增规则」添加自己的替换规则。',
    ].join('\n\n'),
  },
  {
    title: '第三章 找书与管理书源',
    content: [
      '找在线作品前，先在「书源」页导入并启用书源。点「导入」可以粘贴 Legado 3.0 书源或订阅链接、Venera 漫画仓库链接，也可以选择本地 JSON 或 JS 文件。',
      '有书名时，用「搜索」在已启用的书源里找小说或漫画。想随便挑一本，就去「精选」切换小说或漫画，再看「排行」「分类」或「书荒盲盒」。盲盒只从右上角选中的源抽取，想换一批作品可以先换源。',
      '打开作品详情后，可以先阅读，也可以直接加入书架。阅读中遇到章节加载失败，可以打开菜单里的「换源」，尝试用其他来源继续读。',
      '书源页面可以按组管理、检测和精简书源。通过链接导入时，也可以勾选「保存为定期自动更新订阅」，方便之后同步书源规则。',
    ].join('\n\n'),
  },
  {
    title: '第四章 漫画阅读与离线缓存',
    content: [
      '打开漫画后，点屏幕中央，在「阅读设置」中选择「条漫竖滑」或「横向翻页」，也可以切换横屏和竖屏。可以用双指缩放图片，或双击放大。',
      '出门前可以打开在线小说阅读菜单上方的「缓存」，选择「缓存后 50 章」或「缓存全文」。等目录相应章节显示「已缓存」，再离线阅读。',
      '想释放空间时，可以清空单本书的缓存，也可以到「设置」清空在线书籍缓存。书架记录、阅读进度和本地导入的 TXT 会保留。',
    ].join('\n\n'),
  },
  {
    title: '第五章 追更与阅读历史',
    content: [
      '在线小说或漫画加入书架后，点「检查更新」就能查询已启用书源上的新章节。发现更新时，封面或列表会显示新增章数或话数，作品留在原来的位置。',
      '点更新标记可以查看新章节和新话，选中一条就能开始阅读。想接着上次的位置读，直接点作品封面即可。',
      '想找刚刚读过的作品，点书架右上角的时钟图标打开「阅读历史」。也可以用旁边的布局按钮切换宫格和列表。',
    ].join('\n\n'),
  },
];

export const WELCOME_GUIDE: SeedBookBundle = {
  book: {
    id: 'demo-welcome-guide',
    title: '使用指南',
    author: '闪耀之书',
    bookType: 'novel',
    origin: 'local',
    inShelf: true,
    sourceId: null,
    sourceName: '内置指南',
    bookUrl: null,
    coverUrl: null,
    coverColor: '#1E293B',
    intro: '从导入 TXT、搜索和抽盲盒，到读漫画、听书、缓存与查看书架更新，按目录查找你需要的操作。',
    totalChapters: welcomeGuideChapters.length,
    currentChapterIndex: 0,
    currentPageIndex: 0,
    latestChapterTitle: welcomeGuideChapters[welcomeGuideChapters.length - 1].title,
    unreadCount: 0,
    lastReadAt: now,
    createdAt: now,
  },
  chapters: welcomeGuideChapters,
};

export const SEED_BOOKS: SeedBookBundle[] = [
  WELCOME_GUIDE,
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
