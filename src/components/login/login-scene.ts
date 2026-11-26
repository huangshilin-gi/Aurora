export const loginScene = {
  panelRatio: 0.42,
  desktopBreakpoint: 1000,
  artworkScale: 0.88
} as const

export const loginArtworks = [
  {
    src: '/login/artwork-1.png',
    width: 148,
    height: 288,
    tag: '动物图 → 场景图',
    caption: '一句话成为专业摄影师'
  },
  {
    src: '/login/artwork-5.png',
    width: 220,
    height: 220,
    tag: '服装 · 模特 · 场景',
    caption: '把服装穿在任何模特身上'
  },
  {
    src: '/login/artwork-4.png',
    width: 154,
    height: 154,
    tag: '商品主图',
    caption: '生成高质量的商品主图'
  },
  {
    src: '/login/artwork-2.png',
    width: 286,
    height: 196,
    tag: '分镜九宫格',
    caption: '九宫格分镜，让创意更清晰'
  },
  {
    src: '/login/artwork-6.png',
    width: 256,
    height: 158,
    tag: '人像 · 模特',
    caption: '同一张脸，走遍所有场景'
  },
  {
    src: '/login/artwork-3.png',
    width: 128,
    height: 170,
    tag: '商品白底',
    caption: '生成高质量的白底图'
  },
  {
    src: '/login/artwork-7.png',
    width: 256,
    height: 256,
    tag: '人物三视图',
    caption: '生成高质量的短剧主角'
  },
  {
    src: '/login/artwork-8.png',
    width: 154,
    height: 154,
    tag: '服装素材',
    caption: '服装素材清晰度优化'
  },
  {
    src: '/login/artwork-9.png',
    width: 256,
    height: 167,
    tag: '模特 · 穿搭',
    caption: '文生超写实真人穿搭'
  },
  {
    src: '/login/artwork-10.png',
    width: 126,
    height: 167,
    tag: '商品详情图',
    caption: '高级感商品详情图生成'
  },
  {
    src: '/login/artwork-11.png',
    width: 126,
    height: 167,
    tag: '海报设计',
    caption: '高级先锋平面设计海报'
  }
] as const

export type LoginGeometry = {
  width: number
  height: number
  panelLeft: number
  fieldWidth: number
}

export function getLoginGeometry(width: number, height: number): LoginGeometry {
  if (width < loginScene.desktopBreakpoint) {
    return { width, height, panelLeft: 0, fieldWidth: 0 }
  }
  const panelLeft = width * (1 - loginScene.panelRatio)
  return { width, height, panelLeft, fieldWidth: panelLeft }
}
